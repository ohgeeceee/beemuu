//! Deterministic offline replay transport for recorded `TrafficEntry` logs.

use super::record::TrafficEntry;
use super::{CanFrameDto, ReplayStatusDto, Result, Transport, TransportError};

struct ReplayEntry {
    raw: TrafficEntry,
    target: u8,
    request: Option<Vec<u8>>,
    ok: bool,
    response: std::result::Result<Vec<u8>, String>,
    detail: String,
    consumed: bool,
}

pub struct ReplayTransport {
    entries: Vec<ReplayEntry>,
    cursor: usize,
    can_frames: Vec<CanFrameDto>,
    disconnected: bool,
}

fn parse_hex(s: &str) -> std::result::Result<Vec<u8>, String> {
    s.split_whitespace()
        .map(|tok| {
            u8::from_str_radix(tok, 16)
                .map_err(|e| format!("Invalid hex byte '{tok}': {e}"))
        })
        .collect()
}

fn detail_to_error(detail: &str) -> TransportError {
    if let Some(rest) = detail.strip_prefix("I/O error: ") {
        TransportError::Io(rest.to_string())
    } else if let Some(rest) = detail.strip_prefix("Gateway rejected the request: ") {
        TransportError::Rejected(rest.to_string())
    } else if let Some(rest) = detail.strip_prefix("Gateway rejected: ") {
        TransportError::Rejected(rest.to_string())
    } else if let Some(rest) = detail.strip_prefix("Malformed frame: ") {
        TransportError::BadFrame(rest.to_string())
    } else if detail == "Not connected" {
        TransportError::NotConnected
    } else if detail.contains("Timeout") || detail.eq_ignore_ascii_case("timeout") {
        TransportError::Timeout
    } else {
        TransportError::Io(detail.to_string())
    }
}

impl ReplayTransport {
    pub fn from_entries(entries: Vec<TrafficEntry>) -> Self {
        let parsed = entries
            .into_iter()
            .map(|e| {
                let raw = e.clone();
                ReplayEntry {
                    raw,
                    target: e.target,
                    request: parse_hex(&e.request).ok(),
                    ok: e.ok,
                    response: if e.ok {
                        parse_hex(&e.response)
                    } else {
                        Ok(Vec::new())
                    },
                    detail: e.detail,
                    consumed: false,
                }
            })
            .collect();

        Self {
            entries: parsed,
            cursor: 0,
            can_frames: Vec::new(),
            disconnected: false,
        }
    }

    pub fn from_traffic_json(json: &str) -> std::result::Result<Self, String> {
        let entries: Vec<TrafficEntry> = serde_json::from_str(json)
            .map_err(|e| format!("Invalid traffic JSON: {e}"))?;
        Ok(Self::from_entries(entries))
    }

    pub fn with_can_frames(mut self, frames: Vec<CanFrameDto>) -> Self {
        self.can_frames = frames;
        self
    }
}

