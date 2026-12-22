//! Bounded auto-reconnect state machine for transport connections.
//!
//! Tracks connection lifecycle transitions, enforces exponential backoff with
//! a hard attempt cap, and prevents silent cross-vehicle reconnects by
//! validating the vehicle's VIN when known prior to link loss.

use crate::transport::TransportError;

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub enum ConnectionLifecycle {
    Disconnected,
    Connecting,
    Connected {
        transport_name: String,
    },
    Reconnecting {
        attempt: u8,
        max_attempts: u8,
        next_retry_ms: u64,
        last_error: String,
        hint: Option<String>,
    },
    Faulted {
        reason: String,
        hint: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct ReconnectPolicy {
    pub max_attempts: u8,
    pub base_delay_ms: u64,
    pub max_delay_ms: u64,
    pub consecutive_timeout_limit: u8,
}

impl Default for ReconnectPolicy {
    fn default() -> Self {
        Self {
            max_attempts: 5,
            base_delay_ms: 500,
            max_delay_ms: 4000,
            consecutive_timeout_limit: 3,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ReconnectCoordinator {
    policy: ReconnectPolicy,
    state: ConnectionLifecycle,
    attempts: u8,
}

impl Default for ReconnectCoordinator {
    fn default() -> Self {
        Self::new(ReconnectPolicy::default())
    }
}

impl ReconnectCoordinator {
    pub fn new(policy: ReconnectPolicy) -> Self {
        Self {
            policy,
            state: ConnectionLifecycle::Disconnected,
            attempts: 0,
        }
    }

    /// Returns `true` if the given transport error should initiate or continue
    /// bounded auto-reconnect.
    ///
    /// - `Rejected` never triggers reconnect (the vehicle gateway explicitly
    ///   refused the request).
    /// - `Io` triggers immediately.
    /// - `Timeout` triggers once `consecutive_timeouts` reaches
    ///   `policy.consecutive_timeout_limit`.
    /// - `BadFrame` and `NotConnected` do not trigger reconnect.
    pub fn should_trigger(&self, err: &TransportError, consecutive_timeouts: u8) -> bool {
        match err {
            TransportError::Rejected(_) => false,
            TransportError::Io(_) => true,
            TransportError::Timeout => {
                consecutive_timeouts >= self.policy.consecutive_timeout_limit
            }
            TransportError::BadFrame(_) | TransportError::NotConnected => false,
        }
    }

    /// Advances the reconnect state machine for the next attempt, or
    /// transitions to `Faulted` once `policy.max_attempts` is exhausted.
    pub fn begin_reconnect(&mut self, err: &str, hint: Option<String>) -> ConnectionLifecycle {
        let next_attempt = self.attempts.saturating_add(1);
        if next_attempt > self.policy.max_attempts {
            self.state = ConnectionLifecycle::Faulted {
                reason: format!(
                    "Reconnect failed after {} attempts: {}",
                    self.policy.max_attempts, err
                ),
                hint,
            };
            return self.state.clone();
        }

        self.attempts = next_attempt;
        let next_retry_ms = self.backoff_for_attempt(next_attempt);
        self.state = ConnectionLifecycle::Reconnecting {
            attempt: next_attempt,
            max_attempts: self.policy.max_attempts,
            next_retry_ms,
            last_error: err.to_string(),
            hint,
        };
        self.state.clone()
    }

    /// Returns the backoff delay (in milliseconds) for the active reconnect
    /// attempt, or `None` if not currently in `Reconnecting`.
    pub fn next_backoff_ms(&self) -> Option<u64> {
        match self.state {
            ConnectionLifecycle::Reconnecting { next_retry_ms, .. } => Some(next_retry_ms),
            _ => None,
        }
    }

    /// Completes a reconnect attempt. If a VIN was known before the disconnect
    /// (`pre_vin`), `new_vin` must match it; otherwise the lifecycle transitions
    /// to `Faulted` to prevent operating on a different vehicle.
    pub fn on_reconnect_success(
        &mut self,
        transport_name: String,
        pre_vin: Option<&str>,
        new_vin: Option<&str>,
    ) -> ConnectionLifecycle {
        self.attempts = 0;
        match (pre_vin, new_vin) {
            (Some(pre), Some(new)) if pre != new => {
                self.state = ConnectionLifecycle::Faulted {
                    reason: format!(
                        "VIN mismatch after reconnect: expected {pre}, got {new}"
                    ),
                    hint: Some(
                        "Verify the adapter is connected to the same vehicle before continuing."
                            .to_string(),
                    ),
                };
            }
            (Some(pre), None) => {
                self.state = ConnectionLifecycle::Faulted {
                    reason: format!(
                        "Could not verify VIN after reconnect: expected {pre}, got none"
                    ),
                    hint: Some(
                        "Verify ignition is on and retry vehicle identification.".to_string(),
                    ),
                };
            }
            _ => {
                self.state = ConnectionLifecycle::Connected { transport_name };
            }
        }
        self.state.clone()
    }

    /// Cancels any active or pending reconnect and returns to `Disconnected`.
    pub fn cancel(&mut self) -> ConnectionLifecycle {
        self.attempts = 0;
        self.state = ConnectionLifecycle::Disconnected;
        self.state.clone()
    }

    pub fn state(&self) -> &ConnectionLifecycle {
        &self.state
    }

    fn backoff_for_attempt(&self, attempt: u8) -> u64 {
        let shift = attempt.saturating_sub(1).min(63) as u32;
        let multiplier = 1_u64.checked_shl(shift).unwrap_or(u64::MAX);
        self.policy
            .base_delay_ms
            .saturating_mul(multiplier)
            .min(self.policy.max_delay_ms)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transport::TransportError;

    #[test]
    fn test_rejected_never_triggers_reconnect() {
        let coord = ReconnectCoordinator::new(ReconnectPolicy::default());
        assert!(!coord.should_trigger(&TransportError::Rejected("busy".into()), 5));
    }

    #[test]
    fn test_io_and_threshold_timeouts_trigger_reconnect() {
        let coord = ReconnectCoordinator::new(ReconnectPolicy::default());
        assert!(coord.should_trigger(&TransportError::Io("reset".into()), 0));
        assert!(!coord.should_trigger(&TransportError::Timeout, 0));
        assert!(!coord.should_trigger(&TransportError::Timeout, 2));
        assert!(coord.should_trigger(&TransportError::Timeout, 3));
        assert!(coord.should_trigger(&TransportError::Timeout, 5));
    }

    #[test]
    fn test_exponential_backoff_capped_and_bounded() {
        let mut coord = ReconnectCoordinator::new(ReconnectPolicy::default());
        let expected_delays = [500_u64, 1000, 2000, 4000, 4000];
        let mut actual_delays = Vec::new();

        for (idx, _) in expected_delays.iter().enumerate() {
            let state = coord.begin_reconnect("link lost", None);
            match state {
                ConnectionLifecycle::Reconnecting {
                    attempt,
                    max_attempts,
                    next_retry_ms,
                    ..
                } => {
                    assert_eq!(attempt as usize, idx + 1);
                    assert_eq!(max_attempts, 5);
                    actual_delays.push(next_retry_ms);
                }
                other => panic!("expected Reconnecting, got {other:?}"),
            }
            assert_eq!(coord.next_backoff_ms(), Some(expected_delays[idx]));
        }

        assert_eq!(actual_delays, expected_delays);

        let sixth = coord.begin_reconnect("still lost", Some("check cable".into()));
        assert!(matches!(sixth, ConnectionLifecycle::Faulted { .. }));
        assert_eq!(coord.next_backoff_ms(), None);
    }

    #[test]
    fn test_vin_mismatch_transitions_to_faulted() {
        let mut coord = ReconnectCoordinator::new(ReconnectPolicy::default());
        coord.begin_reconnect("link lost", None);
        let state = coord.on_reconnect_success(
            "kdcan".to_string(),
            Some("WBAPH5C55BA123456"),
            Some("WBAVB13506KT00001"),
        );
        assert!(matches!(state, ConnectionLifecycle::Faulted { .. }));
        assert_eq!(coord.state(), &state);
    }

    #[test]
    fn test_vin_unreadable_after_reconnect_transitions_to_faulted() {
        let mut coord = ReconnectCoordinator::new(ReconnectPolicy::default());
        coord.begin_reconnect("link lost", None);
        let state = coord.on_reconnect_success(
            "kdcan".to_string(),
            Some("WBAPH5C55BA123456"),
            None,
        );
        assert!(matches!(state, ConnectionLifecycle::Faulted { .. }));
        assert_eq!(coord.state(), &state);
    }

    #[test]
    fn test_vin_match_or_absent_transitions_to_connected() {
        let mut coord = ReconnectCoordinator::new(ReconnectPolicy::default());
        coord.begin_reconnect("link lost", None);
        let state = coord.on_reconnect_success(
            "kdcan".to_string(),
            Some("WBAPH5C55BA123456"),
            Some("WBAPH5C55BA123456"),
        );
        assert_eq!(
            state,
            ConnectionLifecycle::Connected {
                transport_name: "kdcan".to_string(),
            }
        );

        let mut coord_no_pre = ReconnectCoordinator::new(ReconnectPolicy::default());
        coord_no_pre.begin_reconnect("link lost", None);
        let state_no_pre = coord_no_pre.on_reconnect_success(
            "enet".to_string(),
            None,
            Some("WBAVB13506KT00001"),
        );
        assert_eq!(
            state_no_pre,
            ConnectionLifecycle::Connected {
                transport_name: "enet".to_string(),
            }
        );
    }

    #[test]
    fn test_cancel_aborts_reconnecting_to_disconnected() {
        let mut coord = ReconnectCoordinator::new(ReconnectPolicy::default());
        coord.begin_reconnect("link lost", None);
        assert!(matches!(
            coord.state(),
            ConnectionLifecycle::Reconnecting { .. }
        ));

        let state = coord.cancel();
        assert_eq!(state, ConnectionLifecycle::Disconnected);
        assert_eq!(coord.state(), &ConnectionLifecycle::Disconnected);
    }
}
