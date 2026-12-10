# Feature status — v5.0.0 baseline

Audited 2026-10-19 against main at `bcf296474f77059314137de107f4bc7170c0ccde`.
This records source and integration evidence, not a real-car certification.

| Area | Implemented evidence | Remaining boundary |
|---|---|---|
| Desktop diagnostics | `src/index.html`, `src/js/main.js`, Rust core: scan, faults, live data, logging, guided checks, snapshots | Hardware coverage depends on chassis, ECU firmware and profile validation. |
| Shell (v6.0.0) | `shell_nav.js` (groups, command model, ranking, shortcuts, preference shape), `shell_boot.js` (rail labels, command palette, density, keyboard), CSS grid layout in `app.css` | Shell only: panels keep their interiors, no touch/mobile shell, and palette actions can only click controls that already exist. |
| First scan | `src/js/first_scan_guide.js` | Connection recovery and stale-reading handling need further work. |
| Vehicle history and repair comparison | Garage, diagnostic cases, passport, repair verification and snapshot comparison modules under `src/js/` | Cases restore local investigation records and session summaries; versioned workspace backup covers the local record stores, while full snapshot replay remains a separate workflow. |
| Analysis panels | `v3_ui.js`, `v4_ui.js`, signal quality, drive cycle, fleet, provenance, sensor plausibility and consensus modules | Results depend on supplied evidence. A module or passing unit test is not hardware validation or a calibrated diagnostic probability. |
| Installed plugins | `plugins_ui.js`, `plugin_runner.js`, API 1/2 package loader and registry client | Explicit JSON tools and data packs, plus the consented read-only session below. No automatic or unconsented vehicle access, and no vehicle writes. |
| Workspace backup | `workspace_backup.js` (v2 format with opt-in `workspace.json`, SHA-256, allowlist, preview, pre-restore snapshot, rollback, undo) + Vehicle Info panel | Local records and opt-in preferences only; exported log files stay excluded. Restore/undo are refused while connected and need an app restart. |
| Capability decision layer | `plugin_session.js` (one session per run: grants re-derived from the installed manifest, audit trail, live-data tokens, idempotent stop), `plugin_capability_bridge.js`, `plugin_bridge.js`, `plugin_host.js`, Diagnostics review panel, `scripts/test-plugin-session-browser.cjs` | Installed-package consent, host binding, revocation and stop/disable cleanup are integrated and verified end to end (update 8). Vehicle write capabilities remain refused. |
| Publisher trust | Signed registry (`marketplace_verify.js`, Ed25519), archive digest verified before extraction, package/registry agreement check, and `marketplace_trust.js` change review (publisher, capabilities, official status, downgrade, re-package, download host) in every consent panel | A digest is not a signature: individual packages are still trusted through the signed registry rather than an author key. Per-plugin author signatures and key pinning remain planned. |
| Installers | Public GitHub release v5.0.0 exists | The release had zero attached assets when checked on 2026-10-19. Use the download center to inspect current availability; building from source remains documented. |
| Hosted admin | Source integrated by PRs #368–#370 | Merge history does not establish production deployment or readiness. Deployment is a separate controlled operation. |

## Development update — 2026-11-30

- **Diagnostic cases:** Vehicle Info now links versioned local cases to Garage
  vehicles. Notes, selected fault reads, guided checks, and session summaries
  survive restart. Full snapshot replay and whole-workspace import/export stay
  in their dedicated workflows; see `docs/diagnostic-case-workspace.md`.
- **Analysis explainability:** Diagnostic v3/v4 panels expose their source
  records, channels, sample ranges, rejected input, and missing evidence through
  a shared expandable view. This is provenance for the displayed analysis, not
  independent validation of the underlying engine or real-car calibration.
- **Repair comparison:** Fresh live values are saved with baseline and follow-up
  scans. Cold/warm and other tolerance or unit mismatches are surfaced. Missing
  conditions limit the comparison; neither a matched nor mismatched result is a
  repair confirmation.
- **Shell (v6.0.0 "Cockpit"):** navigation is a grouped rail (Diagnose, Data,
  Vehicle, Extend) with labels that follow the active mode, plus a command
  palette (`Ctrl+K`), keyboard navigation (`Ctrl+B`, `Ctrl+1…9`,
  `Ctrl+Shift+D`), a shortcut reference (`?`) and a shell preference store that
  travels inside workspace backups. The rail is the pre-existing tab strip
  restyled and reordered, so panel behaviour and saved-tab restore are
  unchanged. 22 new tests (11 model, 11 jsdom) plus the chrome/theme audit.
- **Workspace backup (update 7):** Vehicle Info exports the local record
  stores, plus opt-in `workspace.json` preferences, into one versioned JSON
  file and restores them through a checksum-verified preview with keep-local
  defaults, a pre-restore snapshot, batch rollback, and a verified undo.
  Exported log files remain outside the format. See `docs/workspace-backup.md`.
- **Read-only plugin session (update 8, 2026-12-10):** an installed package now
  completes a consented host read through one session per run. Grants are
  re-derived from the installed manifest rather than the frame's claim, a
  refusal the user recorded stays refused for the run, revocation takes effect
  on the next call, live data reaches only the workers that asked for it, and
  stopping the run releases every subscription and removes the frame. Vehicle
  writes stay refused. See `docs/plugin-session.md`.
- **Publisher review (update 9, 2026-12-10):** every install and update shows
  what changed about trust — a renamed publisher, a newly requested capability,
  dropped official status, a downgrade, a same-version re-package or a moved
  download host — before anything is replaced; a different package id is
  refused. See `docs/plugin-trust.md`.
- **Contribution evidence (update 10, 2026-12-10):** plugin and data
  contributions ship a `contribution.json` with their reproduce command and
  digest-verified captures, from templates that CI validates. See
  `docs/contributions.md`.

## Hardware evidence still needed

The roadmap retains B58/N55 UDS, N52/N54 local-ID and E-series broadcast
validation work. Preserve verification markers until a report identifies the
chassis, ECU firmware, adapter, parameter, units and observed result. Do not
promote a profile to verified based only on simulator or unit-test success.

## Source of truth

`package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json` describe
the source version. GitHub release assets describe downloadable installers.
`ROADMAP.md` preserves historical cycles; `docs/next-updates.md` records the
next proposed sequence. This audit does not bump versions or publish a release.
