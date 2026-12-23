//! Transport layer — pluggable physical interfaces to the car.
//!
//! Every transport moves raw diagnostic payloads (KWP2000 or UDS service
//! bytes) to/from a target ECU address. Framing (KWP checksums, HSFZ
//! headers) is the transport's job; service-level logic lives in `protocol`.

pub mod kdcan;
pub mod enet;
pub mod isotp;
pub mod probe;
pub mod reconnect;
pub mod record;
pub mod replay;
pub mod sim;

use std::fmt;

#[derive(Debug)]
pub enum TransportError {
    Io(String),
    Timeout,
    BadFrame(String),
    NotConnected,
    /// The vehicle gateway understood the request and refused to route it
    /// (HSFZ rejection control word, issue #248). Distinct from `Timeout`
    /// on purpose: "the car said no, and here is why" must not look like
    /// "the car was quiet".
    Rejected(String),
}

impl fmt::Display for TransportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            TransportError::Io(e) => write!(f, "I/O error: {e}"),
            TransportError::Timeout => write!(f, "Timeout waiting for ECU response"),
            TransportError::BadFrame(e) => write!(f, "Malformed frame: {e}"),
            TransportError::NotConnected => write!(f, "Not connected"),
            TransportError::Rejected(e) => write!(f, "Gateway rejected the request: {e}"),
        }
    }
}

impl std::error::Error for TransportError {}

pub type Result<T> = std::result::Result<T, TransportError>;

/// Raw CAN frame DTO exposed to the frontend live CAN decoder (`src/js/live_can_source.js`).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CanFrameDto {
    pub id: u32,
    pub data: Vec<u8>,
}

/// Cursor snapshot for offline `ReplayTransport` stepping in the desktop UI.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ReplayStatusDto {
    pub cursor: usize,
    pub total: usize,
    pub current: Option<record::TrafficEntry>,
}

/// A connected diagnostic interface.
///
/// `request` sends one service payload to `target` (ECU address) and returns
/// the raw response payload (service bytes, framing stripped).
pub trait Transport: Send {
    fn name(&self) -> &'static str;
    fn request(&mut self, target: u8, payload: &[u8]) -> Result<Vec<u8>>;
    fn disconnect(&mut self) {}
    fn latest_can_frames(&self) -> Vec<CanFrameDto> {
        Vec::new()
    }
    fn replay_status(&self) -> Option<ReplayStatusDto> {
        None
    }
    fn replay_step(&mut self, _delta: isize) -> Option<ReplayStatusDto> {
        None
    }
}

/// Which physical interface to open.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TransportConfig {
    /// K+DCAN USB cable (FTDI COM port). `port` e.g. "COM3" or "/dev/ttyUSB0".
    Kdcan { port: String, dcan: bool },
    /// K+DCAN with auto-detect: tries D-CAN first, then K-line.
    KdcanAuto { port: String },
    /// ENET cable. `addr` e.g. "169.254.16.11:6801" (HSFZ port). When
    /// `auto_discover` is set, DoIP discovery (UDP 13400) runs first and
    /// the discovered car's IP is used; `addr` is the manual fallback.
    Enet { addr: String, #[serde(default)] auto_discover: bool },
    /// Built-in simulated E90 — no hardware required.
    Sim {},
    /// Offline replay from a recorded `TrafficEntry[]` bundle.
    Replay {
        entries: Vec<record::TrafficEntry>,
        #[serde(default)]
        can_frames: Vec<CanFrameDto>,
    },
}

/// Lets the app's shared `Arc<Mutex<Option<Box<dyn Transport>>>>` slot be
/// used directly as a `Transport` — needed so the Tester Present keep-alive
/// worker can hold the same lock as every command. `None` (not connected)
/// answers `NotConnected`, which tells the worker to stop itself.
impl Transport for Option<Box<dyn Transport>> {
    fn name(&self) -> &'static str {
        self.as_ref().map(|t| t.name()).unwrap_or("none")
    }
    fn request(&mut self, target: u8, payload: &[u8]) -> Result<Vec<u8>> {
        self.as_mut()
            .ok_or(TransportError::NotConnected)?
            .request(target, payload)
    }
    fn disconnect(&mut self) {
        if let Some(t) = self.as_mut() {
            t.disconnect();
        }
    }
    fn latest_can_frames(&self) -> Vec<CanFrameDto> {
        self.as_ref()
            .map(|t| t.latest_can_frames())
            .unwrap_or_default()
    }
    fn replay_status(&self) -> Option<ReplayStatusDto> {
        self.as_ref().and_then(|t| t.replay_status())
    }
    fn replay_step(&mut self, delta: isize) -> Option<ReplayStatusDto> {
        self.as_mut().and_then(|t| t.replay_step(delta))
    }
}

pub fn open(config: &TransportConfig) -> Result<Box<dyn Transport>> {
    match config {
        TransportConfig::Kdcan { port, dcan } => {
            Ok(Box::new(kdcan::KdcanTransport::open(port, *dcan)?))
        }
        TransportConfig::KdcanAuto { port } => {
            Ok(Box::new(kdcan::KdcanTransport::auto_detect(port)?))
        }
        TransportConfig::Enet { addr, auto_discover } => Ok(Box::new(
            enet::EnetTransport::open(&enet::resolve_addr(addr, *auto_discover)?)?,
        )),
        TransportConfig::Sim {} => Ok(Box::new(sim::SimTransport::new())),
        TransportConfig::Replay { entries, can_frames } => Ok(Box::new(
            replay::ReplayTransport::from_entries(entries.clone())
                .with_can_frames(can_frames.clone()),
        )),
    }
}

/// List available serial ports (for UI dropdown).
pub fn list_serial_ports() -> Vec<String> {
    serialport::available_ports()
        .map(|ports| ports.iter().map(|p| p.port_name.clone()).collect())
        .unwrap_or_default()
}