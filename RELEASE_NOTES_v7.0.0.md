# BeeEmUu v7.0.0 — Field Validation, Replay & Trust

Released 2026-12-27.

v7.0.0 ships the entire post-v6.1.0 arc: hardware adapter health probing and
bounded auto-reconnect, deterministic offline session replay with one-click
VIN-redacted `ReplayBundle` export, E46 MS43 and generic OBD2 live-data
profiles, Ed25519 per-plugin author signatures and key pinning, an in-app
Plugin Sandbox & Permission Audit Inspector, auto-refreshing service-bay
freeze-frame correlation, KWP→UDS fault-read fallback, and Bulgarian (`bg`)
translation with 177-key i18n coverage.

## Upgrade

v5.1.0 and newer update themselves while no vehicle is connected — or use
**About → Updates → Check for updates**. Manual installers for Windows (MSI,
NSIS) and Linux (deb, AppImage) are attached, all signed.

## Adapter health probe, auto-reconnect & protocol fallback

- **Read-only adapter health probe (`probe_adapter_health`):** inspects K+DCAN
  adapters (port presence, FTDI `0403:6001` check, Linux sysfs and Windows
  registry `LatencyTimer != 1 ms` alert without modifying OS settings, and
  open/close sanity) and ENET adapters (link-local check + UDP `13400` DoIP
  discovery with zero hardcoded car IPs).
- **Bounded auto-reconnect (`ReconnectCoordinator`):** retries transient drops
  (`500 ms` → `4000 ms`, max 5 attempts), stops Tester Present keep-alive and
  clears `AppState.unlocked` while reconnecting, never auto-retries
  `TransportError::Rejected`, and faults if `protocol::read_vin` mismatches or
  cannot verify vehicle identity on re-open.
- **KWP→UDS fault-read fallback:** automatically falls back to UDS fault reads
  when KWP service `18` is unsupported by the target ECU.

## Offline session replay & E46/OBD2 evidence

- **Desktop offline replay inspector:** choose **Replay file (offline)** in the
  connection bar to step through recorded sessions (`Prev` / `Next` / `Reset`)
  over `ReplayTransport` without physical hardware.
- **One-click VIN-redacted `ReplayBundle` export:** Traffic Monitor now exports
  VIN-redacted `ReplayBundle` JSON (`wmi` + `serial_last6` preserved; raw
  `62 F1 90`, `5A 90`, and `49 02` VIN hex responses scrubbed).
- **E46 MS43 & generic OBD2 profiles:** added `community/profiles/e46_ms43.toml`
  and `community/profiles/obd2_generic.toml`, paired with standalone KWP/OBD2
  evidence schema validation and the `rc-replay-gate` CI quality gate.

## Plugin author trust & permission audit

- **Ed25519 per-plugin author signatures & key pinning:** `marketplace_verify.js`
  verifies per-plugin author signatures, `marketplace_store.js` pins `authorKey`
  on install, and `marketplace_trust.js` flags `author-key-changed` and
  `author-key-dropped` before any update replaces a package.
- **Plugin Sandbox & Permission Audit Inspector:** inspect pinned author keys,
  granted capabilities, and refused or revoked session calls directly inside the
  Plugins view (`#plugin-audit-panel`).
- **Read-only boundary preserved:** vehicle writes (`clear-dtc`, `coding-write`,
  `ecu-write`, `flash-ecu`) remain refused across every plugin path.

## Service-bay correlation, Bulgarian i18n & CI stability

- **Service-bay interpretation view:** read-only `#service-bay-summary`
  correlates Predictive CBS state, recurring DTCs, and freeze-frame context,
  auto-refreshing on fault reads and CBS updates, with narrow-screen (`<=768px`)
  and light/dark `:focus-visible` accessibility improvements.
- **Bulgarian (`bg`) translation & 177-key i18n:** added `community/i18n/bg.json`,
  expanded EN/DE/FR/BG dictionaries from 56 to 177 keys, and added a 1-click
  `EN / БГ` toggle in the header.
- **Browser plugin isolation test fix:** fixed `scripts/test-plugins-browser.cjs`
  to extract `#view-plugins` with balanced `<section>` depth so the nested
  `#plugin-audit-panel` section no longer truncates `#view-plugins` in CI.

## Known limits

- Unverified profile coverage markers remain explicit until backed by real-car
  evidence records; simulator and replay fixtures do not promote a profile to
  real-car verified status.
- Plugin execution remains strictly read-only by design.

⚠️ Modifying vehicle electronics carries inherent risks. Always use a battery
maintainer before flashing or deep coding.