impl Transport for ReplayTransport {
    fn name(&self) -> &'static str {
        "replay"
    }

    fn request(&mut self, target: u8, payload: &[u8]) -> Result<Vec<u8>> {
        if self.disconnected || self.entries.is_empty() {
            return Err(TransportError::NotConnected);
        }

        while self.cursor < self.entries.len() && self.entries[self.cursor].consumed {
            self.cursor += 1;
        }

        let idx = (self.cursor..self.entries.len())
            .find(|&i| {
                let entry = &self.entries[i];
                !entry.consumed
                    && entry.target == target
                    && entry.request.as_deref() == Some(payload)
            })
            .ok_or(TransportError::Timeout)?;

        self.entries[idx].consumed = true;
        if idx == self.cursor {
            while self.cursor < self.entries.len() && self.entries[self.cursor].consumed {
                self.cursor += 1;
            }
        }

        let entry = &self.entries[idx];
        if entry.ok {
            entry.response.clone().map_err(TransportError::BadFrame)
        } else {
            Err(detail_to_error(&entry.detail))
        }
    }

    fn disconnect(&mut self) {
        self.disconnected = true;
    }

    fn latest_can_frames(&self) -> Vec<CanFrameDto> {
        self.can_frames.clone()
    }

    fn replay_status(&self) -> Option<ReplayStatusDto> {
        let total = self.entries.len();
        let idx = if total == 0 { 0 } else { self.cursor.min(total - 1) };
        Some(ReplayStatusDto {
            cursor: idx,
            total,
            current: self.entries.get(idx).map(|e| e.raw.clone()),
        })
    }

    fn replay_step(&mut self, delta: isize) -> Option<ReplayStatusDto> {
        let total = self.entries.len();
        if total == 0 {
            return self.replay_status();
        }
        if delta == 0 {
            self.cursor = 0;
            for e in &mut self.entries {
                e.consumed = false;
            }
        } else if delta > 0 {
            let next = self.cursor.saturating_add(delta as usize).min(total - 1);
            self.cursor = next;
        } else {
            let back = delta.unsigned_abs();
            self.cursor = self.cursor.saturating_sub(back);
            for i in self.cursor..total {
                self.entries[i].consumed = false;
            }
        }
        self.replay_status()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(seq: u64, target: u8, request: &str, response: &str, ok: bool, detail: &str) -> TrafficEntry {
        TrafficEntry {
            seq,
            t_ms: seq as u128 * 10,
            target,
            request: request.to_string(),
            response: response.to_string(),
            ok,
            detail: detail.to_string(),
            dur_ms: 5,
        }
    }

    #[test]
    fn test_replay_returns_recorded_response_for_matching_request() {
        let mut transport = ReplayTransport::from_entries(vec![
            entry(1, 0x12, "22 F1 90", "62 F1 90 57 42 41", true, ""),
            entry(2, 0x12, "01 0C", "41 0C 1A F8", true, ""),
        ]);

        assert_eq!(transport.name(), "replay");
        let vin_resp = transport.request(0x12, &[0x22, 0xF1, 0x90]).unwrap();
        assert_eq!(vin_resp, vec![0x62, 0xF1, 0x90, 0x57, 0x42, 0x41]);

        let rpm_resp = transport.request(0x12, &[0x01, 0x0C]).unwrap();
        assert_eq!(rpm_resp, vec![0x41, 0x0C, 0x1A, 0xF8]);
    }

    #[test]
    fn test_replay_fault_entry_returns_timeout_or_io_or_rejected() {
        let mut transport = ReplayTransport::from_entries(vec![
            entry(1, 0x12, "22 F1 90", "", false, "Timeout waiting for ECU response"),
            entry(2, 0x12, "01 0C", "", false, "I/O error: broken pipe"),
            entry(3, 0x12, "10 03", "", false, "Gateway rejected: busy"),
        ]);

        assert!(matches!(
            transport.request(0x12, &[0x22, 0xF1, 0x90]),
            Err(TransportError::Timeout)
        ));
        assert!(matches!(
            transport.request(0x12, &[0x01, 0x0C]),
            Err(TransportError::Io(ref msg)) if msg == "broken pipe"
        ));
        assert!(matches!(
            transport.request(0x12, &[0x10, 0x03]),
            Err(TransportError::Rejected(ref msg)) if msg == "busy"
        ));
    }

    #[test]
    fn test_replay_empty_or_unexpected_request_returns_error() {
        let mut empty = ReplayTransport::from_entries(vec![]);
        let err = empty.request(0x12, &[0x22, 0xF1, 0x90]).unwrap_err();
        assert!(matches!(
            err,
            TransportError::Timeout | TransportError::NotConnected
        ));

        let mut non_empty = ReplayTransport::from_entries(vec![
            entry(1, 0x12, "22 F1 90", "62 F1 90 AA", true, ""),
        ]);
        let err = non_empty.request(0x12, &[0x01, 0x00]).unwrap_err();
        assert!(matches!(
            err,
            TransportError::Timeout | TransportError::NotConnected
        ));
    }

    #[test]
    fn test_replay_with_can_frames_returns_frames() {
        let frames = vec![
            CanFrameDto { id: 0x0AA, data: vec![0x01, 0x02, 0x03, 0x04] },
            CanFrameDto { id: 0x1D0, data: vec![0x78, 0x00] },
        ];
        let transport = ReplayTransport::from_entries(vec![]).with_can_frames(frames);

        let got = transport.latest_can_frames();
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].id, 0x0AA);
        assert_eq!(got[0].data, vec![0x01, 0x02, 0x03, 0x04]);
        assert_eq!(got[1].id, 0x1D0);
        assert_eq!(got[1].data, vec![0x78, 0x00]);
    }

    #[test]
    fn test_from_traffic_json_valid_and_invalid() {
        let json = r#"[
            {
                "seq": 1,
                "t_ms": 10,
                "target": 18,
                "request": "22 F1 90",
                "response": "62 F1 90 57 42",
                "ok": true,
                "detail": "",
                "dur_ms": 4
            }
        ]"#;
        let mut t = ReplayTransport::from_traffic_json(json).expect("valid traffic JSON");
        assert_eq!(t.request(0x12, &[0x22, 0xF1, 0x90]).unwrap(), vec![0x62, 0xF1, 0x90, 0x57, 0x42]);
        assert!(ReplayTransport::from_traffic_json("{not valid json").is_err());
    }

    #[test]
    fn test_replay_step_forward_backward_and_reset() {
        let mut t = ReplayTransport::from_entries(vec![
            entry(1, 0x12, "01 0C", "41 0C 0B B8", true, ""),
            entry(2, 0x12, "01 05", "41 05 82", true, ""),
        ]);
        assert_eq!(t.replay_status().unwrap().cursor, 0);
        assert_eq!(t.replay_step(1).unwrap().cursor, 1);
        assert_eq!(t.replay_step(-1).unwrap().cursor, 0);
        assert_eq!(t.request(0x12, &[0x01, 0x0C]).unwrap(), vec![0x41, 0x0C, 0x0B, 0xB8]);
        let reset = t.replay_step(0).unwrap();
        assert_eq!(reset.cursor, 0);
        assert_eq!(t.request(0x12, &[0x01, 0x0C]).unwrap(), vec![0x41, 0x0C, 0x0B, 0xB8]);
    }
}
