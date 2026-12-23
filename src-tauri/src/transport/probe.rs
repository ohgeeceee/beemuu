//! Read-only adapter health probe.
//!
//! Checks physical adapter readiness (USB serial presence, FTDI VID/PID,
//! latency timer, one-shot port open, or ENET local link + DoIP broadcast
//! discovery) without sending any diagnostic bytes to the vehicle.

use super::{enet, TransportConfig};
use std::net::{IpAddr, Ipv4Addr, UdpSocket};
use std::time::{Duration, Instant};

const FTDI_VID: u16 = 0x0403;
const FTDI_PID: u16 = 0x6001;
const PORT_OPEN_TIMEOUT: Duration = Duration::from_millis(200);
const ENET_DISCOVERY_WINDOW: Duration = Duration::from_millis(500);

#[derive(Debug, Clone, serde::Serialize)]
pub struct ProbeReport {
    pub adapter: String,
    pub ok: bool,
    pub port: Option<String>,
    pub ftdi_present: Option<bool>,
    pub latency_timer_ms: Option<u8>,
    pub port_open_ok: Option<bool>,
    pub interface: Option<String>,
    pub discovery_responses: Vec<DiscoveryHit>,
    pub hints: Vec<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct DiscoveryHit {
    pub address: String,
    pub logical_address: String,
    pub rtt_ms: u64,
}

/// Build actionable troubleshooting hints for a K+DCAN adapter probe.
pub fn build_kdcan_hints(
    port_present: bool,
    is_ftdi: bool,
    latency_ms: Option<u8>,
    port_open_ok: bool,
) -> Vec<String> {
    let mut hints = Vec::new();
    if !port_present {
        hints.push("Cable unplugged or USB port dropped — reseat and retry.".to_string());
        return hints;
    }
    if !is_ftdi {
        hints.push(
            "Clone chipset — works for most reads; expect timing flakiness under load.".to_string(),
        );
    }
    if let Some(ms) = latency_ms {
        if ms != 1 {
            hints.push(
                "Set it to 1 ms: Device Manager → USB Serial Port → Port Settings → Advanced. Reads will time out otherwise."
                    .to_string(),
            );
        }
    }
    if !port_open_ok {
        hints.push(
            "Could not open serial port — close any other diagnostic app using it and retry."
                .to_string(),
        );
    }
    hints
}

/// Build actionable troubleshooting hints for an ENET adapter probe.
pub fn build_enet_hints(has_vehicle_link: bool, discovery_count: usize) -> Vec<String> {
    let mut hints = Vec::new();
    if !has_vehicle_link {
        hints.push("Cable or port — the car side can't be reached at all yet.".to_string());
    } else if discovery_count == 0 {
        hints.push("Ignition state or vehicle asleep — cycle ignition, retry.".to_string());
    }
    hints
}

/// Parse `reg query ... /v LatencyTimer` stdout for a `REG_DWORD` value (e.g. `0x1` or `0x10`).
#[cfg(any(target_os = "windows", test))]
fn parse_windows_reg_latency_timer(stdout: &str) -> Option<u8> {
    for line in stdout.lines() {
        let trimmed = line.trim();
        if !trimmed.contains("LatencyTimer") {
            continue;
        }
        let val_token = trimmed.split_whitespace().last()?;
        if let Some(hex) = val_token.strip_prefix("0x").or_else(|| val_token.strip_prefix("0X")) {
            if let Ok(v) = u8::from_str_radix(hex, 16) {
                return Some(v);
            }
        } else if let Ok(v) = val_token.parse::<u8>() {
            return Some(v);
        }
    }
    None
}

/// Best-effort read of the OS USB-serial latency timer (in ms).
fn read_latency_timer_ms(port: &str) -> Option<u8> {
    #[cfg(target_os = "linux")]
    {
        let basename = std::path::Path::new(port).file_name()?.to_str()?;
        let sysfs_path = format!("/sys/bus/usb-serial/devices/{basename}/latency_timer");
        let raw = std::fs::read_to_string(sysfs_path).ok()?;
        raw.trim().parse::<u8>().ok()
    }
    #[cfg(target_os = "windows")]
    {
        let _ = port;
        let out = std::process::Command::new("reg")
            .args([
                "query",
                r"HKLM\SYSTEM\CurrentControlSet\Enum\FTDIBUS",
                "/s",
                "/v",
                "LatencyTimer",
            ])
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        parse_windows_reg_latency_timer(&stdout)
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        let _ = port;
        None
    }
}

/// Returns true only when `ip` is a non-loopback IPv4 link-local (APIPA)
/// address, preventing default-routed Wi-Fi/LAN private IPs from being
/// mistaken for a vehicle-side ENET link.
fn is_enet_link_ip(ip: IpAddr) -> bool {
    matches!(ip, IpAddr::V4(v4) if !v4.is_loopback() && v4.is_link_local())
}

/// Parse `/proc/net/fib_trie` for a `/32 host LOCAL` IPv4 address that
/// satisfies `is_enet_link_ip`.
#[cfg(any(target_os = "linux", test))]
fn parse_fib_trie_link_local(contents: &str) -> Option<String> {
    let mut prev_ip: Option<Ipv4Addr> = None;
    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed == "/32 host LOCAL" {
            if let Some(ip) = prev_ip {
                if is_enet_link_ip(IpAddr::V4(ip)) {
                    return Some(ip.to_string());
                }
            }
        }
        prev_ip = trimmed
            .strip_prefix("|-- ")
            .and_then(|s| s.trim().parse::<Ipv4Addr>().ok());
    }
    None
}

/// Detect whether the host has an active non-loopback link-local IPv4
/// interface suitable for ENET communication, returning its local IP.
fn detect_enet_interface() -> Option<String> {
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.set_broadcast(true).is_ok()
            && sock.connect((Ipv4Addr::BROADCAST, enet::DOIP_PORT)).is_ok()
        {
            if let Ok(local) = sock.local_addr() {
                if is_enet_link_ip(local.ip()) {
                    return Some(local.ip().to_string());
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    if let Ok(fib_trie) = std::fs::read_to_string("/proc/net/fib_trie") {
        if let Some(ip) = parse_fib_trie_link_local(&fib_trie) {
            return Some(ip);
        }
    }

    None
}

/// Perform a read-only health probe for the given transport configuration.
/// Never transmits diagnostic bytes to any ECU.
pub fn probe_adapter(config: &TransportConfig) -> ProbeReport {
    match config {
        TransportConfig::Sim {} | TransportConfig::Replay { .. } => ProbeReport {
            adapter: if matches!(config, TransportConfig::Replay { .. }) {
                "replay".to_string()
            } else {
                "sim".to_string()
            },
            ok: true,
            port: None,
            ftdi_present: None,
            latency_timer_ms: None,
            port_open_ok: None,
            interface: None,
            discovery_responses: Vec::new(),
            hints: Vec::new(),
        },
        TransportConfig::Kdcan { port, .. } | TransportConfig::KdcanAuto { port } => {
            let adapter = match config {
                TransportConfig::KdcanAuto { .. } => "kdcan_auto",
                _ => "kdcan",
            }
            .to_string();

            let available = serialport::available_ports().unwrap_or_default();
            let matched = available.into_iter().find(|p| p.port_name == *port);
            let port_present = matched.is_some();

            let is_ftdi = matched
                .as_ref()
                .map(|info| {
                    matches!(
                        &info.port_type,
                        serialport::SerialPortType::UsbPort(usb)
                            if usb.vid == FTDI_VID && usb.pid == FTDI_PID
                    )
                })
                .unwrap_or(false);

            let latency_timer_ms = if port_present {
                read_latency_timer_ms(port)
            } else {
                None
            };

            let port_open_ok = if port_present {
                serialport::new(port, 115_200)
                    .timeout(PORT_OPEN_TIMEOUT)
                    .open()
                    .is_ok()
            } else {
                false
            };

            let hints = build_kdcan_hints(port_present, is_ftdi, latency_timer_ms, port_open_ok);
            let latency_ok = latency_timer_ms.map(|ms| ms == 1).unwrap_or(true);
            let ok = port_present && port_open_ok && latency_ok;

            ProbeReport {
                adapter,
                ok,
                port: Some(port.clone()),
                ftdi_present: Some(is_ftdi),
                latency_timer_ms,
                port_open_ok: Some(port_open_ok),
                interface: None,
                discovery_responses: Vec::new(),
                hints,
            }
        }
        TransportConfig::Enet { .. } => {
            let interface = detect_enet_interface();
            let started = Instant::now();
            let discovered = enet::discover(enet::DOIP_BROADCAST, ENET_DISCOVERY_WINDOW)
                .unwrap_or_default();
            let rtt_ms = started.elapsed().as_millis() as u64;

            let discovery_responses: Vec<DiscoveryHit> = discovered
                .into_iter()
                .map(|t| DiscoveryHit {
                    address: format!("{}:{}", t.ip, t.port),
                    logical_address: format!("0x{:04X}", t.logical_address),
                    rtt_ms,
                })
                .collect();

            let has_vehicle_link = interface.is_some() || !discovery_responses.is_empty();
            let hints = build_enet_hints(has_vehicle_link, discovery_responses.len());
            let ok = has_vehicle_link && !discovery_responses.is_empty();

            ProbeReport {
                adapter: "enet".to_string(),
                ok,
                port: None,
                ftdi_present: None,
                latency_timer_ms: None,
                port_open_ok: None,
                interface,
                discovery_responses,
                hints,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_kdcan_hints_missing_port() {
        let hints = build_kdcan_hints(false, false, None, false);
        assert!(
            hints
                .iter()
                .any(|h| h == "Cable unplugged or USB port dropped — reseat and retry."),
            "expected missing port hint, got: {hints:?}"
        );
    }

    #[test]
    fn test_kdcan_hints_latency_not_1ms() {
        let hints = build_kdcan_hints(true, true, Some(16), true);
        assert!(
            hints.iter().any(|h| {
                h == "Set it to 1 ms: Device Manager → USB Serial Port → Port Settings → Advanced. Reads will time out otherwise."
            }),
            "expected latency hint, got: {hints:?}"
        );
    }

    #[test]
    fn test_kdcan_hints_non_ftdi_clone() {
        let hints = build_kdcan_hints(true, false, Some(1), true);
        assert!(
            hints.iter().any(|h| {
                h == "Clone chipset — works for most reads; expect timing flakiness under load."
            }),
            "expected clone chipset hint, got: {hints:?}"
        );
    }

    #[test]
    fn test_enet_hints_no_link_and_zero_discovery() {
        let no_link = build_enet_hints(false, 0);
        assert!(
            no_link
                .iter()
                .any(|h| h == "Cable or port — the car side can't be reached at all yet."),
            "expected no-link hint, got: {no_link:?}"
        );

        let zero_disc = build_enet_hints(true, 0);
        assert!(
            zero_disc
                .iter()
                .any(|h| h == "Ignition state or vehicle asleep — cycle ignition, retry."),
            "expected zero-discovery hint, got: {zero_disc:?}"
        );
    }

    #[test]
    fn test_probe_sim_returns_ok() {
        let report = probe_adapter(&TransportConfig::Sim {});
        assert!(report.ok);
        assert!(report.hints.is_empty());
    }

    #[test]
    fn test_enet_link_ip_rejects_private_accepts_link_local() {
        assert!(!is_enet_link_ip(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 50))));
        assert!(!is_enet_link_ip(IpAddr::V4(Ipv4Addr::new(10, 0, 0, 5))));
        assert!(!is_enet_link_ip(IpAddr::V4(Ipv4Addr::LOCALHOST)));
        assert!(is_enet_link_ip(IpAddr::V4(Ipv4Addr::from(0xA9FE_0A05u32))));
    }

    #[test]
    fn test_parse_fib_trie_link_local() {
        let lan_only = "\
Local:\n\
        |-- 192.168.0.2\n\
           /32 host LOCAL\n\
        |-- 127.0.0.1\n\
           /32 host LOCAL\n";
        assert_eq!(parse_fib_trie_link_local(lan_only), None);

        let link_local_ip = Ipv4Addr::from(0xA9FE_0A05u32);
        let with_enet = format!(
            "Local:\n        |-- 192.168.0.2\n           /32 host LOCAL\n        |-- {link_local_ip}\n           /32 host LOCAL\n"
        );
        assert_eq!(
            parse_fib_trie_link_local(&with_enet),
            Some(link_local_ip.to_string())
        );
    }

    #[test]
    fn test_parse_windows_reg_latency_timer() {
        let sample = "\r\n\
HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Enum\\FTDIBUS\\VID_0403+PID_6001+A1\\0000\\Device Parameters\r\n\
    LatencyTimer    REG_DWORD    0x1\r\n";
        assert_eq!(parse_windows_reg_latency_timer(sample), Some(1));

        let slow = "    LatencyTimer    REG_DWORD    0x10\r\n";
        assert_eq!(parse_windows_reg_latency_timer(slow), Some(16));
        assert_eq!(parse_windows_reg_latency_timer("no match"), None);
    }
}
