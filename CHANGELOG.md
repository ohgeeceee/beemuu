# Changelog

All notable changes to BeeEmUu are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [7.1.0] — 2027-01-01

### Repair verification job sheet

- **Printable / exportable job sheets for repair comparisons:** every saved before/after repair check can be printed as a standalone page or exported as CSV, showing the operating-condition result, fault-memory changes and live-value deltas with an explicit "evidence comparison only" disclaimer. The core is pure and DOM-free with 15 tests; the UI adds print/CSV controls to the Repair verification panel (PR #445).
- **Release-notes guard:** replaced the stale repo-root file-count assertion with a check that the current version ships curated notes.

## [7.0.0] — 2026-12-27

# BeeEmUu v7.0.0 — Field Validation, Replay & Trust

Released 2026-12-27.

v7.0.0 consolidates the entire post-v6.1.0 arc (`v6.2.0`–`v7.0.0` drafts plus
PRs #441–#442): physical adapter health probing and bounded auto-reconnect,
deterministic offline session replay with VIN-redacted `ReplayBundle` export,
E46 MS43 and generic OBD2 live-data profiles, Ed25519 per-plugin author
signatures and key pinning, an in-app Plugin Sandbox & Permission Audit
Inspector, auto-refreshing service-bay freeze-frame correlation, KWP→UDS
fault-read fallback, and Bulgarian (`bg`) translation with 177-key i18n
coverage.

### Adapter Health, Auto-Reconnect & Protocol Reliability

- **Adapter health probe & bounded auto-reconnect (PR #426, #430):**
  - Read-only `probe_adapter_health` command (`kdcan`: port presence, FTDI
    `0403:6001` check, Linux sysfs and Windows FTDI registry `LatencyTimer != 1 ms`
    alert without OS mutation, open/close sanity; `enet`: link-local check +
    UDP `13400` DoIP discovery with zero hardcoded car IPs).
  - Bounded `ReconnectCoordinator` (`500 ms` → `4000 ms`, max 5 attempts):
    stops `keepalive.rs` and clears `AppState.unlocked` on `Reconnecting`,
    never auto-retries `TransportError::Rejected`, and transitions to `Faulted`
    if `protocol::read_vin` mismatches or cannot verify VIN on re-open.
  - Wired `get_latest_can_frames` for `SimTransport` (`#btn-check-adapter`,
    `#probe-result`, `#reconnect-banner`, and First BMW Scan Guide hints).
- **KWP→UDS fault-read fallback (PR #442):** Falls back to UDS fault reads
  automatically when KWP service `18` is unsupported by the target ECU.

### Offline Session Replay & Evidence Packs

- **Deterministic `ReplayTransport` & desktop step inspector (PR #427, #432, #433):**
  - Added `TransportConfig::Replay`, `replay_status` / `replay_step` Tauri
    commands, `"Replay file (offline)"` connection mode, and `#replay-controls`
    step inspector (`Prev` / `Next` / `Reset`).
  - Added standalone [docs/evidence/schema-kwp-obd2.json](docs/evidence/schema-kwp-obd2.json),
    baseline fixtures (`e46-ms43.kwp.json`, `obd2-generic.obd2.json`), and
    `validate_kwp_obd2_records` in `scripts/validate_evidence_packs.py`.
- **One-click VIN-redacted `ReplayBundle` export (PR #427, #430, #437):**
  - Added `src/js/replay_bundle.js` (`buildReplayBundle`, `parseReplayBundle`,
    `trafficEntriesToKwpObd2Pack`) with VIN redaction (`wmi` + `serial_last6`,
    plus raw VIN-read hex scrubbing for `62 F1 90`, `5A 90`, `49 02`) and
    `"Replay JSON"` (`#btn-traffic-replay-export`) in Traffic Monitor.
- **E46 MS43 & generic OBD2 live-data profiles (PR #434):**
  - Added `community/profiles/e46_ms43.toml`, `community/profiles/obd2_generic.toml`,
    `docs/evidence/coverage.toml` gap mappings, and regenerated `signal_index`
    and `frontend/engines/{e46_ms43,obd2_generic}.html`.

### Plugin Author Trust & Permission Audit

- **Ed25519 per-plugin author signatures & key pinning (PR #435):** Added
  `verifyAuthorSignature` in `marketplace_verify.js`, pinned `authorKey`
  storage in `marketplace_store.js`, and `author-key-changed` /
  `author-key-dropped` review items in `marketplace_trust.js`.
- **Plugin Sandbox & Permission Audit Inspector (PR #436):** Added
  `src/js/plugin_audit_view.js` and `#plugin-audit-panel` in the Plugins view.

### Service-Bay Interpretation, i18n & Quality Gates

- **Service-bay view & freeze-frame correlation (PR #428, #431, #438):** Added
  read-only `src/js/service_bay_view.js` (`#service-bay-summary`) with
  `correlateFreezeFrames`, `formatServiceBayText`, and live auto-refresh on
  `beemuu:fault-read` and CBS snapshot updates, plus narrow-screen (`<=768px`)
  and light/dark `:focus-visible` accessibility polish.
- **Bulgarian (`bg`) translation & 177-key i18n expansion (PR #441):** Added
  `community/i18n/bg.json`, expanded EN/DE/FR/BG dictionaries from 56 to 177
  keys with `data-i18n-placeholder` / `data-i18n-aria-label` support, and added
  a 1-click `EN / БГ` header toggle (`#btn-lang-toggle`).
- **CI & RC Quality Gate (PR #427, #439, release fix):** Added and expanded the
  `rc-replay-gate` CI job, and fixed `scripts/test-plugins-browser.cjs` to use
  balanced `<section>` extraction so the nested `#plugin-audit-panel` section
  no longer truncates `#view-plugins` during browser isolation tests.

## [6.1.0] — 2026-12-10

# BeeEmUu v6.1.0 — Trust and Evidence

Released 2026-12-10.

v6.1.0 is the trust release. A marketplace plugin only reaches the vehicle
through a session that carries its consent, its audit trail and its stop; an
update shows what changed about its publisher and permissions before it
replaces anything; and a contribution now carries digest-verified evidence
instead of a claim in a pull request. It also fixes the release pipeline that
had been publishing boilerplate in place of these notes.

## Upgrade

v5.1.0 and newer update themselves while no vehicle is connected — or use
About → Updates → Check for updates. Manual installers for Windows (MSI, NSIS)
and Linux (deb, AppImage) are attached, all signed.

## What's inside

- **Read-only plugin session** — one session per run; grants re-derived from the
  installed manifest, revocation that takes effect on the next call, live data
  delivered only to the workers that asked for it, an idempotent stop, and an
  audit trail the Diagnostics panel can show.
- **Publisher and permission review** — a renamed publisher, a newly requested
  capability, dropped official status, a downgrade, a same-version re-package or
  a moved download host is shown before anything is replaced.
- **Evidence-backed contributions** — templates plus a validator that re-hashes
  every capture, refuses paths that escape the submission, and checks declared
  capabilities against the vocabulary the app actually enforces.
- **Release notes on the release page** — the curated notes file is now applied
  at publish time, and a missing one warns instead of shipping silently.

### Update 8 — read-only plugin integration

An installed package now completes a consented host read through one session
per run, and denial, revocation and stop/disable cleanup are verified end to
end.

- **New `src/js/plugin_session.js`** (`window.BeemuuPluginSession`): one
  session per plugin run holding the grants (re-derived from the installed
  manifest, never from the frame), the audit trail, the live-data
  subscriptions and the stop. `revoke()` / `restore()` act on a live grant,
  `stop()` is idempotent and reports what it released, and `publish()` is a
  no-op once stopped.
- **`marketplace_runner.startPlugin()` resolves every worker call through the
  session.** `readVin` / `readDtc` go through `session.call`, a refused read is
  now answered with its reason instead of being dropped, `subscribeLive`
  returns a session token keyed to the worker's call id, release releases that
  token, and shutdown stops the session. The runner returns the session and
  `audit()` so the UI can revoke mid-run.
- **One capability vocabulary.** The decision layer's invented
  `subscribe-live` was renamed to **`live-data`**, the name the shipped runtime,
  the marketplace spec and the planning doc already used; a frame built with
  the old name was rejected by the context validator before it reached the
  bridge.
- **Fixed the host adapter.** `plugin_host.js` exposes positional methods while
  `createRunner()` hands a host function the args array; the adapter now joins
  the two, so `subscribeLive(listener)` is called with the listener instead of
  the array — previously the host threw, the runner answered
  `host_unavailable`, and the plugin silently never received data.
- **Audit gap closed.** The decision layer's audit view now renders the
  session's stop event (`stop — released N subscriptions`) instead of dropping
  it.
- **Verification.** 11 vertical tests in `src/js/plugin_session.test.js`
  (real host, real frame bridge, real context) covering grant, refusal,
  revocation, denial by the user, a lying frame, undeclared methods, live-data
  delivery and release, and stop; plus
  `scripts/test-plugin-session-browser.cjs`, a real Chromium pass with a real
  sandboxed iframe that reads the host's faults, refuses the read after
  `revoke("read-dtc")`, removes the frame on `stop()` and confirms an
  undeclared read has no method to call. The browser pass is wired into the
  `plugins-browser` CI job. See [docs/plugin-session.md](docs/plugin-session.md).

Vehicle write capabilities remain refused: this session carries reads only.

### Release process — curated notes now reach the release page

`RELEASE_NOTES_vX.Y.Z.md` was written for every release but never applied: the
build job hands the packer a generic body, and `publish-release` only
un-drafted the release. Every release page up to and including v6.0.0 shipped
that generic text while the curated notes sat in the repository. The publish
job now checks out the tagged tree, applies `--notes-file` when the notes file
is present, and warns instead of publishing silently when it is not. Guarded by
`src/js/test/release_wiring.test.cjs`.

### Update 9 — publisher and permission review

An update no longer arrives as "Installed version X — this will replace it".
It arrives as a list of what actually changed about trust, and nothing is
replaced silently.

- **New `src/js/marketplace_trust.js`** — compares the installed record with
  the incoming registry entry: publisher change, capability added, official
  status dropped, downgrade, same version with different bytes, and a moved
  download host are review items; removed capabilities and the version move are
  reported. A different package id is refused outright. `routine` / `review` /
  `refused` verdicts, plain-text `describe()`.
- **Consent panels show it.** Registry install-update, update-all and sideload
  all render the review; update-all skips an entry that is not that plugin and
  counts only the accepted ones on the confirm button.
- **Installs record where the bytes came from.** `downloadUrl` is stored beside
  the digest so a later update can report a moved host. Older records keep
  their exact shape and the check is skipped rather than guessed.
- **One capability vocabulary, again.** The model names capabilities and never
  classifies them; the grant table stays the single place that decides what is
  grantable.
- **Verification.** 17 model tests, 2 consent tests in the real jsdom UI, and a
  store round-trip guard. Full suite: 1297 tests, 1296 pass, 1 known platform
  skip.

Per-plugin author signatures remain unimplemented and are stated as such: a
package's trust still runs through the signed registry and its digest. See
[docs/plugin-trust.md](docs/plugin-trust.md).

### Update 10 — evidence-backed contributions

A plugin or data contribution now carries its own evidence, and CI checks it.

- **Templates.** `templates/contribution/plugin/` and
  `templates/contribution/data/` are complete, valid submissions a contributor
  copies: `contribution.json`, the package or payload, and at least one capture
  with a digest.
- **New `scripts/validate-contribution.cjs`.** Refuses unknown keys, a missing
  or short `sourceCommit`, a missing reproduce command, an empty capture list, a
  capture whose bytes no longer match its recorded `sha256`, a path that escapes
  the submission, a `plugin.json` that disagrees with the record, a capability
  the app does not know, and a data payload whose digest does not match. The
  capability list is read from `plugin_capabilities.js`, so a submission is
  validated against the vocabulary the runtime actually enforces.
- **Wired into review and CI.** The pull-request template asks for the
  submission contract, the `js` CI job validates both shipped templates, and
  the validator's own 17 tests build throwaway submissions to prove each
  refusal.
- **Documented.** `docs/contributions.md` is the contract; it states plainly
  what the validator checks (traceability, containment, agreement, vocabulary)
  and what it does not (running the plugin, judging a capture's correctness,
  signing anything).

Full suite: 1314 tests, 1313 pass, 1 known platform skip.

## [6.0.0] — 2026-12-03

# BeeEmUu v6.0.0 — Cockpit

Released 2026-12-03.

v6.0.0 is the shell release: the navigation, the command surface and the
preference layer were rebuilt around the panels, and the work proposed for
5.7–5.9 was absorbed into it rather than shipped as three chrome minors. See
[docs/v5.7_to_v6.0_plan.md](docs/v5.7_to_v6.0_plan.md) for that decision and
[docs/v6.0-shell.md](docs/v6.0-shell.md) for the design.

## What's new

- **Grouped navigation rail.** The flat tab strip becomes a left rail grouped
  into Diagnose, Data, Vehicle and Extend, with a per-group hint. A group's
  label disappears when the current mode hides every tab in it.
- **Command palette (`Ctrl+K`).** Fuzzy search over every view and over the
  controls the shell is allowed to reach — connect, export a backup, restore a
  backup, discover ENET vehicles, refresh the marketplace, open Share / Export,
  About. Enter runs the highlighted command; running an action switches to the
  view that owns it first.
- **Keyboard-first shell.** `Ctrl+B` hides or shows the rail, `Ctrl+1…9` jumps
  to the nth visible view (skipping tabs the current mode hides), `Ctrl+Shift+D`
  switches density, `?` opens the shortcut reference, `Esc` closes overlays.
- **Density.** Comfortable / compact tightens the content and panel chrome.
- **Shell preferences.** Rail state, density and palette use are remembered in
  `beeemuu.shell.v1` and travel inside workspace backups.

## Under the hood

- `shell_nav.js` is a pure model (groups, commands, ranking, shortcuts,
  preference shape) with 11 unit tests; `shell_boot.js` is the DOM layer with
  11 jsdom tests. No panel code changed for the shell to work.
- The rail is the existing `.tab` strip, restyled and reordered: `main.js`
  keeps its handlers, `applyMode()` keeps its filtering, and saved-tab restore
  is untouched.
- The layout is a CSS grid on `<body>`; collapsed navigation sets the rail
  column to zero, and `≤860px` collapses it regardless of the saved state.
- A corrupt or partial shell store degrades to defaults; the store is capped at
  512 bytes and a failed save is swallowed.
- The shell adds no vehicle capability. Palette actions click existing controls
  only, and vehicle writes remain out of scope.

## Known limits

- Panels keep their interiors; this release changes the shell around them.
- No touch/mobile shell — the rail collapses, but a phone-sized diagnostic
  surface needs its own adapter story.
- Two themes only (light/dark). The token layer supports more.

## Upgrade

v5.1.0 and newer update themselves while no vehicle is connected — or use
About → Updates → Check for updates. Manual installers for Windows (MSI,
NSIS) and Linux (deb, AppImage) are attached, all signed.

## [5.6.0] — 2026-12-03

# BeeEmUu v5.6.0 — Workspace Backup

Released 2026-12-03.

v5.6.0 ships update 7 of the approved sequence: a single versioned workspace
backup that can be exported, inspected, selectively restored, and undone.

## What's new

- **One versioned workspace file.** Garage vehicles, diagnostic cases, repair
  evidence, service history, investigation stores, gauge layout and installed
  plugins export into one JSON document guarded by a SHA-256 checksum.
- **Opt-in preferences.** Format v2 can carry `workspace.json` (theme, mode,
  active tab, connection and profile fields) when the user ticks the preference
  box. Version 1 backups remain readable.
- **Restore preview.** Every item is classified new, changed, identical or not
  checked against current state before anything is written. Changed items
  default to keep-local; replacing one is an explicit tick or an explicit
  "Replace everything" confirmation.
- **Pre-restore snapshot and verified undo.** Each restore saves the previous
  values first, verifies every write by reading it back, rolls the whole batch
  back on failure, and can be undone from the panel.
- **Diagnostic cases.** Vehicle Info links versioned local cases to Garage
  vehicles; notes, selected fault reads, guided checks and session summaries
  survive restart. Corrupt or future-version case stores are preserved, never
  replaced.
- **Analysis explainability.** v3/v4 panels expose source records, channels,
  sample ranges, rejected rows and gaps, and say when capture-time freshness was
  not retained.
- **Repeatable repair verification.** Fresh operating conditions are saved with
  each scan, and cold/warm, tolerance, unit and missing-evidence mismatches are
  surfaced.

## Under the hood

- `workspace_backup.js` restores raw, previously validated strings by
  allowlisted key or the single allowlisted preference file — never a parsed
  merge — so a crafted backup cannot inject properties into live state.
- Limits: 4 MiB per record, 256 KiB per preference file, 8 MiB per backup, 250
  records, 40 saved log sessions.
- Restore and undo are refused while a vehicle session is connected, and the app
  is restarted to load restored stores.
- One new CI job, `workspace-backup-browser`, drives export, preference preview,
  selective restore and undo in a real browser.

## Known limits

- Exported log files in `~/beeemuu-exports/` are not part of a backup; use the
  Logging tab for those.
- The automated passes prove format, verification and rollback. A restore has
  not yet been exercised between two real machines.

## Upgrade

v5.1.0 and newer update themselves while no vehicle is connected — or use
About → Updates → Check for updates. Manual installers for Windows (MSI,
NSIS) and Linux (deb, AppImage) are attached, all signed.

## [5.5.0] — 2026-11-28

# BeeEmUu v5.5.0 — Marketplace Polish

Released 2026-11-28.

v5.5.0 ships the three P2 items from the plugin-confidence plan: faster
marketplace browsing, useful private storage for plugins, and a complete starter
for community authors.

## What's new

- **Category tabs and sorting.** Combine the existing marketplace search with
  Diagnostics, Coding, Reporting, Data, UI, and Tools tabs. Sort by name,
  category, or official-first; installed-only plugins follow the same controls
  and remain manageable offline.
- **Private per-plugin storage.** Marketplace packages can asynchronously get,
  set, remove, and clear string values through `context.storage`. The parent app
  mediates every operation and enforces 100 keys, 80 UTF-8 bytes per key,
  16 KiB per value, and 64 KiB total per plugin. The opaque-origin iframe remains
  isolated, with no direct browser storage or network access.
- **Storage insight and control.** Installed-plugin cards show package size,
  saved-data size, and key count. Clearing data requires explicit confirmation,
  stops a running copy, and keeps the plugin and enabled choice. Updates preserve
  saved data; removing a plugin deletes it.
- **Plugin author starter.** The marketplace repository now includes a working
  `packages/template/`, a full `AUTHORING.md` guide, and a stdlib-only
  deterministic packager that prints the release archive's size and SHA-256.
  Contributor docs, the submission checklist, and CI all point authors through
  the same tested workflow.

Signed-registry verification, package SHA-256 checks, explicit capability
consent, disabled-by-default installation, and the prohibition on plugin
vehicle-write capabilities are unchanged.

## Under the hood

- `marketplace_registry.js` provides stable sorting without mutating registry
  data; the UI combines sorting, categories, and text search.
- `marketplace_store.js` validates and bounds private string data, while
  `marketplace_runner.js` exposes only promise-based host-mediated storage calls.
- Tests cover filtering and sorting, data quotas and invalid keys, clear-data
  consent and cancellation, update preservation, and a real harness
  postMessage storage round trip.
- The author starter packages exactly `plugin.json`, `main.js`, and `README.md`;
  its tests cover reproducibility, checksums, invalid descriptors, missing
  source, and oversized input.

## Upgrade

v5.1.0 and newer update themselves while no vehicle is connected — or use
About → Updates → Check for updates. Manual installers for Windows (MSI,
NSIS) and Linux (deb, AppImage) are attached, all signed.

## [5.4.0] — 2026-11-28

# BeeEmUu v5.4.0 — Verified Registry

Released 2026-11-28.

v5.4.0 ships the two P1 items from the plugin-confidence plan: cryptographic
verification of marketplace listings and per-version release notes before a
plugin is installed or replaced.

## What's new

- **Signed plugin registry.** `plugins.beemuu.com` now publishes an Ed25519
  signature over the exact bytes of `registry.json`. BeeEmUu verifies that
  signature with a pinned public key before accepting or caching a fresh
  listing. Tampered content, malformed signatures, and signatures from the
  wrong key are refused; cached listings and installed-plugin management stay
  available.
- **Clear transition behavior.** A registry without a signature remains
  readable during the legacy transition, with a visible unsigned-registry
  notice. Systems without Ed25519 WebCrypto support also receive an explicit
  notice. Offline cache use never claims fresh signature verification.
- **Release notes on consent.** Plugin manifests can now include up to 4,000
  characters of plain-text `changelog` notes. The single install/update and
  Update-all consent dialogs show those notes before replacing a working
  plugin. Notes render as text, never HTML.

Package SHA-256 verification, explicit capability consent, disabled-by-default
installation, and the prohibition on plugin vehicle-write capabilities are
unchanged.

## Under the hood

- `marketplace_verify.js` validates the signature document and verifies pure
  RFC 8032 Ed25519 through WebCrypto without a vendored cryptography library.
- `marketplace_ui.js` verifies exact response bytes, refuses invalid listings
  before caching, exposes trust status, and renders optional release notes.
- The plugins repository validates `changelog`, signs the tested Pages artifact
  with PyNaCl, and fails deployment if signing cannot complete.
- Tests cover genuine and tampered signatures, malformed documents, key
  identity, unsigned fallback, invalid-signature cache/management behavior,
  changelog validation, and a full update that preserves enabled state.

## Upgrade

v5.1.0 and newer update themselves while no vehicle is connected — or use
About → Updates → Check for updates. Manual installers for Windows (MSI,
NSIS) and Linux (deb, AppImage) are attached, all signed.

## [5.3.0] — 2026-11-28

# BeeEmUu v5.3.0 — Plugin Confidence

Released 2026-11-28.

v5.3.0 delivers the two P0 items from the v5.3 plan: the marketplace's last
offline gap is closed, and app updates are no longer a silent background
process.

## What's new

- **Sideload installs.** Install a marketplace `.zip` straight from disk —
  no network needed. The app hashes the archive locally, shows the full
  SHA-256 in the consent dialog next to a plain "unverified source" warning
  (there is no registry digest to compare), and validates `plugin.json`
  through the same extraction path as registry installs. Sideloaded plugins
  start disabled, appear as managed cards even though they are not in the
  registry, and can be updated from the registry later if the id matches.
- **About → Updates panel.** Current version, a manual **Check for
  updates** button, live download progress, and a link to the release notes
  for the incoming version. Manual checks report up-to-date, available, or
  failure with a retry. The automatic loop and the button share one busy
  flag so they cannot race, and the long-standing safety rule is unchanged:
  nothing downloads or relaunches while a vehicle is connected.

## Under the hood

- `marketplace_ui.js`: sideload staging + consent (`stageSideload`,
  `renderSideloadConsent`) reusing the bounded zip reader and the existing
  install/consent components.
- `update_status.js`: new pure helpers (version parsing, release-notes URL,
  updater event → progress folding) with full node test coverage;
  `auto_update.js` is now thin webview glue over the same helpers, bundled
  by esbuild as before.
- New tests: 3 jsdom sideload scenarios (consent + confirm, malformed
  archive refusal, cancel) and 4 helper suites for update status.
  1181 frontend tests pass.

## Upgrade

v5.1.0 and newer update themselves while no vehicle is connected — or use
About → Updates → Check for updates. Manual installers for Windows (MSI,
NSIS) and Linux (deb, AppImage) are attached, all signed.

## [5.2.0] — 2026-11-27

# BeeEmUu v5.2.0 — Offline Marketplace

Released 2026-11-27.

The marketplace no longer depends on being online. v5.1.0 shipped the Plugin
Marketplace tab and signed auto-updates; v5.2.0 makes the marketplace usable
in the places diagnostics actually happens — workshops with poor or no
connectivity — and cuts the clicks needed to keep plugins current.

## What's new

- **Offline marketplace browsing.** The last successfully validated registry
  is cached locally. If plugins.beemuu.com is unreachable, the Plugins tab
  shows the cached listing with a clear notice instead of an empty grid.
  Cached JSON is re-validated before use; a corrupt cache is discarded, never
  trusted.
- **Installed plugins are always manageable.** Enable, disable, open and
  remove work with no network at all — even with no cache. Plugins missing
  from the current listing get their own card instead of disappearing.
- **Update all.** When two or more plugins have updates, one confirmation
  covers the batch. Every package still passes SHA-256 verification against
  the registry before install, a failing download leaves that plugin at its
  current version, and the results are listed per plugin.
- **Updates keep your choices.** Updating a plugin (single or batch) now
  preserves its enabled/disabled state instead of resetting it to disabled;
  a running copy is stopped before the replace.
- **Marketplace filter.** A search box narrows cards by name, id,
  description, author or category, case-insensitively.

## Under the hood

- `marketplace_store.js`: advisory registry cache (`saveRegistryCache` /
  `loadRegistryCache`) with a 256 KiB cap, stored separately from installed
  plugin state.
- `marketplace_registry.js`: pure `filterEntries` helper.
- `marketplace_ui.js`: shared verified-download pipeline for single and batch
  installs, offline rendering, update-all consent and results view.
- New jsdom UI tests drive the real module offline: no-cache management,
  cache restore with update badges, corrupt-cache handling, filtering and
  cache writes on refresh. 1174 frontend tests pass.

## Upgrade

Desktop releases ship with signed auto-updates — v5.1.0 installs update
themselves while no vehicle is connected. Manual installers for Windows
(MSI, NSIS) and Linux (deb, AppImage) are attached to this release.

## [5.1.0] — 2026-11-27

### Added — Tier A (v5.1.0 "Plugin Marketplace")

- **Marketplace in the Plugins tab** (#395): browse, verify, install, run and
  manage plugins from [plugins.beemuu.com](https://plugins.beemuu.com/)
  without leaving the app. Downloads are SHA-256-verified against the
  registry before extraction; the archive's `plugin.json` must match the
  registry entry on id and version or the install is refused; a consent
  screen shows every capability granted vs refused (with reasons), the
  verified digest, and the full source before anything is stored. Installed
  plugins are enabled/disabled, opened/stopped, updated in place when the
  registry publishes a newer version, and removed — all from the same
  section.
- **Sandboxed marketplace runner**: marketplace packages
  (`activate`/`deactivate`, `context.vehicle/ui/fs` per the marketplace
  `PLUGIN_FORMAT.md`) execute in an isolated iframe (opaque origin, CSP
  refuses all network). Vehicle reads are gated per declared capability
  through the existing deny-by-default capability bridge over the read-only
  plugin host; `ui` panels render inside the frame's own DOM; `filesystem`
  is a download-only export; `network` and all ECU-write capabilities are
  refused with reasons shown to the user.
- **New modules** (`src/js/`): `marketplace_registry.js` (schema validation,
  semver, update detection), `marketplace_zip.js` (digest verification,
  bounded zip reader), `marketplace_store.js` (bounded persistence),
  `marketplace_runner.js`, `marketplace_ui.js`, `marketplace_boot.js`
  (vehicle host fed from the read-only v3 bridge).

### Changed

- **Autonomy model** (CLAUDE.md, owner directive 2026-11-27): no human
  review is required for any tier. Tier B work lands autonomously with the
  protected-path flag and full review notes in the PR description as the
  audit trail; releases (version bumps, tags, installers) are
  agent-executed with the test matrix green as the gate. Irreversible and
  production-VPS actions still require an explicit per-occurrence owner
  instruction.

### Tests

- 17 new marketplace tests (registry validation, zip extraction with an
  in-test archive writer covering stored + deflate entries, store bounds,
  runner grant/refusal matrix and sandbox policy). Whole-suite state at
  this release: 1166 frontend tests via the CI glob — all pass.

## [5.0.1] — 2026-10-19

### Fixed

- Show adapter-specific connection recovery, reject missing K+DCAN ports and
  prevent duplicate connection attempts. Restore local controls when disconnect
  reports an error, while reporting that transport closure is unconfirmed.
- Live Gauges marks failed or five-second-old channels stale, clears cached
  values across profile/session changes and listener restarts, and ignores
  live-read responses from an earlier connection or profile.
- Add a real app-shell recovery regression to the browser CI job.

### Documentation

- Reconcile the v5.0.0 README and roadmap baseline; document installed-plugin
  integration limits and the audited installer availability.
- Record the next ten update cycles with acceptance targets and dependencies.

## [5.0.0] — 2026-10-15

### Added — Tier A (v5.0.0 "Beemuu Platform")

- **Plugin capability bridge** (`src/js/plugin_capability_bridge.js`, 40 tests): the decision layer the shipped transport (`src/js/plugin_bridge.js`, untouched) asks before it carries a call out of the sandbox — validate a manifest, classify each capability, evaluate the grants, prompt for consent and record an audit line. This is the piece `ROADMAP.md` called "unbuilt work, not deferred work", and it is the first code in the product whose job is to **say no to another piece of code**.
- **Fail-closed, deny-by-default**: `granted` is false unless every gate passes; a missing or throwing injected `host[]` returns `{ok: false, reason: "host_unavailable"}` rather than a silent success; the write capabilities (`clear-dtc`, `coding-write`, `ecu-write`, `flash-ecu`) are recognised and classified `write` but always refused `not_permitted`, with no option that enables them; unknown and prototype/inherited names (`constructor`, `toString`) are denied as `unknown_capability` instead of falling through to allowed. Grants are re-derived from the manifest at call time, so a hand-forged `{granted: ["ecu-write"]}` still returns `not_granted`, and junk is rejected rather than coerced (non-plain-object manifests, blank ids, `__proto__`/`constructor`/`prototype` keys return `ok: false` with named errors and `manifest: null`). The module is inert: pure decision layer, no DOM, Tauri, fetch, timers or `eval`.
- **The v3.8-v5.0 panel layer** (`src/js/v4_ui.js`, `src/index.html` markup, `src/css/app.css`, 20 + 14 tests): one read-only Diagnostics/Garage panel per engine above, all built on the shipped v3 card/row vocabulary so a result card has one definition to change. `src/js/test/v4_wiring.test.cjs` reads the markup, CSS and `main.js` as text and fails if any panel binds an id the markup lacks, calls a global no engine publishes, or leans on a style class nobody authored — the failure mode that renders an empty box which looks like "no faults found".
- **Whole-suite state at this release**: 1130 tests via the CI glob (`src/js/**/*.test.js`, `src/js/**/*.test.cjs`, `frontend/**/*.test.js`) — 1129 pass, 1 skipped, 0 fail.

## [4.3.0] — 2026-10-15

### Added — Tier A (v4.3.0 "Second Opinion")

- **Weighted consensus over community repair opinions** (`src/js/opinion_consensus.js`, 35 tests): the registry already collects repair reports, but a list with two confident wrong answers beside one right one reads the same as a consensus. Opinions are normalised (missing fields become explicit `null`s with the problem named), weighted by source tier, mileage proximity and recency, tallied into agreement or contention, and every run is driven by an injected `now`.
- **Quorum is refused, never fudged**: fewer than `MIN_OPINIONS` (4) opinions or fewer than `MIN_DISTINCT_SOURCES` (2) independent sources returns verdict `insufficient`, winner `null`, score `null`, confidence 0, with evidence naming what was short — ten rows from one source count as one source, so a single voice cannot manufacture agreement, and one very confident workshop opinion is never rendered as a consensus. When the top two repairs sit within `CONTENTION_MARGIN` (0.25 relative lead, inclusive) the verdict is `contested` with an explicit `{leader, challenger, margin, threshold, note}` block instead of a crowned leader. A winner's score is its weighted **share** of the tally, and every produced string is swept against `/probability|likelihood|% chance/i`.
- **Panel.** The read-only panel for this engine is part of the v3.8-v5.0 panel layer (`src/js/v4_ui.js`), which ships with v5.0.0 because its wiring tests read every engine file in the arc; `src/js/test/v4_wiring.test.cjs` pins every panel id, global and style class against the markup, so a panel bound to something that does not exist cannot ship.

## [4.2.0] — 2026-10-15

### Added — Tier A (v4.2.0 "Cross-Check")

- **Physical cross-checks between sensor pairs** (`src/js/sensor_plausibility.js`, 34 tests): the v3 engines read channels one at a time, but quantities in a car are not independent — intake air and manifold pressure move with rpm, coolant and oil warm together, lambda lives near 1. Channels are resampled onto a shared grid (pairing only samples within `MAX_SKEW_S`), correlated with a zero-variance guard that returns `null` rather than leaking `NaN` into a verdict, and checked for a growing, constant or sign-flipping disagreement via `residualTrend`. It is the first feature that can say a **specific sensor is lying** rather than merely odd.
- **Attribution only when the evidence points one way** (cold oil vs coolant -> oil; MAP measured below baro, which is physically impossible -> MAP; lambda outside [0.7, 1.3] against the fuel trim -> lambda; speed reading zero above `MOVING_RPM` in gear -> speed; voltage below `CHARGING_MIN_V` at speed -> battery). When both sides could explain it the verdict is `inconclusive` with attribution `null`, and it returns `unknown` rather than a guess when a channel is absent, flat, or short of `MIN_PAIRED_SAMPLES` (5) overlapping samples. Verdicts rank worst-first; a healthy log reports zero mismatches.
- **Panel.** The read-only panel for this engine is part of the v3.8-v5.0 panel layer (`src/js/v4_ui.js`), which ships with v5.0.0 because its wiring tests read every engine file in the arc; `src/js/test/v4_wiring.test.cjs` pins every panel id, global and style class against the markup, so a panel bound to something that does not exist cannot ship.

## [4.1.0] — 2026-10-15

### Added — Tier A (v4.1.0 "Provenance")

- **Service-history plausibility** (`src/js/service_provenance.js`, 35 tests): audits a history the fleet board and the maintenance dossier would otherwise take at face value — odometer reversals (`odometer_reversal`, with both readings named), back-dated entries, the same service billed twice, and per-item cost outliers by a robust median-absolute-deviation rule. Every check emits `{kind, severity, indices, detail}` so the UI points at the rows instead of handing back a verdict from nowhere.
- **The strongest thing it will say is "no inconsistency detected"**: fewer than `MIN_ENTRIES` (3) entries returns verdict `insufficient` with a finding saying how many are needed, unparseable dates and missing odometers become high-severity findings naming the entry index (so such a history can never be "consistent"), and `costOutliers` with fewer than `MIN_COST_ENTRIES` (5) priced entries reports `cost_unjudged` — not the same as clean. `now` is injected, so a verdict never guesses today.
- **Panel.** The read-only panel for this engine is part of the v3.8-v5.0 panel layer (`src/js/v4_ui.js`), which ships with v5.0.0 because its wiring tests read every engine file in the arc; `src/js/test/v4_wiring.test.cjs` pins every panel id, global and style class against the markup, so a panel bound to something that does not exist cannot ship.

## [4.0.0] — 2026-10-15

### Added — Tier A (v4.0.0 "The Fleet")

- **Garage-scale fleet health board** (`src/js/fleet_dashboard.js`, 33 tests): the first view in the product whose subject is the fleet rather than the vehicle. Each vehicle is graded on open fault codes and service overdue-ness, per tracked item and per vehicle, with cost totals and a cross-vehicle ranking, so an owner with three cars gets *which one needs me this week*. `now` is injected and `gradeVehicle(vehicle, now)` is byte-identical across repeated calls (epoch-days or ISO accepted interchangeably), so the board can be re-rendered or snapshotted without drifting.
- **Nothing is invented to fill a gap**: a vehicle that is not an object, has no usable `service_history`, or has a non-finite odometer gets `score: null, grade: null, confidence: 0`; a service entry with an unparseable date is a blocker whose refusal reason **names each bad date verbatim**; an item with no positive finite interval is `unknown`, never `ok` by default. A non-monotonic, duplicated or unreadable odometer is surfaced through `odometerHealth.problems` in the recorded order (never sorted away) and costs score — the history is reported as suspicious rather than tidied up.
- **Panel.** The read-only panel for this engine is part of the v3.8-v5.0 panel layer (`src/js/v4_ui.js`), which ships with v5.0.0 because its wiring tests read every engine file in the arc; `src/js/test/v4_wiring.test.cjs` pins every panel id, global and style class against the markup, so a panel bound to something that does not exist cannot ship.

## [3.9.0] — 2026-10-15

### Added — Tier A (v3.9.0 "Drive Cycle Analyst")

- **Drive-cycle segmentation** (`src/js/drive_cycle.js`, 34 tests): splits a log into the unit a human actually reasons about — key on, driven, key off. `segment()` ends a cycle only when rpm returns to zero and **stays** there for `STOP_HOLD_S` of continuous idle (a traffic light is not the end of a trip), and reports a log that never sees rpm fall back as one open cycle rather than zero cycles. Each cycle carries idle share, rpm range and warm-up seconds (`WARM_TARGET_C`, `COLD_START_C`, `SLOW_WARMUP_S`, `LONG_IDLE_RATIO`), all traced to exported named constants.
- **It refuses rather than guesses**: `analyze()` returns `{cycles: [], summary: {verdict: "no_cycles", score: null, confidence: 0, evidence: [reason]}}` — never a grade — when there is no `rpm` channel, when there are fewer than `MIN_SAMPLES` (8) usable rpm samples, or when an all-zero log never reaches `ENGINE_START_RPM` (500), each with the reason spelled out. `classify()` on a cycle with fewer than 8 points returns verdict `unknown`, score `null`, confidence 0.
- **Panel.** The read-only panel for this engine is part of the v3.8-v5.0 panel layer (`src/js/v4_ui.js`), which ships with v5.0.0 because its wiring tests read every engine file in the arc; `src/js/test/v4_wiring.test.cjs` pins every panel id, global and style class against the markup, so a panel bound to something that does not exist cannot ship.

## [3.8.0] — 2026-10-15

### Added — Tier A (v3.8.0 "Signal Integrity")

- **Per-channel signal integrity** (`src/js/signal_quality.js`, 29 tests): scores each channel in a recorded log for the three ways a channel lies while still looking like data - **frozen** (one constant value for the whole log, the signature of a disconnected or default-filled sensor, penalty -55), **dropouts** (a hole longer than the expected sample interval, counted as a share of the log) and **noise** (sample-to-sample jitter relative to the channel's own span). `cleanPoints()` normalises a raw channel first and reports separately what it had to drop (unrepresentable samples) and what it collapsed (a repeated timestamp keeps its *last* read, the value a hold-last-value fallback would have produced) - a corrupted log and a coarsely timestamped one are different problems and the caller can tell them apart. The integrity pass runs **before** the interpreters, so a downstream verdict is not built on a channel that cannot be believed.
- **Panel.** The read-only panel for this engine is part of the v3.8-v5.0 panel layer (`src/js/v4_ui.js`), which ships with v5.0.0 because its wiring tests read every engine file in the arc; `src/js/test/v4_wiring.test.cjs` pins every panel id, global and style class against the markup, so a panel bound to something that does not exist cannot ship.

## [3.7.0] — 2026-10-15

### Fixed — app-shell chrome and theme coverage (v0.20.0 "Reach" cycle)


- **App-shell chrome and controls are no longer unstyled**: a rendered-DOM audit found 79 interactive elements — 43 distinct controls including the theme toggle and the profile/address/compare/import/scrubber inputs, plus their labels, `kbd` legends and `summary` chrome — and 46 classed chrome containers — the footer status bar, session bar, log annotations and shortcut legend, byte-watch grid, diagnostics columns, traffic table, self-test report, share/info/community panes, snapshot library, modals, schema builder and export results — matched by *no* rule at all, so they fell through to browser defaults and stayed light grey under the dark theme. They are now styled from the semantic token layer (`--input-bg`, `--surface-sub`, `--surface-sunken`, `--thead-bg`, `--border`, `--muted`, …), so both themes resolve from one source and the deliberately-paper print surface (`#print-report-host`) is unaffected.
- `scripts/test-chrome-visual.cjs` guards it: every chrome surface must have an authored rule, every control must be matched by one, the dark theme must paint no visible surface near-white, and each theme-responsive surface must actually re-skin. Run it with `CHROME_PATH=/opt/google/chrome/chrome node scripts/test-chrome-visual.cjs`; on a machine without a system Chrome, `npx playwright install chromium` first.

## [3.6.0] — 2026-10-06

### Added — Tier A

- **Maintenance status in the dossier and garage**: the printed vehicle dossier now labels each upcoming item *Overdue*, *Due soon* or *Scheduled* and leads the section with the counts, and each garage vehicle card carries an overdue/due-soon badge drawn from that vehicle's own dossier. Garage cards classify by due date only — a card has no mileage reading — and the report states plainly when mileage-based items could not be assessed because no current mileage was included. (#349)

### Fixed

- A missing mileage reading (`null`, empty, or absent) is no longer treated as 0 km when classifying upcoming maintenance, so mileage-based items are reported as scheduled rather than "past due" on a vehicle whose mileage was never read.

## [3.5.0] — 2026-10-06

### Added — Tier A

- **Vehicle dossier CSV import**: a dossier can now be restored from a CSV file, the inverse of the existing "Export CSV" flow, so a maintenance history exported to a spreadsheet can be edited and read back in. Columns are matched by name (with common synonyms), quoted fields carrying commas or line breaks are parsed per RFC 4180, and unrecognised columns are dropped rather than guessed at. A CSV carries work rows only, so importing replaces the work list and leaves the profile and upcoming items untouched. A file with no work-performed column is refused with a clear error instead of importing blank records. (#347)

## [3.4.0] — 2026-10-05

### Added — Tier A

- **Annual service-cost summary**: printed vehicle dossiers now total owner-entered parts and labor costs by service year and show the number of recorded jobs for each year. Entries without a valid service date are excluded from year totals. (#346)

## [3.3.0] — 2026-10-05

### Added — Tier A

- **Service dossiers for manual garage vehicles**: record, export, import, and print local maintenance histories for saved vehicles without reading or storing a VIN. Each manual vehicle keeps a separate dossier. (#345)

## [3.2.0] — 2026-10-05

### Added — Tier A

- **Upcoming maintenance due tracking**: planned service items now show whether they are overdue, due within 30 days or 1,000 km, or scheduled, using the latest vehicle mileage available. Status is informational and updates as due date or mileage is edited. (#344)

## [3.1.0] — 2026-10-05

### Added — Tier A

- **Per-vehicle fault history timeline** (`src/js/fault_timeline.js`, PR pending): review previously recorded DTC reads for the selected garage vehicle, including first and latest read dates and occurrence counts. The view labels records as historical and never presents them as a live scan or diagnosis.

## [3.0.0] — 2026-10-05

### Added — Tier A (v3.0.0 cycle: "The Car Remembers")

- **My Garage and repair comparisons** (`#322`): save vehicles locally, link
  logs to a selected VIN, and compare saved fault scans before and after work.
  Comparisons report scan evidence only and do not claim that a repair
  succeeded.
- **Drive log annotations** (`#322`): tag bookmarks as notes, symptoms,
  repairs, or road conditions; annotation types and notes survive Beemuu CSV
  export and import.
- **Maintenance and plugin trust details** (`#322`): associate owner-entered
  CBS items with service records, and review plugin package identity and its
  local SHA-256 digest before enabling it.

- **v3 plan** (`docs/v3_plan.md`): the next ten features, and the reasoning
  behind the order. The cycle's thesis is that the app is already good at
  asking a module a question once; v3 is about the *history* — what the ECU
  learned, keeps re-learning wrongly, or counts. That makes almost the whole
  cycle pure analysis over logs, snapshots and community TOML: no new transport,
  no ECU writes, nothing that can brick a car.
  - The plan also corrects `VISION.md`, which claims "14 designed, mostly
    unbuilt" and does not know about the seven features that did ship
    (Predictive CBS, Wiring Detective, Story Mode, Oracle, Second Opinion,
    Secure Share, beginner guides).
- **Misfire Pattern Recognition** (`src/js/misfire_patterns.js`): a DME tells you
  *how many* times cylinder 3 misfired and never *when* — and the "when" is the
  diagnosis. This correlates each misfire with the RPM, load, coolant, oil, IAT
  and knock-retard values that were true at that instant, histograms them per
  cylinder, and classifies the pattern: knock-detonation, cold-start injector
  leak-down, heat-related coil breakdown, high-load ignition, or all-cylinder
  vacuum/fuel-pressure.
  - `collectEvents()` derives events from a log session by watching each
    per-cylinder counter's rises. A cumulative counter and a boolean flag both
    read correctly without the caller knowing which ECU produced it, and a
    counter *reset* is re-seeded rather than reported as a negative event.
  - Live values are joined to events by time, not by index: log channels are
    sampled independently, so the most recent sample at or before the event is
    used, within a caller-set tolerance. Past the tolerance the value is
    dropped rather than attributed to the event as if it were current.
  - **A rule must own 70% of a cylinder's events to claim the diagnosis.**
    Below that the honest answer is "pattern unclear", and the per-rule evidence
    is still returned so the user can see why nothing was claimed. Confidence
    scales with how lopsided the match is, so a rule that barely clears the bar
    reports less certainty than one that owns every event.
  - Under 8 events, no diagnosis is offered at all. A pattern from three
    misfires is noise, and naming a part on it costs the user money.
- **Adaptation Drift Tracker** (`src/js/adaptation_drift.js`): long-term fuel
  trims and idle learnings start moving months before a code is ever set. This
  trends recorded adaptation values across sessions (least-squares over
  time), and reports slope, correlation, distance from the community threshold,
  and a projected crossing date.
  - **A series with fewer than 3 readings is `insufficient_data`, not "stable".**
    Flat because you measured it twice is a different claim from flat because it
    is flat, and the panel must not let a user read one as the other.
  - A projected date requires both a strong enough correlation *and* real
    history behind it. A crossing that already happened is not printed as a
    future date, and a projection centuries out is withheld rather than shown.
  - A parameter with no published community threshold can never escalate past
    `watch` — we do not know what "bad" means for it. Conversely, a value
    settling back down toward normal with a known limit is `ok`: that is the ECU
    recovering, not a problem.
  - The fit centers time internally. Uncentered least squares on epoch
    milliseconds squares to ~1e24 and loses the slope to rounding.
  - `recordObservation()` replaces a same-timestamp reading rather than
    appending: re-recording one session must not duplicate a point, which would
    flatter the correlation and invent a trend that did not happen.

- **Tuning Fingerprint Detector** (`src/js/tuning_fingerprint.js`): answers one
  question read-only — has this calibration been changed from stock? A log is
  binned into the (rpm x load) cells a community-published stock baseline
  describes, and each cell's mean is compared to the stock mean in
  standard-deviation units. Past 2 sigma is a real deviation.
  - **The headline is the most deviant cell, not the mean across cells.** A
    calibration retuned hard in one region of the map has been changed, and
    averaging that away against fifteen cells that matched stock would hide the
    only thing the user needs to know.
  - **A cell needs 8 samples before it counts.** One reading in a cell has a
    mean, and against a stock sigma of 1 that turns any offset into a "confirmed
    stage 2" verdict. Below-floor cells are counted as skipped so the coverage
    figure stays honest rather than quietly excluded.
  - Below 40% overall confidence the report refuses to say `is_tuned` at all: a
    log that covered a tenth of the operating range cannot speak for the
    calibration, and "we cannot tell" is the honest answer.
  - Samples outside the baseline's range are dropped, never clamped into an edge
    cell. Clamping would pile full-throttle pulls into a cell the stock grid
    never sampled and produce a z-score that is an artifact of the binning.
  - A stock cell with zero variance is floored before dividing, so a
    never-varying baseline cannot manufacture an unbounded z-score — while a
    genuine 6-degree offset is still caught.
  - **It never names a tuning platform.** `suspected_platform` is always null.
    The data supports "this deviated", not "who did it", and a wrong accusation
    aimed at a seller is a real harm.
  - It is not a map browser and never reads or writes calibration data.
  - Caught one real bug during review: a `deverged` typo meant every report
    silently returned `is_tuned: false`. The tests now cover both the
    diverged and stock paths end to end.

- **Flash Counter & History Auditor** (`src/js/flash_audit.js`): reconstructs each
  module's programming history from snapshots the user *already saved*, so it
  needs no new DID mappings and no live session. Every claim is derived from two
  readings the user took themselves. The most valuable diagnostic data on a
  used car is the one nobody shows you.
  - **It does not read flash counters from the ECU.** `TECH_SPECS.md` §14.3
    sketches DID 0xF199 and admits `flash_count: None, // requires BMW-specific
    DID`. Inventing a byte layout for an identifier no capture pins is how this
    project ends up confidently displaying the wrong date on someone's car, so
    the module parses counters the caller supplies and stays silent otherwise.
  - An **active diagnostic session is tracked but never counted as
    programming** — UDS DID 0xF184 is the current session, and a naive reader
    would report it as the last programming date.
  - A counter that **appeared** where there was none before is a coverage
    difference, not a flash. Conflating the two would invent history.
  - A **falling** counter is reported as `counter_reset`, never a flash:
    counters do not go down, so either the module was replaced or the scale
    changed.
  - Two readings **less than an hour apart** are one visit, not two flashes.
  - A single snapshot reports "one reading only" rather than implying the car
    was never flashed. Several snapshots where only one carried a counter get
    different wording: the counter is unreadable on that module, not the
    library too thin.
  - **An absent counter is null, never 0** — including an explicit
    `flash_count: null`, an empty string, or a non-numeric value. `Number(null)`
    and `Number("")` are both 0, and rendering that as "programmed zero times"
    states something about the car's history that no reading supports. Caught
    during review; both coercions are now guarded and pinned.
  - Version comparison flags modules on **different series** (an ME17 beside an
    ME18), not patch differences within one series — ME17.2.42 and ME17.2.40
    are matched modules, and flagging them would cry wolf on every car.

- **Cold Start Auto-Logger** (`src/js/cold_start.js`): the intermittent cold-start
  fault happens on the drive to work, and by the time the car is on a lift it is
  warm and it never happens again. Arm the logger before leaving, drive away,
  and the log is already there. A monitor watches coolant temperature and
  engine state and opens the capture window itself.
  - The hard part is arming discipline, not the trigger. Arming requires a
    **cold engine, not running** observation — the only state that legitimately
    precedes a cold start. Arming on a warm engine promises a capture the car
    will not produce, and arming on a **missing** coolant read would arm on
    every E46 whose DID 0x1008 read fails. The only safe default for an unknown
    temperature is *do not arm*.
  - The engine must be off at least **60 seconds** before a stop counts as a
    cold soak, so a stop-start at a junction is never logged as a cold start.
  - A cold start with **no prior cold observation is never claimed** — we were
    not watching, so we cannot say we saw one.
  - The capture closes on full temperature *or* the 5-minute window, whichever
    comes first, and **disarms** — without which the monitor would produce
    exactly one capture in the life of a car.
  - A mid-capture stop **restarts the soak clock**. Leaving the pre-start
    value in place re-arms five seconds after a stall in traffic, which is the
    exact mislabelling the feature exists to prevent. Caught during review.
  - A sample with no timestamp declines to act: the monitor holds no clock of
    its own, so a replayed log produces the same decisions as the live one.

- **Parameter Hunt** (`src/js/parameter_hunt.js`): the E-series data desert is a
  labour problem. `research/bmw_diag_dim07_local_ids.md` records an exhaustive
  search finding no published KWP2000 table, and every table that exists was
  built by somebody in a parking lot watching which bytes move. This turns that
  work into a sport, on top of the existing `explorer.js` volatility engine.
  - The design problem is integrity, not fun: a leaderboard that scores guesses
    produces a table full of wrong answers, and a community table built from
    wrong answers is worse than no table.
  - **Nothing scores unattributed.** A finding needs an engine and a module, or
    it is recorded for the contributor's own record and counted at zero — nobody
    else can check a fact that is not tied to a car.
  - **An unverified claim is worth at most half** its kind's value and never
    more than 50, so no unverified finding can outrank a confirmed one.
  - **Verification is a strict boolean `true`**, settable only from a merge
    record. A truthy form field must not be able to promote a self-report.
  - **Points are awarded once per (kind, engine, module, identifier)**, and a
    confirming resubmission still scores zero — otherwise "confirm everything
    twice" is an exploit.
  - **Challenge progress counts unique findings**, both across repeated probes
    and across hunters: two people confirming the same identifier is one fact
    about that identifier, though both are credited as contributors.
  - The leaderboard tiebreaks on confirmed evidence, and flags a hunter whose
    entire record is unconfirmed rather than presenting it as a proven lead.

- **Symptom Index** (`src/js/symptom_index.js`): owners do not arrive with fault
  codes, they arrive with "it stumbles when it's cold". Every tool in this space
  is organised around codes, so the hardest part of the job — turning a sentence
  into a shortlist — is the part nobody had built. This is that front door.
  - **It does not diagnose.** `is_diagnosis: false` is explicit and load-bearing;
    it shortlists candidates and says what to test.
  - **Ranking is by specificity, not keyword count.** "cold" is a weak signal
    (half the index involves temperature) while "cold start" is the whole
    diagnosis. A long-phrase bonus rewards that, capped so one phrase cannot
    outrank a genuine multi-term match.
  - **A score floor** keeps weak single terms out of the shortlist entirely: a
    list of everything is the same as no list.
  - A code's confidence takes the **strongest** claim made about it, never an
    average or last-write-wins, and never a downgrade from a second weaker
    sighting. `mergeSightings` is exported and tested directly because no code
    in the shipped index happens to have a community/verified split, which would
    otherwise leave the rule untested and a regression there shipping silently.
  - **A code without a published circuit says so** with `circuit: false`. DISA
    (`2A98`) is a real cold-start culprit with no `community/wiring/` entry, and
    inventing a pin number is not an option — the test enforces that a code is
    either resolvable by `wiring_detect.js` or explicitly flagged.
  - The overheating entry carries a hard safety note about never opening a hot
    cooling system, pinned by a test.

- **Signal Library** (`src/js/signal_library.js`): the Parameter Explorer is a
  wall of identifiers — the right tool if you know what you are looking for,
  the wrong front door if you do not. 40 distinct signals were scattered across
  12 community TOML files, and the only way to find oil temperature was to
  already know it was in n55.toml. This indexes them all, searchable, with the
  engines that support each one.
  - **Confidence grading is the point.** A library that flattened the caveats
    would let someone trust a number nobody has confirmed, which on a car means
    chasing a nonexistent fault. OBD-II standard PIDs are verified by design
    (every compliant ECU implements them); UDS DIDs and the 101 bare `did:`
    entries are community-sourced; anything on a `local:` identifier is
    unverified; and an explicit `[needs verification]` note in the label
    outranks all of it.
  - **A split verdict stays split.** The real profiles are full of it: `oil` is
    `obd:5C` (standard, verified) on the diesels and `local:10` — explicitly
    labelled an unverified placeholder — on the N55, N57, S55 and S58. A flat
    "verified" on that row would send an N55 owner chasing a number the
    profile itself says not to trust. Rows carry `unverified_on` and
    `partially_verified`, and `verifiedOnly` drops a signal that is unverified
    on the engine currently in view.
  - Tested against the **real** `community/profiles/*.toml` as well as fixtures,
    so a PID or prefix added to a profile that the classifier grades wrongly
    turns the suite red. This is what caught the two bugs below.

  Fixed during testing: `obd:0C` was normalised to `C` by stripping leading
  zeros, so no standard PID ever matched and the entire verified tier was
  empty; and the bare `did:` prefix — used by 101 of the shipped params — was
  unclassified and collapsed into "unverified".

- **Vehicle Passport** (`src/js/vehicle_passport.js`): everything the app knows
  about one car in one portable file. A BMW's knowledge is scattered across
  six places — profile, DID map, DTC database, wiring table, CBS history,
  adaptation history — none of them much use alone and all of them hard to
  move. A car changes hands and the owner re-learns what they knew last winter.
  - **The VIN is never included, and there is no option to include it.** An
    option is an invitation, and the one time somebody needs it is the one time
    they will share the file. A test asserts that passing `include_vin: true`
    changes nothing.
  - What ships instead is a **salted fingerprint**, so an owner can recognise
    their own car across passports while two independently-created files cannot
    be linked by hash comparison. `isSameCar` requires the salt to match as well
    as the fingerprint, with a forged-passport test pinning exactly that.
  - **Module `ident` strings are dropped, not hashed** — they frequently embed
    VIN-derived material, and keeping even a hash leaks its structure. This
    matches the intent `TECH_SPECS.md` §13.3 states for the Rust anonymizer.
  - **Every redaction is reported** in `privacy.removed_fields`, so the UI can
    tell the user what is about to leave the machine rather than implying the
    file is clean by assertion.
  - The privacy note says **"obfuscation, not anonymity"** and that a 17-character
    VIN space is brute-forceable. "Anonymized" on its own is a promise this file
    cannot keep against someone holding a list of VINs.
  - A module's ECU `address` is kept while an owner's `address` is dropped —
    caught during testing, because the field name collided and the redactor was
    removing the ECU address that `flash_audit.js` keys on.

- **Registry integrity + search** (`backend/plugins_registry.py`,
  `src/js/plugins_registry_client.js`): a download ecosystem is only as good
  as its integrity story. Every package carries a sha256; the registry skips
  any file whose digest does not match, and the client verifies before the
  package is parsed.
  - **A tampered or corrupt package is never served**, and
    `registry_errors()` reports *why* rather than letting it vanish silently —
    otherwise a contributor whose manifest was edited in place has no idea why
    their package disappeared.
  - **Verification happens before parsing**, because parsing is what compiles
    tool code for the worker. `gateInstall` verifies, and only then hands the
    manifest to the parser. A test asserts the parser is never called on an
    unverified manifest.
  - **A missing digest is a refusal, not a pass** — otherwise anyone could add
    a package by omitting the sidecar.
  - **The digest is canonical over sorted keys and no insignificant
    whitespace**, so a contributor reformatting their JSON does not invalidate
    it, while changing one character of tool code does.
  - **No result ever says `trusted`.** A digest detects corruption and casual
    tampering; it does not prove authorship, and an attacker who can edit the
    manifest can edit its digest. Author signing remains the open Tier B item,
    and the client refuses rather than implying otherwise. Where WebCrypto is
    unavailable the client refuses to install at all instead of claiming a
    weaker check succeeded.

  **Fixed during testing — a cross-language digest bug that would have broken
  every install.** JSON does not distinguish 1 from 1.0: Python's
  `json.dumps(-40.0)` writes `-40.0`, JavaScript's `JSON.stringify(-40.0)`
  writes `-40`. The community profiles are full of `min = -40.0` /
  `max = 7000.0`, so every real package would have hashed differently on the two
  sides and every install would have failed with a bogus mismatch. The
  int/float distinction is *lost* rather than preserved — once the manifest
  reaches JavaScript it is gone, so a digest depending on it could never be
  verified by the only party that needs to. `backend/tests/test_digest_parity.py`
  and the client test each hard-code the same expected digest, so either side
  drifting turns both suites red.

- **Demo Scenarios** (`src/js/demo_scenarios.js`): five scenarios with known
  ground truth — a high-load misfire, a stock engine, a drifting fuel trim, a
  reflashed DME, a cold start. The engines all need a log to work on, and
  without these a contributor cannot tell whether a change did anything and a
  reviewer cannot evaluate a feature without reimplementing it by hand.
  - **Every scenario asserts the answer it exists to find.** The misfire
    scenario must classify as `high_load_ignition`; the drift scenario must
    project a crossing date. An engine that quietly stops detecting its own
    pattern fails the test. A demo that merely produces plausible numbers
    proves nothing.
  - The data is **deliberately imperfect**: channels sampled at different
    rates, noise, and dropouts. A missing sample is absent from the array, not
    a zero, because an engine that reads a comms error as 0 °C invents a fault.
  - Seeded and deterministic, so a failure reproduces from the seed alone.
  - Mutation-checked across ten separate scenario breaks
    (`scripts/mutate-demo-scenarios.sh`) — misfires moved to idle, the cold
    soak shortened below the monitor's own minimum, the trim no longer
    drifting, the flash counter running backwards, dropouts disabled, channels
    resampled to a uniform rate.

  **Fixed a real engine bug this surfaced.** `flash_audit.js` resolved a
  module's DID map through `m.dids || m.ident || m.reads || m`, but `ident` is
  the ECU identification *string*, which won the chain — so a flat
  `flash_count` alongside it was read from a string and came back null. A
  reflashed DME was reported as having **no programming history at all**. Every
  existing unit-test fixture nested its counter inside a `dids` object, so only
  data shaped like a real snapshot caught it. The fallback is now gated on the
  value being an object, with regression tests covering both directions.

**Fixed — VIN-derived identifiers no longer survive a shared snapshot**
(`src-tauri/src/anonymize.rs`). The anonymizer stripped the VIN and hashed the
plate but copied each module's `ident` verbatim, and BMW identification
responses routinely append a car-unique serial to the software part —
`MEVD17.2.42-S0000123`, `DME_8.4.1-0123456789`. On several ECUs that serial is
derived from the VIN, so a file whose entire purpose is to be shareable was
carrying the one thing it promised to remove. The software part now survives
(that is what makes a snapshot worth sharing) and the serial does not.

**Not compiled or tested here — this environment has no Rust toolchain.** The
algorithm was verified by transcribing it and running the same ten assertions
(`scripts/verify_redact_ident.py`, all passing), and five Rust tests are
written, but **CI must run `cargo test` before this lands.** That check also
runs for the first time in this cycle, so treat the first red CI run as
possibly pre-existing.

**Fixed — 28 panel tests were silently absent from CI.** The v3 DOM panel
tests need `jsdom`, which was installed in the working tree but never declared
in `package.json`, and the CI `js` job ran `node --test` with no `npm install`
on the assumption that "tests require only repo files + node builtins". Node's
runner reports a skipped test as a pass and exits 0, so every green CI run
since the panels landed skipped all 28 of them — the DOM layer, including the
`textContent`-not-`innerHTML` privacy guard, had no coverage at all and nothing
reported it.

`jsdom` is now a declared devDependency, CI installs it, and
`v3_ui.test.cjs` throws instead of skipping, so a missing dependency becomes a
red build rather than a quiet hole. Verified in a clean extraction with no
`node_modules`: it fails with a named error rather than skipping.

**Found while proving the delivery bundle**, not by a test — a fresh clone of
the bundle ran 733 passing where the working tree ran 761. The 28-test gap was
the whole story.

All five engines are pure (`require()`-able, no DOM, no Tauri, no transport) and
carry 211 new tests across ten modules, plus 26 backend tests. Each was
mutation-checked across sixty separate behaviour breaks.

## [2.2.0] — 2026-09-20

### Added — Tier A (Snapshot v2 completion)

- **Walkthrough JSON export** (`feat/snapshot-v2-json-export`): the
  "Share walkthrough" button previously exported only a self-contained
  HTML file. A new **Export JSON** button next to it emits the same
  snapshot as machine-readable JSON via the existing
  `buildSnapshotJson` (plan, walk answers, freeze-frame context, log
  snippet, meta). The output is directly consumable by the Snapshot
  Compare tool, so a user can hand an exported walkthrough straight to
  the compare panel or a script. Wired in `main.js` (`btn-walk-json`),
  enabled/disabled in lockstep with the HTML share button, and
  localized (EN/DE/FR `export_json` key). Verified: new round-trip test
  proves `buildSnapshotJson` output feeds `compareSnapshots`; JS suite
  green.
- **Walkthrough export dark-mode theme** (`feat/snapshot-v2-json-export`):
  the self-contained HTML export now ships a `prefers-color-scheme`
  dark theme via a CSS-custom-property override block, so exported
  walkthroughs read well in dark-mode browsers and match the app's
  `body[data-theme="dark"]` palette. Because every surface rule already
  uses `var(--fg)` / `var(--card)` / etc., the override re-skins the
  entire bundle without per-rule edits, and the file stays fully
  self-contained (no external deps). Verified: new test asserts the
  dark-mode media query + tokens and re-checks the zero-external-deps
  claim; JS suite green.
- **Walkthrough export typography refresh** (`feat/snapshot-v2-json-export`):
  the plan tree's hardcoded inline styles (`border-left: 2px solid #ddd`)
  were moved into `.plan-tree` / `.plan-step` CSS classes, so the tree
  now re-skins in dark mode and the layout is centralized in the
  stylesheet. The header also renders the DTC as a monospace code chip
  (`.dtc`) with the plan title on its own `.plan-title` span, so the
  verification badge reads as a status tag. Badge markup is unchanged.
  Verified: new test asserts no inline tree styles remain and the DTC
  chip / title classes are present; JS suite green.
- **Public-site version surface → v2.2.0** (`feat/snapshot-v2-json-export`):
  the beemuu.com hero banner, download CTA, and press page still framed
  v2.0.0 as the latest release (they'd rotted through the v2.1.0 patch).
  Updated `frontend/index.html` and `frontend/press.html` to v2.2.0
  (banner tag, hero copy, download links, press highlights), keeping
  v2.0.0 only as a historical "milestone" mention. Added
  `frontend/version_surface.test.js` — a regression test pinning the
  banner/CTA/press to the current release so a future release that
  forgets to bump the site fails CI instead of shipping a stale
  "Download vX" link. Teeth-checked: fails with a wrong release version.
- **ROADMAP corrections** (`feat/snapshot-v2-json-export`): the
  "Ready to Claim" and v0.13.0 tables still listed the KWP2000
  slow-module timeout fix as open, but it shipped in v0.13.0
  (`default_slow_modules()` for CIC/CAS + per-target 3 s deadline) and
  the code path is unchanged. Corrected both entries and updated the
  freeze-frame row to point at `community/freeze/*.toml` with a note
  that the new contract test forbids inventing offsets.
- **Freeze-frame schema contract test** (`feat/snapshot-v2-json-export`):
  new `backend/tests/test_freeze_schemas.py` pins each
  `community/freeze/*.toml` schema to the documented simulator source
  bytes (from `sim.rs::SimTransport::new()`). It parses every schema
  with `tomllib`, decodes the cited bytes through each field's
  offset/width/scale/bias (mirroring `data/freeze.rs`), and asserts the
  documented physical values (DME rpm=750/coolant=82°C, DSC 0/41°C, FRM
  0/35°C). This catches a schema edit that breaks the documented decode
  or a `sim.rs` drift. Verified: 3 tests / 12 subtests pass, and the
  decode test fails when a schema's bias is corrupted (teeth-checked).

## [2.1.0] — 2026-09-20

### Fixed — Tier A (community data)

- **`community/dtc_texts.toml` duplicate keys** (`fix/dtc-texts-duplicate-keys`):
  the `[dtc]` table defined `2A9C` and `2E87` twice (once in the v0.16.0
  block, once in the v0.19 E-series additions), which made the file invalid
  TOML and broke the `shipped_dtc_texts_parse_and_nonempty` gate. Kept the
  more descriptive v0.16.0 wording; dropped the v0.19 duplicates. Verified:
  `tomllib` parses the file (288 DTC entries), JS suite 424 pass, Python 219
  pass.

### Fixed — Tier A (public site)

- **Missing `guide.css` / `landing.css`** (`fix/dtc-texts-duplicate-keys`):
  15 guide pages + `404.html` referenced `/guide.css` and `/landing.css`,
  which never existed in the repo, so the live site served them unstyled.
  Added a self-contained light editorial `guide.css` (covers all 28 classes
  the guide pages use) and `landing.css` (`@import`s guide.css, adds the 404
  footer-link layout).
- **Pages build test now walks shipped pages** (`fix/dtc-texts-duplicate-keys`):
  `test-github-pages-build.cjs` previously only checked artifact structure.
  It now walks every shipped page and fails on a missing asset
  (css/js/image/font/json/xml), while printing (not failing on) the ~44
  planned content pages. Verified the walker fails when an asset is removed
  and passes with it present.

## [2.0.0] — 2026-09-18

### Added — Tier A (analysis, data, a11y)

- **Plugin ecosystem (Phase 1 of VISION.md)**: package API 2 (multi-file
  tools via a `files` map + `entry`, backward compatible with v1 and compiled
  to the same sandboxed worker code), a read-only community plugin registry
  (`backend/plugins_registry.py` + `/api/plugins` endpoints serving reviewed
  packages from `src/plugins/registry/`), and a desktop "Discover from the
  community registry" section that stages a package for review before install.
  Added `VISION.md` (three-pillar strategy: ecosystem, differentiating
  features, tuning). Tests: `plugins.test.js` (9), `test_plugins_registry.py`
  (16), and the Playwright plugin browser suite extended to cover the v2
  bundle and the registry flow.
- **Predictive CBS Timeline (Phase 2 of VISION.md)**: a new "Service timeline
  (Predictive CBS)" panel in Vehicle Info predicts when each Condition Based
  Service item will actually be due. `cbs_predict.js` is a pure prediction
  engine (BMW wear models, measured-wear extrapolation from saved snapshots,
  driving-profile scaling); `cbs_ui.js` renders inputs and a sorted timeline
  and persists snapshots in localStorage so the estimate learns the owner's
  real wear rate. i18n in en/de/fr. Tests: `cbs_predict.test.cjs` (11) +
  Playwright browser check (`scripts/test-cbs-browser.cjs`).
- **Wiring Detective (Phase 2 of VISION.md)**: for fault codes tied to a
  sensor/actuator, an expandable card under the fault row shows the affected
  circuit as a readable chain (fuse → ECU pin → component → ground) plus
  common failure points. `wiring_detect.js` is a pure, dependency-free lookup
  (mirrors `dtc_confidence.js`); community data lives in
  `community/wiring/*.toml`. Tests: `wiring_detect.test.cjs` (9) + Playwright
  browser check (`scripts/test-wiring-browser.cjs`).
- **Live Gauges panel: fuel level + lambda** (`feat/live-gauges-fuel-lambda`):
  wired two additional CAN broadcast values (0x2A0 fuel level, 0x3C0
  lambda) into the desktop Live Gauges panel. Both values were already
  in the DECODERS map and KNOWN_GAUGE_KEYS; this makes them render as
  visible gauges. Panel now shows eight gauges (was six). 2 new decoder
  tests + updated gauge-definition test.
- **Health report: recurring DTC section**: `buildHealthReport` now
  accepts an optional `recurring` parameter. When `queryDtcHistory` is
  available and past occurrences exist, the report includes a "Recurring
  faults" section with occurrence counts and relative time labels.
  `doPrintHealthReport` is now async and queries history before
  rendering.
- **Log diff modal: marker summary header**: the Compare Logs modal now
  shows bookmark counts for both sources alongside the channel count
  (e.g. "Compared 8 channel(s) between 'Session A' and 'Session B' ·
  3/5 bookmark(s)"). Session extraction now includes markers.
- **Evidence pack skeleton** (`docs/evidence/`): README explaining the
  CAN trace validation format, JSON schema for trace files, and an
  example N55 trace with byte-level decoder verification. Scaffolding
  for the v0.22 real-car evidence program.
- **Community data**: +5 DTCs (2A86 VANOS cold start, 2A88 VANOS
  exhaust cold start, 2A9C camshaft sensor, 2E87/2E88 coolant pump)
  and +2 VIN profiles (WBAKE3 E90 328i, WBAKE5 E92 335i).

### Changed — Tier A (a11y)

- **Histogram + Log Diff modals**: added `role="dialog"`,
  `aria-modal="true"`, `aria-labelledby` on both modals. Added
  `aria-label` on histogram canvas, `aria-hidden="true"` on decorative
  badges, `role="status"` + `aria-live="polite"` on dynamic summary
  regions, `aria-label` on export buttons, `scope="col"` on table
  headers.
- **Fault panel**: "No faults stored" message now includes a beginner
  hint: "This module's fault memory is clear — a useful baseline. Try
  scanning other modules (DME, EGS, DSC)."

### Fixed — Tier A (CI, tests, community data)

- **beemuu.com — 16 guide pages shipped with no stylesheet**: every guide page
  (`faq`, `glossary`, `protocols`, `hardware`, `community`, `press`, `oem`,
  `verify`, `schematics`, `tools/*`, `roadmap/*`, the engine and comparison
  pages) linked `/guide.css`, a file that has never existed anywhere in the
  repository, and `404.html` did the same with `/landing.css`. The pages carry
  no inline styles, so on the live site they rendered as unstyled HTML. Both
  stylesheets now exist: `guide.css` implements the light editorial theme those
  classes call for (hero, breadcrumbs, sticky-TOC two-column layout, code
  tables, fact grids, FAQ accordion, callouts, steps, related-link cards,
  responsive and print rules) following the palette 404.html already used, and
  `landing.css` imports it so the shared chrome cannot drift. Verified in a real
  browser: 21 pages swept, zero failed stylesheet requests, zero console
  errors, computed styles confirm the sheets apply.
- **beemuu.com — dead navigation and ~43 broken links**: the site links 43 local
  targets that are not in the repository and are not generated by
  `scripts/build-github-pages.cjs`, so every one 404s — including three of the
  four items in the shared header nav (K+DCAN, ENET, Fault codes) on all 21
  pages, and the footer's Status link. 215 links across 17 pages now point at
  pages that exist, chosen per target (K+DCAN → `hardware.html`, ENET →
  `protocols.html`, Fault codes → `tools/known-codes.html`, Status →
  `index.html#status`, roadmap → `roadmap/index.html`, changelog/contributing →
  the repo documents, the procedures → `compare/cbs-vs-battery.html`). Where a
  page's own topic is its nav item, the link is kept and marked
  `aria-current="page"`. `frontend/tools/index.html` added: `/tools/` is linked
  from two breadcrumbs, 404'd, and its two children both exist. Links to the
  planned per-record pages (`/dtc/<code>.html`, `/engines/<engine>.html`,
  `/dtc/`) are left alone — retargeting them would produce self-links on the
  pages that list them.
- **beemuu.com — visitors shown a raw HTTP error**: `schematics.js` printed
  "Could not load schematic list: list HTTP 404" when the catalog API is
  unreachable from the static mirror. It now explains where schematics come
  from and keeps the detail in the console. `tools/known-codes.html` also used
  an HTML-escaped placeholder as a live href (`href="/api/dtc/&lt;code&gt;"`);
  the template URL is code text now.
- **Pages build now fails on a missing asset**: nothing checked that a page's
  local references resolve, which is why the unstyled-pages bug shipped.
  `scripts/test-github-pages-build.cjs` resolves every root-absolute `href`/`src`
  in the built artifact and fails on a missing asset (css, js, images, fonts,
  json, xml). Content-page links are reported with counts but do not fail the
  build, so the planned per-record pages stay visible as a backlog. Verified by
  mutation: hiding `guide.css` fails the test, naming the referencing pages.
- **CI green — TOML parse errors** (`fix/ci-green-tomls-and-test-leaks`):
  `community/dtc_texts.toml` had 3 duplicate keys breaking the
  `shipped_dtc_texts_parse` gate. 2A98/2AAA exact duplicates removed
  from the MISC block (kept in VANOS). 30E9 conflict resolved to the
  NOx reading (systematic 30D6-30EA block). `test_plugin.toml` was
  entirely invalid TOML — rewritten to valid format matching n55.toml
  conventions.
- **CI green — test hang**: `live_kdcan_source.test.js` leaked two
  `setInterval` timers (tests called `start()` without `stop()`), so
  `node --test` never exited. This affected both CI workflows and the
  AGENTS.md-prescribed test glob. Added missing `stop()` calls.
- **CI green — simulator parity drift**: `frontend/live_gauges.js` was
  missing the 4 v0.17.0 frame IDs (0x3B4/0x0D0/0x1B4/0x0C0) that
  desktop emits. Added byte-identical frames to restore parity test.
- **Flaky `loads_dme_schema` test**: tests shared global
  `freeze::registry()` and collided on address 0x12 when run in
  parallel. Changed non-DME tests to use unique addresses (0x13, 0x14,
  0x15). Verified stable across 5 consecutive parallel runs.
- **CI green — `dtc_texts.toml` duplicate keys (round 2)**: the v0.17.0
  DTC expansion added `2A9C` and `2E87` to the VANOS block without
  removing the older, shorter MISC-block entries, so the shipped file
  was still invalid TOML and `shipped_dtc_texts_parse_and_nonempty`
  could not parse it (`Cannot overwrite a value`). Removed the two
  stale texts and kept the newer, richer ones. Verified with a TOML
  1.0 parser.
- **CI green — v0.19 CAN decoders were never registered**: the v0.19
  slice added 15 broadcast frames to `live_can_source.js` and 17 keys
  to `KNOWN_GAUGE_KEYS`, but `can_decoders.js` kept no `DECODERS`
  entries for them, so `decodeFor()` returned `null` for every one of
  them and the v0.19 decoder test failed. Registered 14 decoders
  (intake temp 0x2C4, engine load 0x1A0, cruise 0x3B8, fuel rail
  0x0F4, MAP 0x1D1, oil pressure 0x2D0, ext temp 0x3E0, IAT+MAP
  0x2C0, torque 0x0D1, A/C on 0x3D0, coolant 2 0x2C2, ABS 0x0B4, A/C
  request 0x3A0, oil temp 2 0x2D1) with named scale constants and
  CAN-ID exports, following the existing per-ID pattern. A simulator
  tick now populates 17 gauge keys (was 7). `0x1D2` (`amb`) plus the
  `fan` / `blower` keys stay intentionally unmapped — no byte layout
  we can defend without a real-car capture.
- **CI green — simulator parity drift (round 2)**: `frontend/live_gauges.js`
  was 15 frames behind the desktop simulator, so the three public-site
  parity tests failed. Added the v0.19 frames byte-identically.
- **Stale duplicate health-report test**: `print_reports.test.js` had
  two tests for the same feature with contradictory expectations
  (`Recurring DTCs` / `2A82 seen 3x` vs. the shipped `Recurring
  faults` / `seen 3×`). Removed the stale one, which also called
  `buildHealthReport` with a fifth argument the signature does not
  take — the only production caller passes `recurring` fourth.
- **Stray `tauri` npm dependency**: `package.json` had picked up a
  `dependencies.tauri: ^0.15.0` entry (an unrelated, deprecated npm
  package) with no source importing it. Reverted `package.json` and
  the `package-lock.json` churn that came with it.

### Fixed — Tier B (ENET/HSFZ transport)

- **Gateway rejections no longer masquerade as silence** (issue #248): the
  HSFZ request loop only recognised `CTRL_DIAG` and `CTRL_ACK`, so every
  ZGW rejection control word (`0x0040`–`0x0045`, `0x00FF`) fell into the
  same `continue` as keep-alive traffic and was discarded. A refused
  request then sat until the 3 s read timeout and surfaced as a generic
  `Timeout` with no reason — the reporter's "0 control units found" on an
  F36/N55 whose gateway answered ping and TCP 6801 fine.
  Rejections are now returned as `TransportError::Rejected` naming the
  control word, the target ECU address, and which knob to turn (tester
  address vs destination address vs frame size). When a read times out
  after the gateway sent only control words the loop skips, the error
  names those too, so "the car is quiet" and "the car answered and we
  ignored the answer" stop looking identical. No wire format, timeout,
  or success path changed.

### Fixed — Tier B (K+DCAN transport)

- **BMW-FAST FMT on K+DCAN** (Tier B): `build_frame` was sending a raw
  length byte (`0x05` for `1A 80`) instead of BMW-FAST
  `FMT = 0x80 | payload_len` (`0x82`). Real E90 D-CAN modules ignored
  those frames; the FTDI still echoed TX, so Traffic showed
  `Malformed frame: short` after the full 1 s / 3 s deadline. The
  same adapter worked in an Android K+DCAN app. Read-path length
  decode now accepts BMW-FAST, extended, and the legacy Beemuu
  prefix. Unit tests pin the on-wire shape. Verified 2026-08-28 on a
  2006 E90 330i (DME answered in ~15 ms; vehicle test found 9
  control units).

### Fixed — Tier B (ENET/HSFZ transport)

- **HSFZ gateway refusals are surfaced, not swallowed** (Tier B, issue
  #248): `EnetTransport::request` silently discarded every non-`0x0001`
  frame, so when the ZGW answered a probe with an HSFZ *error* control
  word (0x0040 incorrect tester address, 0x0043 incorrect destination
  address, 0x0044 message too large, …) the app waited out the 3 s read
  deadline and reported a bare `Timeout` — the F36/N55 report's "0 Control
  Units Found" with no explanation. The transport now maps error control
  words to a new `TransportError::GatewayRejected` carrying the gateway's
  stated reason (including the expected/received tester address for 0x40
  and source/target for 0x43), and a timeout after unrelated frames names
  what the gateway did send. `scan_modules` now returns that reason when
  every probe fails instead of a silent all-absent tree. Control-word
  table sourced from Wireshark `packet-hsfz.c` and Scapy `hsfz.py`; 4 new
  loopback-TCP tests (13 enet tests total) pin the on-wire behaviour.
  Discovery error text now notes that F-series cars do not answer DoIP
  discovery (UDP 13400) — they speak HSFZ on TCP 6801 only.
### Planned — Tier A (read-only research, not a v0.15.1 slice)

- **E90 FRM coding dump** (Tier A): a read-only card on the Service
  Functions tab that identifies FRM (`0x72`, KWP `1A 80`) and
  exports a local-ID + DID probe to `~/beeemuu-exports/`. Mirror-fold
  state is always **Unknown** — no bit map and no ECU write
  (`write_did` / `0x3B` / `set_coding_parameter` are not added).
  Reuses existing `scan_modules`, `probe_range`, `read_vehicle_info`,
  and `export_text`. Harness:
  [`docs/validation/coding-mirror-fold.md`](docs/validation/coding-mirror-fold.md).
  To change automatic mirror folding on the car, use NCS Expert.
  Community overlay texts for FRM `9CC1` / `9CCD` / `9CCE` /
  `9CD0` (observed on that E90; `9CCC` and `E58B` stay unknown).
### Added — Tier A (analysis & clarity, v0.19 work)

- Snapshot comparison improvements: `renderCompareHtml` + visual diff table in UI; better support for current JSON snapshots; initial log tags/bookmarks restore on snapshot load.
- +7 CAN broadcast decoders (intake, load, cruise, fuel rail, MAP, oil pressure, ext temp) with tests + simulator + gauges exposure.
- Enhanced health report with richer freeze-frame snippets (up to 5 + count) and optional snapshot source note.
- Beginner first-scan guide + fault summary rendering polish (tone classes).
- +5 E-series DTCs + 3 more VIN prefixes in community data.
- A11y sweep: more ARIA labels, roles (switch, region, atomic), on theme, guides, forms.
- Log interoperability: native Beemuu CSV import now parses/restores sessionTag + bookmarks; snapshot load fully restores log data + UI.
- More CAN decoders + data expansions (DTCs, VINs).
- Report freeze-frame now includes units and more context.
- Guides polish: first-scan + beginner summary now styled with icons and better layout.
- Snapshot compare: nicer table output + CSS.
- Additional CAN + a11y + mobile tweaks.
- Snapshot library multi-select for compare (Left/Right on cards).
- More decoders, DTCs, roundtrip test for log CSV.
- Full native Beemuu CSV import restore (tags, bookmarks, series) for log replay.
- Health report header/summary now shows snapshot source.
- Additional ARIA and mobile polish for snapshots, reports, cards.
- Dedicated native Beemuu CSV parser (`log_import_beemuu.js`) with full restore + 3 tests.
- Recurring DTC section stub in health reports (accepts data from history).
- 2 more CAN decoders (fuelLevel, lambda) + KNOWN_GAUGE_KEYS + tests.
- Expanded community data: +5 DTCs in dtc_texts.toml, +5 VIN prefixes in vehicle_db.toml.
- A11y: role=list on snapshot library, aria-labels on compare buttons, tables in reports/compare.
- Mobile: tighter CSS for reports, log scrubber, snapshot cards.
- Log replay now refreshes scrubber, marker list, buttons, chart markers on native CSV import + snapshot log restore.
- Recurring callouts wired into print health report (live lastDtcs + fallback).
- Snapshot compare log section upgraded to diff table.
- +6 more DTCs + 2 profiles in community data.
- A11y on log scrub/play/step controls and marker list.
- Mobile hardening for log replay + compare.
- Test for recurring section in reports.

## [0.14.0] — 2026-07-25

### Added — Tier A surface (live features on the desktop + beemuu.com)

- **Live Gauges panel in the desktop app** (PR #162, Tier A): a new
  6-gauge panel under the Live Data tab. RPM, coolant, oil temp,
  vehicle speed, battery voltage, throttle. Off by default; the
  user clicks "Start CAN listener" to enable. Reuses the existing
  `src/js/gauges.js::Gauge` widget. No new crate, no transport
  changes — the panel is fed by the JS-side simulator mirror until
  the Tier B transport lands.
- **Pure JS CAN broadcast decoders** (PR #157, Tier A):
  `src/js/can_decoders.js` — 8 byte-level decoders for the 6 known
  E-series broadcast IDs (0x0AA, 0x1D0, 0x545, 0x0CE, 0x130, 0x316).
  Dual export (CommonJS + `window.beeemuuCanDecoders`). 32 unit tests.
  Scale constants are pinned and exported for v0.14.1 real-car
  verification per `docs/validation/can-broadcast.md`.
- **JS-side simulator broadcast personality** (PR #158, Tier A):
  `src-tauri/src/transport/sim.rs::broadcast_frames_at` extended with
  a 10-thread `std::thread::spawn` worker that produces the 6 known
  frames at the documented rates (10/20/100/100/1000/1000 ms).
  The desktop panel + the JS-side mirror both consume this.
- **JS-side simulator mirror + frontend wiring** (PR #164, Tier A):
  `src/js/live_can_source.js` is a byte-for-byte mirror of the Rust
  generator; `live_gauges.js` controller extended with a
  `peakFor(key)` per-gauge peak tracker and a `framesPerSecond()`
  mirror of the source. The panel header now shows `<X> fps`.
- **Real-car verification harness doc** (PR #164, Tier A):
  `docs/validation/can-broadcast.md` — the 5-step report-back loop
  for E9x/E6x owners. Includes a copy-pasteable Node driver script
  that replays a captured CSV through the decoder.
- **Live Gauges panel on `beemuu.com`** (PR #167, Tier A): the same
  6 gauges are now on the public site. `frontend/live_gauges.js` is
  a self-contained public-site mirror (no Tauri / no desktop deps);
  `frontend/live_gauges.css` provides the dark-cockpit panel
  styling; `frontend/index.html` hosts the DOM. Visitors see the
  gauges ticking in real time, driven by the JS-side simulator in
  their browser. Byte-for-byte parity with the desktop module pinned
  by `frontend/live_gauges.test.js` (5 tests). CI updated to include
  `frontend/**/*.test.js` in the JS test glob.

### Planned — Tier B surface (gated behind real-car testing)

- **Live CAN transport + Tauri commands** (PRs #168+): Tier B because
  every slice touches `src-tauri/src/transport/**` and
  `src-tauri/src/commands.rs`. Adds `transport/can_listener.rs`
  with `ListenerMode::{Simulator, OBDLinkSx { port_name }}` plus
  three async commands (`start_can_listen` / `stop_can_listen` /
  `get_latest_can_frames`). When this lands, the desktop panel's
  hardware source flips from "no frames" to "real frames" with no
  frontend change. Requires an OBDLink SX on a real E46 to merge.

### Note on the partial release

This CHANGELOG entry covers the **Tier A surface** of the v0.14.0
cycle (frontend + public site + simulator + harness doc). The Tier B
surface (real-car transport + commands) is **still open** and gated
behind OBDLink SX testing. The README release badge stays at v0.14.0
(this entry); the v0.14.0 git tag will be cut when Tier B lands.
Until then, `beemuu.com` already shows the Tier A surface in
production, and the desktop app picks up the new code on the next
release build.

## [0.14.1] — 2026-07-27

### Fixed — Tier B surface (issue #161 — Tauri 2 webview flakiness)

- **Tauri 2 `window.confirm()` auto-dismiss fix** (PR #169, Tier B):
  the click handler at `src/js/main.js:1125` (`btn-clear-faults`) and
  `src/js/main.js:1353` (security-access confirm) used
  `window.confirm(...)`, which the Tauri 2 webview auto-dismisses
  (resolves `false` without showing the dialog) on some builds,
  short-circuiting the click. Both gates now route through
  `tauri-plugin-dialog`'s `ask()` via the new `src/js/dialog.js`
  helper. New crate: `tauri-plugin-dialog = "2"` in
  `src-tauri/Cargo.toml`. Touches `transport/sim.rs` file path
  (simulator regenerate-on-identify) and `commands.rs` plugin
  registration — Tier B by virtue of those protected paths.

- **Simulator regenerate-on-identify** (PR #169, Tier B): the sim's
  DTC list is seeded from `default_dtcs` + `default_freeze`
  captured at construction; on the next KWP `[0x1A, 0x80]`
  identify (called per ECU by `scan_modules` on "Run vehicle
  test"), the identify handler restores the seed when the current
  DTC list is empty. Models a real car re-detecting faults on a
  fresh ignition cycle. Tier B because `transport/sim.rs` is on
  the protected path.

- **Per-ECU freeze-schema split** (PR #170, Tier A): new
  `community/freeze/<hex>.toml` files plus
  `community::load_freeze_per_ecu()` helper. Shrinks
  `commands.rs::load_freeze_schemas` body — bulk auto-loads the
  registry on startup so the freeze-frame panel renders decoded
  values without the user clicking "Reload" in the schema-builder.
  Tier A: data + frontend + bulk-loader wiring, no protected-path
  changes.

## [0.14.2] — 2026-07-29

### Added — Tier A surface (Live Data on the Bench)

v0.14.2 ships "live data today, on the bench, with the cable you
have." Four Tier A slices, 1 Tier B slice. No `transport/**` changes
(K+DCAN KWP diagnostic sessions keep using `kdcan.rs` unchanged;
v0.14.0's Tier B raw-CAN listener remains gated behind OBDLink SX
acquisition). `read_live_data` and `watch_*` already work over
K+DCAN today; this cycle fills the per-param data, the panel UX,
and the chassis-specific verification doc.

- **Cycle plan + ROADMAP v0.14.2 header** (PR #171, Tier A):
  `docs/v0.14.2_plan.md` + the ROADMAP cycle entry. Docs-only.
  Retroactively closes v0.14.1 in the ROADMAP (PRs #169 / #170).

- **`community/profiles/n62.toml` enrichment — `0x5C` oil temp**
  (PR #175, Tier A): replaces the unverified `local:10`
  placeholder with the standard OBD-II PID `0x5C` (engine oil
  temperature, `byte - 40 °C`). Removes the `[UNVERIFIED
  placeholder]` tag and the "oil temp unverified" mark from the
  profile label. Adds an N62 instrumentation-context header block
  (valley-pan slow-coolant monitoring, oil-temp cruise band,
  Valvetronic load/throttle inverse, idle-voltage target). Bench
  verification on the E70 X5 4.8i is the gating step for the
  deferred `0x5E` / `0x5F` / `0x62` PIDs each of which needed its
  own decoder first — those ship in v0.14.3.

- **Live Data panel UX polish** (PR #177, Tier A): polling-rate
  selector (`<select id="live-poll-rate">` 100/250/500/1000 ms),
  per-gauge peak tracking (`peakFor(key)` in `live_gauges.js`),
  range bar, snapshot-CSV button (`buildSnapshotCsv` +
  `snapshotCsvFilename` in `live_data_panel.js`), and the NRC-aware
  error surface (`parseNrcError` + `isUnsupportedNrc` helpers in
  `live_data_panel.js`, friendlier `log()` line for the four
  canonical "unsupported" NRCs — 0x11, 0x12, 0x31, 0x14). 221/221
  JS tests green. **Note:** the per-PID dim + "remove from profile"
  UI was deferred to v0.14.3 (PR #187 + PR #190) because the
  protocol layer didn't surface the DID in the error string at
  this point — slice 3a (PR #187) added `protocol::nrc_from_error`
  for that.

- **`docs/validation/n62-real-car.md` harness doc** (PR #178,
  Tier A): chassis-specific step-by-step bench-verification harness
  for the N62 / E70 X5 4.8L profile. Mirrors the shape of the
  existing `docs/validation/can-broadcast.md` (PR #164),
  `dtc-history.md` (PR #148), and `injector-validation.md` (PR #80).
  Five sections (wire-up, cold readings, running readings, report
  template, what we will do with the report) with copy-pasteable
  report-back shape. Cross-links v0.14.0
  `docs/validation/can-broadcast.md` for users who eventually get
  an OBDLink SX on the same chassis.

### Fixed — Tier B surface (CI workflow)

- **Claude review workflow repair** (PR #176, Tier B): removed
  `Bash(gh pr review:*)` from the `--allowedTools` list in
  `.github/workflows/claude-review.yml`. The `claude-code-action@v1`
  workflow was failing at startup with `is_error:true` on every
  run because the unsupported tool was outside the known working
  review configuration. Tier B because `src-tauri/Cargo.toml` is
  on the protected list — though the change is workflow-only.

## [0.14.6] — 2026-08-02

> **Cycle status:** single slice merged — #226 (the
> "Forward Roadmap Audit" PR; this Tier C release cut
> is the post-merge tag step). The v0.14.6 cycle is the
> doc-rotation close-of-cycle that the v0.14.5 release
> cut (PR #225) should have caught but didn't, mirroring
> the v0.14.4 "Story Coverage" docs-rotation pattern
> (PRs #198 + #200). Per `CLAUDE.md` golden rule #5
> ("don't let the badge lie"), the README release badge
> moves from `v0.14.5` to `v0.14.6` because the
> v0.14.6 cycle did ship real work (the forward-roadmap
> doc audit + ROADMAP v0.14.5 closeout + the public
> landing-page cycle detail updates). The v0.14.6
> release cut itself (version bumps + git tag +
> installer publish + landing-page deploy) is a
> separate Tier C step that follows the merge of the
> release cut PR.

### Added — Tier A surface (docs-only cycle)

v0.14.6 is the **"Forward Roadmap Audit"** cycle. It
generalises the v0.14.4 / v0.14.5 close-of-cycle pattern
into a dedicated docs-rotation cycle. Cycle plan in
[`docs/v0.14.6_plan.md`](docs/v0.14.6_plan.md). See
[`ROADMAP.md`](ROADMAP.md)'s v0.14.6 cycle block for the
per-PR detail. The cycle name matches the public
`frontend/roadmap/v0.14.6.html` page published in
PR #226; the in-repo plan doc is the source of truth.

- **`ROADMAP.md` v0.14.5 cycle block closeout** (PR #226,
  Tier A, docs only): "In Progress — slice 0" →
  "Shipped 2026-08-02" with `✅ Done` rows for the three
  Tier A PRs (#222, #223, #224) + the Tier C release cut
  #225. Adds a "Test count delta" table, a "Verification
  (close-of-cycle)" section, and a "Next cycle" pointer
  to v0.14.6. The "What this cycle does NOT ship"
  claims are retroactively confirmed (✅ on every line).
- **`docs/forward_roadmap_14.4_to_16.9.md` full audit**
  (PR #226, Tier A, docs only): audited against
  `origin/main` @ `6993475` (the post-#226 v0.14.6
  audit tip). Updated the "Status (revised)" blockquote
  to add the 4 cycles (v0.14.2 / v0.14.3 / v0.14.4 /
  v0.14.5) that have closed since the 2026-07-29
  revision. Closed out the v0.14.4 entry (renamed
  "N62 Bench Verification" → "Story Coverage") and the
  v0.14.5 entry (renamed "Bench Round 2" → "Open &
  Committed"). Added the v0.14.6 entry at the top of
  the cycle list. Updated the v0.15.0 entry's status
  blockquote. Preserved the v0.15.1 / v0.15.2 / v0.15.3
  / v0.15.4 / v0.16.0 – v0.16.9 cycle list as
  forward-looking candidates. Added a 4th badge
  state (`✅ Shipped`) to the legend. Added the v0.14.5
  N5x harness doc to the cross-cutting list. Updated
  the "Open questions" section with a v0.14.6 question
  about the `release.yml` landing-page step. Added a
  "2026-08-02 (v0.14.6 audit)" entry to the Revision
  history.
- **`docs/v0.14.6_plan.md`** (PR #226, Tier A, docs
  only, new ~270 LOC): the v0.14.6 cycle plan doc per
  the established `docs/v0.14.x_plan.md` convention.
  Includes premise, slice list, tier split, execution
  order, "what this cycle does NOT ship" claim, open
  questions for the maintainer, cross-references.
- **`frontend/roadmap/v0.14.5.html` closeout** (PR
  #226, Tier A, landing-page content): Title
  `(planned)` → `(shipped)`, eyebrow → "Cycle detail
  (shipped)", lede rewritten, `<div class="guide-meta">`
  updated, candidate-slice list replaced with a "What
  shipped" `<h2>` section listing the 4 PRs that merged,
  an "Install v0.14.5" `<h2>` section with direct
  download links to the Windows installers + the
  SHA-256 verify link + the safety warning, and FAQ
  answers updated.
- **`frontend/roadmap/index.html` + `v0.14.6.html`**
  (PR #226, Tier A, landing-page content): v0.14.5
  moved from "Planned cycles" to "Shipped cycles";
  v0.14.6 added to "Planned cycles"; the new
  `v0.14.6.html` page is the public cycle detail.

### What this cycle does NOT ship

- ❌ No `transport/**` code changes. K+DCAN / ENET /
  DoIP paths are preserved. The forward-roadmap doc's
  Tier B candidate for the next-feature cycle
  (ENET/DoIP UDP broadcast discovery, the highest-
  leverage Tier B item) is preserved as a 🟡 item
  deferred to v0.15.0+ per the forward-roadmap's
  `v0.16.0` cycle spine (BLE / WiFi / ENET land rush).
- ❌ No `protocol/**` code changes.
- ❌ No `commands.rs` changes.
- ❌ No new crates in `src-tauri/Cargo.toml`.
- ❌ No frontend changes (no `src/js/**`, no
  `src/css/**`, no `src/index.html`). The
  `frontend/roadmap/v0.14.5.html` + `v0.14.6.html`
  updates are landing-page content changes (not
  app-shell JS / CSS changes).
- ❌ No community data changes (`community/profiles/*.toml`,
  `community/stories/*.toml`, `community/testplans/*.toml`,
  `community/freeze/*.toml`).
- ❌ No new BMW hex descriptions.
- ❌ No `BEEMUU_VPS_SSH_KEY` / `BEEMUU_VPS_HOST`
  secret configuration. The v0.14.5 release run
  (#30738207436) failed at the "Update beemuu.com
  landing page" step because these secrets aren't
  configured in the repo. The v0.14.6 release run
  will have the same failure mode until the
  maintainer configures the secrets. The v0.14.6
  cycle doesn't claim to fix this — it's a
  separate ops task that the maintainer owns. Per
  the v0.14.6 plan doc's "Open questions" section:
  the docs change to make the landing-page step
  best-effort + document the secret-requirements
  is a follow-on PR in the v0.14.6 cycle, not
  this audit PR.

### Verification (close-of-cycle)

- [x] `node --test src/js/test/*.test.cjs` — **58/58
      pass** (212ms, fresh re-run on the v0.14.6
      audit commit)
- [x] `node --test src/js/*.test.js` — **192/192
      pass** (1.5s, fresh re-run)
- [x] `cargo test --test async_commands --offline` —
      **1/1 pass** (the CLAUDE.md invariant guard)
- [x] `python -m pytest backend/tests/ -q` —
      **218/219 pass** (the 1 failure is
      `test_bootstrap_cli.py::test_script_exists_and_is_executable`
      which asserts the executable bit on
      `ops/bootstrap-admin.sh`; on Windows the
      executable bit is meaningless, so this test
      always fails on Windows by design. Pre-existing
      on `origin/main`, not caused by v0.14.6.)
- [x] All 5 version surfaces on `origin/main` =
      `0.14.6`: `package.json`,
      `src-tauri/Cargo.toml`,
      `src-tauri/tauri.conf.json`, `README.md`
      release badge, `src-tauri/Cargo.lock`
      (beeemuu package version)
- [x] `release.yml` run for the v0.14.6 tag: build
      step **success** (produces the v0.14.6
      Windows installers); landing-page step
      **failure** (VPS deploy secrets
      `BEEMUU_VPS_SSH_KEY` / `BEEMUU_VPS_HOST`
      not configured in repo secrets; pre-existing,
      same pattern as the v0.14.4 + v0.14.5
      release runs)
- [x] Tag `v0.14.6` on `origin`

**Next cycle:** v0.15.0 — "Live Gauges from the Bench"
(DID-projection bridge, real data on K+DCAN). The
forward-roadmap doc has the full scope; the cycle
plan doc opens with the v0.15.0 Discussion thread
per `COMMUNITY_FRAMEWORK.md`'s "no feature without a
Discussion" rule.

## [0.16.0] — 2026-08-31

### Added — Tier A surface (v0.16–v0.20 feature cycle, "Share the Trace")

v0.16.0 ships the full v0.16–v0.20 feature plan: i18n, service manual
lookup, walk freeze-frame lookup, bundle export with freeze-frame
snippets, vehicle database enrichment, health report freeze-frame
column, FR i18n, and mobile-responsive CSS. All items implemented
and tested (88 tests pass).

- **DE/EN i18n** (`src/js/i18n.js`, `community/i18n/en.json`,
  `community/i18n/de.json`, 54 keys each): `t(key)` with
  `localStorage.beeemuu.lang` persistence, `data-i18n` attributes on
  ~30 chrome strings, language selector in header. Toggle DE/EN
  switches all strings without reload.
- **Service manual lookup** (`src/js/service_manual.js`):
  `PREFIX_MAP` expanded with VANOS, fuel-rail, SAE P-codes, FRM
  prefixes. `loadServiceManual(dtcCode)` returns newtis.info URL;
  wired into DTC detail panel. 8 test cases.
- **Walk freeze-frame lookup** (`src/js/walk_freeze_lookup.js`):
  maps freeze-frame DIDs to live-data parameter IDs for the guided
  test-plan walk. Wired into walk rendering + bundle export.
- **Bundle Export 2.0** (`src/js/walkthrough_bundle.js`):
  `logSnippet` + `snippetFromLogSeries` produce a 5-second CSV
  snippet of surrounding log data for each walk step. HTML export
  includes freeze-frame values inline.
- **Vehicle DB enrichment** (`community/vehicle_db.toml`):
  10 VIN prefixes (E90 N52, E92 N54, E70 N62, F30 N55, F80 S55,
  G20 B58, E60 N52) with build-sheet mappings. `lookupVin`
  longest-prefix wins.
- **More DTC → newtis paths** (`src/js/service_manual.js`):
  P0011/P0014/P0087/P0128, 2E84, 2F01, FRM 9CC1/9CCD.
- **Health report freeze-frame column** (`src/js/print_reports.js`):
  freeze-frame values now included in the printable health report.
- **FR i18n starter** (`community/i18n/fr.json`, `FR` dict in
  `i18n.js`): same 50 keys as EN/DE. Language selector updated.
- **Mobile-responsive CSS** (`src/css/app.css`): header/tabs
  wrapping, stacked split panels, smaller gauge grid for narrow
  viewports.

### What v0.16.0 does NOT ship

- ❌ No `transport/**` code changes (K+DCAN / ENET / DoIP paths
  preserved). BLE / WiFi / ENET auto-detect remain deferred.
- ❌ No `protocol/**` code changes.
- ❌ No `commands.rs` changes.
- ❌ No new crates in `src-tauri/Cargo.toml`.
- ❌ No ECU write routines, flashing, or SecurityAccess changes.

## [0.16.1] — 2026-09-03

### Fixed — Tier B (K+DCAN transport)

- **BMW-FAST FMT on K+DCAN** (Tier B): `build_frame` was sending a raw
  length byte (`0x05` for `1A 80`) instead of BMW-FAST
  `FMT = 0x80 | payload_len` (`0x82`). Real E90 D-CAN modules ignored
  those frames; the FTDI still echoed TX, so Traffic showed
  `Malformed frame: short` after the full 1 s / 3 s deadline. The
  same adapter worked in an Android K+DCAN app. Read-path length
  decode now accepts BMW-FAST, extended, and the legacy Beemuu
  prefix. Unit tests pin the on-wire shape. Verified 2026-08-28 on a
  2006 E90 330i (DME answered in ~15 ms; vehicle test found 9
  control units). Code + tests complete; requires human merge PR (Tier B).

### Added — Tier A (read-only research)

- **E90 FRM coding dump** (Tier A): a read-only card on the Service
  Functions tab that identifies FRM (`0x72`, KWP `1A 80`) and
  exports a local-ID + DID probe to `~/beeemuu-exports/`. Mirror-fold
  state is always **Unknown** — no bit map and no ECU write
  (`write_did` / `0x3B` / `set_coding_parameter` are not added).
  Reuses existing `scan_modules`, `probe_range`, `read_vehicle_info`,
  and `export_text`. Harness:
  [`docs/validation/coding-mirror-fold.md`](docs/validation/coding-mirror-fold.md).
  To change automatic mirror folding on the car, use NCS Expert.
  Community overlay texts for FRM `9CC1` / `9CCD` / `9CCE` /
  `9CD0` (observed on that E90; `9CCC` and `E58B` stay unknown).
  21 unit tests added; fully wired in Service Functions tab + export.

## [0.17.0] — 2026-09-03

### Added — Tier A (E-series data)

- **CAN broadcast decoder expansion** (Tier A): 4 new IDs in `src/js/can_decoders.js` + tests (0x3B4 gear from EGS, 0x0D0 engine torque from DME, 0x1B4 steering angle/yaw from DSC, 0x0C0 brake pressure). Decoders return objects. Wired into `live_can_source.js` simulator (emits frames), exposed via `KNOWN_GAUGE_KEYS`, and surfaced in gauges / live data. 123 tests pass.
- **E-series DTC text expansion** (`community/dtc_texts.toml`, Tier A): +24 codes for N52/N54 (VANOS, Valvetronic), EGS, DSC, fuel system, misfire, body modules (FRM etc).
- **Vehicle DB E-series growth** (`community/vehicle_db.toml`, Tier A): +20 VIN prefixes for E90/E60/E70/E82/E89 (N52/N54 etc) with build-sheet options. `lookupVin` longest-prefix match.

## [0.18.0] — 2026-09-03

### Added — Tier A (logging)

- **Session tagging**: input in Logging tab; tag saved to CSV header (`session_tag=...`) and shown in loaded session list.
- **Log bookmarks**: "Bookmark" button during recording; markers shown as verticals on chart and as `# bookmark time_s=...` lines in CSV.
- **CSV export improvements**: selectable delimiter (comma/semicolon), metadata header (VIN, profile, recorded_at, tag), option to export only selected channels.

## [0.15.9] - 2026-08-30

### Added - Vehicle database (VIN -> build sheet)

- **Vehicle DB** (`community/vehicle_db.toml` + `src/js/vehicle_db.js` + `src/js/test/vehicle_db.test.cjs`, 2 tests): `lookupVin` longest-prefix wins (`WBA8E9` -> M Sport/N55 etc.), `src/index.html` `#vehicle-info-options` + `src/js/main.js` `renderVehicleInfo` patch shows `Build sheet: ...` in Vehicle Info tab.
- Version surface `0.15.8` -> `0.15.9`.

## [0.15.8] - 2026-08-30

### Added - CAN broadcast validation harness

- **Validation run** (`docs/validation/can-broadcast-run.md` + `community/fixtures/can-broadcast-sample.csv` + `src/js/test/can_broadcast_validation.test.cjs`, 2 tests): one-command `node src/js/test/can_broadcast_validation.test.cjs` / `npm run test:js` harness for `src/js/can_decoders.js` scales (0x0AA, 0x1D0, etc.), anonymized 3s fixture, real-car capture instructions (`candump`).
- Version surface `0.15.7` -> `0.15.8`.

## [0.15.7] - 2026-08-30

### Added - External log import (Bootmod3/MHD read-only)

- **External log adapter** (`src/js/log_import_bootmod3.js` + `src/js/test/log_import_bootmod3.test.cjs`, 3 tests): `COLUMN_MAP` `RPM→rpm` etc., `parseCsv`/`toSeries`/`parseBootmod3Csv` (4 Hz `x` time), unknown columns kept as raw channels. `docs/proposals/bootmod3-mhd-scope.md` §3 scope.
- **Logging tab import** (`src/index.html` `#btn-log-import-external` + `src/js/main.js` handler): file picker `log-import-external-file`, `beeemuuLogImport.parseBootmod3Csv` → inject into `logSeries` for histogram/diff/math reuse.
- Version surface `0.15.6` -> `0.15.7`.

## [0.15.6] - 2026-08-30

### Added - Workspace wiring (theme + gauge layout persist)

- **Workspace wiring** (`src/js/main.js`): `saveWorkspaceGauges`/`loadWorkspaceGauges` via `beeemuuWorkspace`, `ensureGauge` monkey-patch auto-save, `beforeunload` save, `DOMContentLoaded` restore (profile-filtered), theme `data-theme` persist. Completes `v0.7.0` PR #2 pile.

## [0.15.5] - 2026-08-30

### Added - Workspace save/load helpers

- **Workspace** (`src/js/workspace.js` + `src/js/test/workspace.test.cjs`, 3 tests): `save(gauges,theme)`/`load()`/`clear()` via `localStorage.beeemuu.workspace` `{gauges:[{profile_id,param_id,min,max}], theme, savedAt}`. Pure helpers, dual export. UI wiring deferred per 3-PR discipline (next slice will call `save` on gauge add/remove + `load` on startup).

## [0.15.4] - 2026-08-30

### Added - Custom math channels (deferred from v0.6.0/v0.7.0)

- **Math channels** (`src/js/math_channels.js` + `src/js/test/math_channels.test.cjs`, 7 tests): safe sandbox `tokenize`/`validate`/`evaluate`/`createChannel` — only `a-z0-9_` ids + `+ - * / ( )` + numbers, `Function` eval with no globals, unknown-id and unbalanced-parens rejection. Expressions e.g. `map - baro`, `(map - baro) * 10`, `rail / load`.
- **Math panel** (`src/index.html` `#math-panel` + `src/js/main.js` wiring): label + expr inputs, Add, list with delete, `localStorage.beeemuu.mathChannels`, evaluation in `logTick` override (appends virtual `LiveValue` `math_*` to values).
- Version surface `0.15.3` -> `0.15.4`.

## [0.15.3] - 2026-08-30

### Added - Trigger-based logging UI wiring

- **Logging tab trigger panel** (`src/index.html` `#trigger-panel` + `src/js/main.js` trigger poll): threshold (`channel + op + value`) and DTC (`code or *`) toggles, `localStorage` persist, 1s poll via `read_live_data` + `read_faults`, auto `startLogging()` on `shouldAutoStart`. Script tag `js/trigger.js` loaded before `main.js`.
- Version surface `0.15.2` -> `0.15.3`.

## [0.15.2] - 2026-08-30

### Added - Trigger-based logging engine (deferred from v0.6.0/v0.7.0)

- **Trigger engine** (src/js/trigger.js + src/js/test/trigger.test.cjs, 6 tests): pure helpers evaluateThreshold, evaluateDtcTrigger, shouldAutoStart. Threshold ops > >= < <= == != + DTC */specific code. Dual export (CommonJS + window.beeemuuTrigger). No DOM, no Chart.js.
- Logging tab wiring deferred to next slice (poll-loop integration + UI panel) per 3-PR spine discipline.

## [0.15.1] — 2026-08-30

### Added — Injector duty cycle (v0.6.0 PR #2)

- **Injector duty cycle DIDs** (`community/profiles/n55.toml` `did:4401`, `community/profiles/b58.toml` `did:4402`): new `inj_duty` param `unit="%"` `decode="u16_fiftieths"` (raw*0.02, 0-100% -> raw 0-5000). Marked `[needs verification, UDS only]` per v0.5-v0.6 discipline; KWP2000 (E-series) will NOT respond. Uses existing `Decode::U16Fiftieths` (no Rust change, TOML-only).
- Version surface bump `0.15.0` -> `0.15.1` (`package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`).

## [0.15.0] — 2026-08-05

> **Cycle status:** shipped 2026-08-05 via PRs #228,
> #229, #234, #235 (all Tier A — frontend-only). The cycle’s
> 4-slice shape (1 + 2a + 2b + 2c) diverged from the original
> plan’s "1 + 2 + 3" shape: the planned Tier B
> `update_can_listen` async Tauri command was dropped because
> the frontend converged on main.js driving `read_live_data`
> polling directly (the existing async Tauri command added
> in v0.14.2 / PR #175). No new `transport/**`,
> `protocol/**`, or `commands.rs` surface was needed.
> Release cut (version bumps + tag + `release.yml` +
> landing-page deploy) lands via this PR.

### Added — Tier A surface (feature cycle)

v0.15.0 is the **"Live Gauges from the Bench"** cycle.
It connects the existing `read_live_data` UDS path to
the v0.14.0 Live Gauges panel so it shows **real data
on the K+DCAN cable**, without the OBDLink SX
acquisition the v0.14.0 Tier B was waiting for. The
"**DID-projection bridge**" the v0.14.2 plan deferred
to "v0.14.3+" lands here. See
[`docs/v0.15.0_plan.md`](docs/v0.15.0_plan.md) for
the full cycle plan.

This is the load-bearing user-facing win of v0.15.0:
an E90 / E60 / E70 owner with the $15 K+DCAN cable can
now see the same 6-gauge Live Gauges panel (RPM,
coolant, oil temp, vehicle speed, battery voltage,
throttle) that v0.14.0's sim-only panel showed. No
new hardware required.

- **`src/js/live_data_bridge.js` — DID-projection
  bridge** (slice 1, PR #229, Tier A, frontend):
  maps each `[[profile.param]]` to the corresponding
  `data-live-can-gauge` slot. Pure mapping logic.
  Reuses the v0.14.0 `can_decoders.js` for byte-level
  decoding when the live-data value comes through the
  broadcast path. 192 LOC + 20 unit tests.
- **`src/js/live_kdcan_source.js` — K+DCAN source
  adapter** (slice 2a, PR #229, Tier A, frontend):
  wraps the bridge in the source shape
  `live_gauges.js` expects. 128 LOC + 6 unit tests.
- **`src/js/live_data_source_wiring.js` — K+DCAN data
  source wiring module** (slice 2b, PR #234, Tier A,
  frontend): `initKdcanDataSource({invoke, log})` factory
  that creates the bridge + K+DCAN source adapter.
  94 LOC. (No internal setInterval — main.js drives polling.)
- **`src/js/main.js` + `src/js/live_gauges.js` —
  caller integration** (slice 2c, PR #235, Tier A,
  frontend): main.js polls `read_live_data`, feeds the
  bridge cache, swaps the Live Gauges source from sim
  to K+DCAN. Adds `controller.setSource()` +
  `window.beeemuuLiveGauges.controller` surface + 10
  wiring tests + 4 `setSource` tests.
- **Cycle plan + ROADMAP v0.15.0 header** (slice 0,
  PR #228, Tier A, docs only):
  `docs/v0.15.0_plan.md` (new, ~270 LOC) + the
  v0.15.0 cycle block in `ROADMAP.md` + this CHANGELOG
  section + the v0.14.6 ROADMAP-block closeout.
- **This slice 0.5 doc-amend PR** (Tier A, docs only):
  amends `docs/v0.15.0_plan.md` + `ROADMAP.md` to reflect
  the actual 4-slice shape (1 + 2a + 2b + 2c) instead of
  the original plan’s "1 + 2 + 3" shape; documents that
  slice 3 (`update_can_listen`) was dropped because the
  architecture converged on the existing `read_live_data`
  async Tauri command.
## [0.15.1] — Unreleased

> **Cycle status:** slice 0 in flight (this PR — cycle plan +
> ROADMAP header + this CHANGELOG section). Slices 1 (test-
> plan walk on real freeze-frames, Tier A), 2
> (`record_walk_result` async Tauri command, Tier B), and 3
> (walk export to HTML with real freeze-frame snippets,
> Tier A) are open. The v0.15.1 release cut (version
> bump in `Cargo.toml` + `tauri.conf.json`, git tag,
> release notes publish, installer build) is a separate
> Tier C step. Until that PR lands, this entry stays
> `## [0.15.1] — Unreleased` per Keep-a-Changelog
> convention.

### Planned — Tier A surface (feature cycle)
- **Cycle plan + ROADMAP v0.15.0 header** (this
  PR, slice 0, Tier A, docs only):
  `docs/v0.15.0_plan.md` (new, ~270 LOC) + the
  v0.15.0 cycle block in `ROADMAP.md` + this
  CHANGELOG section + the v0.14.6 ROADMAP-block
  closeout (PR #226 shipped the audit but the
  ROADMAP v0.14.6 block was missed; this PR
  closes that gap as a fix-up).

### What this cycle does NOT ship

- ❌ No new transport support (BLE / WiFi / ENET
  auto-detect). The forward-roadmap doc's `v0.16.0`
  cycle spine ("Tier B Land Rush — BLE / WiFi /
  ENET") is the next cycle's work.
- ❌ No `protocol/**` code changes. The
  `read_live_data` UDS path is already shipped
  (it's what the v0.14.0 Tier B uses internally).
  v0.15.0 only adds the bridge + the data-source-
  flip in the frontend + the new
  `ListenerMode::KwpDids` variant on top of the
  existing `watch_tick` loop.
- ❌ No `commands.rs` changes (v0.15.0 is fully
  frontend — main.js drives the existing `read_live_data`
  async Tauri command added in v0.14.2; no new
  command surface was needed).
- ❌ No new crates in `src-tauri/Cargo.toml`.
- ❌ No community data changes (the DID-projection
  bridge works against the existing
  `community/profiles/*.toml` data shape).
- ❌ No new BMW hex descriptions.
- ❌ No `git tag v0.15.0` (Tier C release cut,
  separate step after all 3 slices land).

## [0.14.5] — 2026-08-02

> **Cycle status:** all three slices merged — #222 (cycle
> plan + ROADMAP header + this CHANGELOG section), #223
> (N52 + N54 profile enrichment), #224 (N5x harness
> doc). The v0.14.5 release cut itself (version bumps
> in `package.json` + `Cargo.toml` + `tauri.conf.json`,
> README release badge bump, CHANGELOG date stamp) is
> the Tier C step this PR is; the `git tag v0.14.5 &&
> git push --tags` step that triggers `release.yml`
> runs after the maintainer merges this PR.

### Added — Tier A surface (community data + harness doc)

v0.14.5 is the "**Open & Committed**" cycle. It generalises
the v0.14.2 / v0.14.3 N62 / E70 work to the **N52 / N54**
E-series family that the existing community profiles
(`community/profiles/n52.toml` + `community/profiles/n54.toml`)
already cover but that v0.14.2 explicitly deferred to "the
next cycle after N62 wraps up." Cycle name matches the
public `frontend/roadmap/v0.14.5.html` page published in
PR #221. See [`docs/v0.14.5_plan.md`](docs/v0.14.5_plan.md)
for the full cycle plan.

- **`community/profiles/n52.toml` + `n54.toml` enrichment**
  (slice 1, Tier A, data only): replace the `local:10` oil-temp
  placeholder (labelled `[UNVERIFIED placeholder]`) with the
  standard OBD-II PID `0x5C` (engine oil temperature,
  `byte - 40 °C`, decoder `temp_u8`), then add the three
  v0.14.3 N62 PIDs (`0x5E` fuel rate L/h with `u16_fiftieths`,
  `0x5F` engine runtime s with `u32_be`, `0x62` fuel rate g/s
  with `u16_half`). Each new entry carries the
  `[needs verification, N5x/E9x bench]` marker, matching the
  v0.14.3 N62 discipline. The N52 instrumentation-context
  header block grows with the BSD oil-condition sensor note
  (N52's known oil-temp quirk: the DME reads oil condition
  via BSD, not KWP2000). Removes the
  `[community, oil temp unverified]` mark from the profile
  `label` field once `0x5C` is in.
- **`docs/validation/n5x-real-car.md` harness doc**
  (slice 2, Tier A, docs only): mirrors
  `docs/validation/n62-real-car.md` (PR #178 + PR #188).
  Five-section shape: wire-up, cold readings, running
  readings, report template, what-we-do-with-the-report.
  Covers the E9x N52 (325i / 328i / 330i, MSV70 / MSV80)
  and N54 (335i / E60 535i / E89 Z4 35i, MSD80 / MSD81)
  chassis. The N52 BSD oil-condition sensor note is the
  load-bearing difference from the N62 harness doc — the
  OBD-II `0x5C` swap may surface an NRC on N52 if the DME
  doesn't respond over OBD-II, and the harness report path
  reverts to the `local:10` placeholder in that case.
- **Cycle plan + ROADMAP v0.14.5 header** (this PR, slice 0,
  Tier A, docs only): `docs/v0.14.5_plan.md` (new, ~270 LOC) +
  the v0.14.5 cycle block in `ROADMAP.md` (the block inserted
  after the v0.14.4 cycle block) + this CHANGELOG section.

### What this cycle does NOT ship

- ❌ No `transport/**` code changes (K+DCAN / ENET / DoIP
  paths preserved). The forward-roadmap doc's Tier B
  candidate for v0.14.5 (ENET/DoIP UDP broadcast discovery)
  is preserved as a 🟡 item deferred to v0.15.0+ per the
  forward-roadmap's `v0.16.0` cycle spine (BLE / WiFi / ENET
  land rush).
- ❌ No `protocol/**` code changes.
- ❌ No `commands.rs` changes.
- ❌ No new crates in `src-tauri/Cargo.toml` (the four
  decoders the slice 1 PIDs use are already shipped).
- ❌ No frontend changes (no `src/js/**`, no `src/css/**`,
  no `src/index.html`).
- ❌ No new BMW hex descriptions (per the v0.14.3 PR #186
  source-policy precedent: the four v0.14.5 PIDs are SAE
  J1979 emissions-mandated and sourced from the published
  standard, not from forum threads).
- ❌ No `git tag v0.14.5` (Tier C release cut, the next step
  after slice 2 lands).
- ❌ No CHANGELOG content changes for v0.14.0 / v0.14.1 /
  v0.14.2 / v0.14.3 / v0.14.4 (already in the file via
  the v0.14.x backfill PRs and PR #208's release cut).

## [0.14.4] — 2026-07-31

> **Cycle status:** all four slices merged — #198 (CLAUDE.md
> invariants refresh), #199 (ci.yml Tauri Linux sysdeps fix),
> #200 (ROADMAP v0.3.0 historical audit), #201 (story +
> anonymize test coverage). The v0.14.4 release cut itself
> (version bumps in `Cargo.toml` + `tauri.conf.json`, git tag
> `v0.14.4`, release notes publish, installer build, landing-
> page deploy) shipped via PR #208 on 2026-07-31 (commit
> `4de03ee`). The README release badge moved to `v0.14.4`
> at that point and is at `v0.14.5` after the v0.14.5 release
> cut.

### Added — Tier A surface (test coverage + doc-rot cleanup)

- **52 unit tests for `src-tauri/src/story.rs` + `anonymize.rs`**
  (PR #201, Tier A, **cycle headline slice**):
  - 32 tests in `story.rs` (was 0): severity bucketing +
    ordering, `priority_for`, `parse_cost_range` (single /
    tilde / hyphen / **en-dash** / whitespace / empty /
    garbage), `format_vehicle` (empty / VIN-only /
    mileage-only / decoded), `build_context` freeze-frame
    string assembly, and the full `generate()` pipeline
    integration against the live community knowledge base
    (empty snapshot → Info story, n55-specific DTC lookup,
    generic fallback, severity = max of all findings,
    recommendation sort, cost range sum, cost-max
    invariant, DTC code case-insensitive lookup, summary
    text counts, title format).
  - 20 tests in `anonymize.rs` (was 0): `hash_vin`
    properties (16 hex chars, stable, distinct,
    case-sensitive — pinned as an invariant test), full
    `anonymize()` pipeline (VIN never leaks, fingerprint
    substitution, missing VIN → "unknown" fingerprint,
    engine_family preserved, modules / DTCs / freeze
    frames preserved, mileage stripped, empty modules,
    fault_count None → 0, live_data always empty), and
    `export_json` (no VIN / mileage leak, pretty-printed,
    serde round-trip).
  - Tier A because the slice is pure additions to existing
    Rust modules; no `transport/**` / `protocol/**` /
    `commands.rs` / frontend JS touches.
  - Test count went from `149 → 201` pass in
    `cargo test --lib --offline` (52 new, all green).

- **CLAUDE.md "Hardware & timing invariants" refresh**
  (PR #198, Tier A): four stale "NOT YET IMPLEMENTED" /
  "migration in progress" claims were wrong against
  `main`. Refreshed to "INVARIANT — enforced" with
  citations:
  - Async commands: migration complete (all transport
    commands are `async fn`); the 24 sync `#[tauri::command]`
    are in-memory / local-fs helpers gated by
    `tests/async_commands.rs::SYNC_ALLOWLIST`.
  - Tester Present keep-alive: shipped in
    `src-tauri/src/keepalive.rs` (210 LOC, `INTERVAL = 3000 ms`,
    `FRAME = [0x3E, 0x00]`).
  - ISO-TP multi-frame: shipped in
    `src-tauri/src/transport/isotp.rs` (430 LOC, FF/CF/FC
    state machine).
  - VIN reads: `protocol::read_vin` shipped at
    `src-tauri/src/protocol/mod.rs:296`; all callers in
    `commands.rs` route through it (lines 70, 533, 677, 930).
  - ENET/DoIP UDP discovery is honestly preserved as
    still-not-implemented.

- **ROADMAP.md v0.3.0 historical audit** (PR #200, Tier A):
  six items in the v0.3.0 "Real Car" historical section
  were marked "🟢 Ready" but had actually shipped. Moved
  to a new "✅ Done — historical (shipped)" table with PR
  references + code locations:
  - KWP2000 slow-module timeout → ✅ Done (v0.13.0) — PR #153.
  - ISO-TP multi-frame → ✅ Done (v0.14.x).
  - Dark/light theme toggle → ✅ Done (v0.7.0) — PR #109.
  - Gauge theming → ✅ Done (v0.7.0) — PR #109.
  - Save/load workspace layout → ✅ Done (v0.7.0) — PR #109.
  - Export PNG/SVG from charts → ✅ Done (v0.11.0) — PR #136.
  - Honest 🟡 items (ENET/DoIP, BLE, WiFi, CAN bus
    listener, Mobile-responsive, real-car validation) left
    alone — they're still genuinely pending.

### Added — Tier A surface (landing-site deltas, 2026-08-02)

Landing-site-only changes for `beemuu.com` (the public website, not
the desktop app or hosted API). 27 new static files in `frontend/`:
15 new HTML pages, 8 per-category OG images, the Atom feed, the
visual sitemap, the press kit, and the 404 page. All Tier A
per `CLAUDE.md`; no protected paths touched.

- **Glossary** (`glossary.html`): ~30 BMW diagnostic terms with
  project-local definitions (KWP2000, UDS, DoIP, D-CAN, IBS, BDC,
  ZGW, ISO-TP, RoutineControl, SecurityAccess, CBS, DME, EGS, KOMBI,
  DPF, EGR, VANOS, Valvetronic).
- **Protocols deep-dive** (`protocols.html`): KWP2000 vs UDS over
  DoIP. Why E-series uses KWP2000 and F/G-series use UDS, the ISO-TP
  segmentation layer, the timing and deadline story, the
  Tester-Present keep-alive invariants.
- **Hardware deep-dive** (`hardware.html`): FTDI latency timer (the
  single most common cause of a working K+DCAN cable looking broken),
  the $5 AliExpress ENET cable pinout, OBDLink vs clones, the DIY
  ENET cable construction.
- **Community knowledge base** (`community.html`): highlights the
  3 community opinions, 12 guided testplans, 4 freeze-frame schemas,
  10 engine profiles in the project's TOML knowledge base.
- **Tools**:
  - `tools/dtc-decoder.html` — SAE J2012 P/U/B/C code structure.
  - `tools/known-codes.html` — the 220 BMW-specific codes organized
    by subsystem family (27xx throttle, 29xx fuel rail, 2Axx VANOS,
    30xx boost, etc.).
  - `verify.html` — how to verify the SHA-256 of a downloaded
    Beemuu installer; the published v0.14.4 hashes.
- **Comparisons**:
  - `compare/cbs-vs-battery.html` — when to do CBS reset vs battery
    registration.
  - `engines/n54-vs-n55.html` — N54 vs N55 3.0L inline-6; which is
    more reliable.
- **Master FAQ** (`faq.html`): 30+ Q&A across basics, cables, codes,
  service functions, contributing, troubleshooting.
- **Per-cycle roadmap**:
  - `roadmap/index.html` — index of every per-cycle page.
  - `roadmap/v0.14.4.html` — shipped cycle detail (4 slices, per-PR
    breakdown).
  - `roadmap/v0.14.5.html` — next planned cycle (candidates + open
    questions).
- **Press + OEM**:
  - `press.html` — brand assets, project story, contact, GPL
    disclaimer, "not affiliated with BMW AG".
  - `oem.html` — honest Beemuu vs ISTA comparison.
- **Per-category OG images**: 8 new 1200×630 PNGs (protocol,
  glossary, hardware, community, download, service, compare,
  verify). Wired to the relevant pages so social previews match the
  page category.
- **Atom feed** (`feed.xml`): 5 most recent releases, autodiscovered
  from the homepage.
- **404 page** (`404.html`): the custom page that nginx now serves
  for unknown paths (see PR for the Tier C nginx config change).

### Fixed — Tier A surface (CI workflow)

- **`ci.yml::test-rust` missing Tauri Linux system
  dependencies** (PR #199, Tier A, CI workflow): the
  `CI & Autonomous Merge` workflow's `test-rust` job ran
  `cargo test` on a bare `ubuntu-latest` runner that lacked
  Tauri's Linux system libraries (glib, gtk, webkit2gtk-4.1).
  The build failed in 20s with
  `Package glib-2.0 was not found in the pkg-config search
  path`. This blocked every PR because branch protection
  treats the duplicate `Rust Core Tests (src-tauri)` job
  names from `test.yml` and `ci.yml` as the same required
  status check. Mirrored the `apt-get install` step from
  `test.yml::rust` (lines 36-37) into `ci.yml::test-rust`.

### What this cycle does NOT ship

- ❌ No `transport/**` code changes. The K+DCAN / ENET/DoIP
  paths were not touched.
- ❌ No `protocol/**` code changes.
- ❌ No frontend changes (JS / HTML / CSS). The Diagnostic
  Story modal and the Secure Snapshot Share button wire
  into pre-existing `src/js/main.js` functions
  (`renderStory`, `doSecureShare`).
- ❌ No community data changes. The story knowledge base in
  `community/stories/{generic,n55}.toml` was loaded but not
  modified.
- ❌ No `git tag v0.14.4`. That's the Tier C release cut —
  the next step after the version-bump PR lands.

## [0.14.3] — 2026-07-30

> **Cycle status:** all five slices merged — #185 (decoders),
> #186 (profile entries), #187 (slice 3a backend),
> #188 (slice 4 harness extension + cycle closeout),
> #190 (slice 3b frontend rewire). Version surface bumped
> in the release-cut PR (this PR) to `0.14.3` across
> `package.json`, `src-tauri/Cargo.toml`,
> `src-tauri/tauri.conf.json`, and the README badge. The
> git tag + release publish + installer build are the next
> step (run locally via `git tag v0.14.3 && git push --tags`
> to trigger `.github/workflows/release.yml`).

### Added — Tier A surface (decoder catalog + community data + docs)

- **Three new decoders** (PR #185, Tier A): `u16_fiftieths`
  (`raw × 0.02`, for SAE J1979 fuel-rate L/h), `u32_be`
  (4-byte BE unsigned, for SAE J1979 engine-runtime seconds),
  and `u16_half` (`raw × 0.5`, for SAE J1979 fuel-rate g/s).
  All three follow the existing `src-tauri/src/data/live.rs`
  pattern: new `Decode` variant + `decode()` / `decode_from_str` /
  `decode_to_str` arms + 3–4 unit tests. Spec sections in
  `docs/DECODE_FUNCTIONS.md` §10–12. No new crate, no
  `byteorder` / `num-traits` / `binrw` — all three are 2-byte /
  4-byte BE shifts and divides.
- **N62 profile enrichment** (PR #186, Tier A): three new
  `[[profile.param]]` entries in `community/profiles/n62.toml`
  wired to the new decoders — `0x5E` engine fuel rate L/h,
  `0x5F` engine runtime s, `0x62` engine fuel rate g/s. Each
  carries the same `[needs verification, N62/E70 bench]` mark
  the v0.14.2 slice 1 entry uses; bench verification on the
  E70 X5 4.8i is the gating step per the slice 3 harness doc.
- **N62 / E70 harness-doc extension** (PR #188, slice 4, Tier A):
  `docs/validation/n62-real-car.md` Step 2 (cold readings),
  Step 3 (running readings), Step 4 (report template), and
  Step 5 (consequences) all extended for the three new PIDs.
  Critical-row paragraph covers the fuel-rate failure modes
  (~0 L/h = DME unsupported, > 100 L/h = wrong decoder scale).
  Cross-references updated to point at PRs #185 / #186 / #187
  and `docs/DECODE_FUNCTIONS.md` §10–12.

### Added — Tier B surface (protocol + Tauri command)

- **Per-PID NRC backend + frontend + remove-from-profile UI**
  (PRs #187 + #190, Tier B):
  - PR #187 (slice 3a, backend):
    - New `protocol::nrc_from_error` helper at
      `src-tauri/src/protocol/mod.rs` parses the canonical
      `service()` error string into a structured `(sid, nrc)`
      pair (case-insensitive hex, whitespace-tolerant).
      4 unit tests.
    - `read_live_data` return type splits into `LiveSweepResult {
      values, errors }` so a per-PID failure no longer short-circuits
      the whole sweep. `values` carries successful reads;
      `errors` carries per-PID `{ id, label, sid, nrc, error }`
      entries. The whole sweep still returns `Err(_)` for systemic
      problems (no transport, unknown profile, poisoned state lock).
    - New async Tauri command `remove_profile_pid` at
      `src-tauri/src/commands.rs:746` — removes the matching
      `LiveParam` from the in-memory profile registry, re-serialises
      via `live::profile_to_toml`, writes the updated TOML to
      `<community>/profiles/<id>.toml` via `tokio::fs::write`. Returns
      the written path. Async because of the file I/O; gated behind
      the `tauri-plugin-dialog` confirmation per
      `docs/CONTRIBUTING.md`'s write-path discipline.
    - `Cargo.toml`: `tokio = { ..., features = ["time", "fs"] }`
      (adds the `fs` feature to the existing tokio dep; no new
      crate enters the graph).
    - `lib.rs`: registers `commands::remove_profile_pid` in the
      `invoke_handler`.
  - PR #190 (slice 3b, frontend):
    - New `classifyNrc(err)` exported from `live_data_panel.js`
      buckets each `LiveError` into `unsupported` / `transient` /
      `unknown` using the structured `(sid, nrc)` fast path with
      a fallback to parsing `err.error` (the verbatim protocol
      error string) for legacy callers. 5 new tests in
      `live_data_panel.test.js` (20 tests total in that file).
    - `main.js::pollOnce` rewired to consume the new
      `LiveSweepResult { values, errors }` return shape. All three
      `read_live_data` call sites (Live Data tab `pollOnce`, Logging
      tab `buildLogParams`, Logging tab `logTick`) updated.
    - Per-PID dim UI: `.gauge-cell.dimmed` (opacity 0.45 + " (unsupported)"
      `::after` pseudo-element). One-click "Remove from profile"
      button calls `remove_profile_pid` via `invoke()`. New
      `#live-unsupported-count` panel-head badge shows the count
      of unsupported PIDs.
    - CSS additions: `.gauge-cell.dimmed`, `.pid-remove`,
      `.live-unsupported-count` in `src/css/app.css`.
    - `src/index.html`: `#live-unsupported-count` slot in the Live
      Data panel head, populated by pollOnce, hidden when zero.

  Tier B because the slice touches `src-tauri/src/protocol/**` and
  adds a new entry to `src-tauri/src/commands.rs`. The backend +
  frontend shipped together so the backend's new return shape and
  the frontend's consumer are consistent at the same tagged release.

### Notes on the version surface

This is the first entry to land in CHANGELOG since v0.14.0
(2026-07-25). **v0.14.1** (issue #161 — `window.confirm`
auto-dismiss + sim regenerate-on-identify, PRs #169 / #170)
and **v0.14.2** ("Live Data on the Bench", PRs #171 / #175 /
#176 / #177 / #178) closed via merges on 2026-07-27 and
2026-07-29 respectively but shipped without CHANGELOG entries
when they merged. **The gap has since been filled by the
v0.14.1 + v0.14.2 backfill PR** — see the entries above this
one. PR #188 (this v0.14.3 cycle's slice 4) deferred the
backfill to a separate housekeeping PR to keep the slice 4
scope tight.

**The README release badge stays at `v0.14.0`** until the
release-cut PR (Tier C) lands. CLAUDE.md golden rule #5 (the
"don't let the badge lie" rule) requires the badge to reflect
the most recent **fully shipped** release. v0.14.3's five
slices are all merged (`#185`, `#186`, `#187`, `#188`,
`#190`), but the release-cut PR — version bumps in
`Cargo.toml` + `tauri.conf.json`, git tag, release notes
publish, installer build — hasn't run. The badge bump + the
corresponding version-string bumps land in the release-cut PR.

The v0.14.3 release cut itself (git tag, release notes
publish, installer build) runs locally via
`git tag v0.14.3 && git push --tags`, which triggers
`.github/workflows/release.yml` and publishes a draft
release on GitHub.

## [0.13.0] — 2026-07-22

### Added
- Per-target KWP response deadline (v0.13.0, Tier B PR #153): every
  `kwp2000::send_receive` call now accepts a per-target deadline —
  **1 s default** (typical readFaults / readLiveData round-trips) and
  **3 s "slow"** for targets known to stall on the first frame (DME
  cold-boot, IKE long-form reads). Eliminates the 10 s hang the v0.12.0
  DTC-history work inherited from the legacy K+DCAN timer. The deadline
  is *hardware-aware*: it scales with the FTDI VCP latency-timer setting
  the operator chose at connect time, so a 1 ms latency timer doesn't
  pay a 3 s penalty on a 1 s target. Tier B because it touches
  `src-tauri/src/transport/**` and `src-tauri/src/protocol/**`.

### Changed
- Plan correction (v0.13.0 PR #151): the original "Real Reads, Real
  Long" cycle plan assumed a clean ISO-TP wire-up was a precondition.
  Re-scoped after PR #151 dropped that premise — the v0.13.0 deadline
  change ships without ISO-TP, and the multi-frame reassembly work
  moved to v0.14.0. Plan: `docs/v0.13.0_plan.md`. Docs only; no code
  change.

## [0.12.0] — 2026-07-21

### Added
- DTC history user-facing guide (v0.12.0 slice 6 PR #148): new
  `docs/user/dtc-history.md` walks the operator through *when* to
  enable DTC history recording, what the recurring-DTC callout means
  in practice, and how to read / query / clear the persisted log.
  Tier A docs; no Rust change.
- Recurring-DTC callout (v0.12.0 slice 5 PR #147): when a fault appears
  in the same module twice across two sessions, the fault table shows a
  small "recurring" badge with a tooltip pointing at the prior
  occurrence in the persisted history. Tier A frontend (`src/js/` +
  `src/css/`); reads the `dtc_history` table the Tier B commands below
  write into.
- DTC history commands — record / query / clear (v0.12.0 Tier B
  PR #144): three new Tauri commands (`record_dtc_read`,
  `query_dtc_history`, `clear_dtc_history`) backed by a SQLite table
  in the app data dir. Async (offload via `spawn_blocking` per the
  INVARIANT in CLAUDE.md). Tier B because they live in `commands.rs`
  (the Tauri command surface / threading boundary).
- DTC-history wire-through (v0.12.0 slice 4 PR #146): `read_faults`
  now optionally records each fault read into the history table behind
  a **Settings** toggle (default OFF — recording is opt-in so the
  history table doesn't silently grow on every read). Tier A frontend
  + Tier B backend glue (`commands.rs`).
- DTC history pure wrapper module + tests (v0.12.0 slice 3 PR #145):
  `src/js/dtc_history.js` exposes `recordRead`, `query`, `clear` as
  pure functions; 14 unit tests cover the row-shape contract, the
  recurrence detector, and the clear-after-archive flow. Tier A
  frontend.

### Fixed
- DTC history commands must be async (v0.12.0 follow-up): the v0.12.0
  Tier B PR #144 first shipped with sync command handlers, which would
  have blocked the webview on every history write. Converted to
  `async fn` + `spawn_blocking` before merge. Tier B fix in
  `commands.rs`.

### Changed
- Fault Memory cycle marked Released in ROADMAP (v0.12.0 PR #149):
  ROADMAP.md updates the v0.12.0 cycle row from "In progress" to
  "Released" now that all six slices and the follow-up async fix have
  shipped. Docs only.

## [0.11.0]

### Added
- Export charts as PNG (v0.11.0, Tier A frontend): new **Export PNG** button
  on the logging chart header and in the histogram modal. Both use Chart.js
  `toBase64Image()` → a browser-native anchor download (no Rust round-trip),
  so a logged trace or a channel distribution can be dropped straight into a
  forum post. Buttons enable only once a chart exists. ROADMAP "Ready to
  Claim" item.

## [0.10.0]

### Added
- Plan verification badge (v0.10.0): the walkthrough panel now reads each
  plan's `meta.verified` marker and shows a badge in the panel header —
  **NEEDS VERIFICATION** (amber) for the default `"needs verification"`
  state, **✓ Verified** (green) once a real-car harness walk upgrades it
  (`docs/validation/testplans.md`). Completes the data contract PR #5
  installed (the TOML marker now flows end-to-end: `community/testplans/*.toml`
  → `testplans.rs` loader → `get_test_plan` → `main.js`). Rust change is
  additive (`verified: Option<String>` on `PlanMeta` + `TestPlan`, threaded
  through `to_plan`; legacy plans with no marker render no badge). Tier A
  frontend + data-loader; no protected-path change.

## [0.9.0]

### Added
- Guided fault-finding validation harness + contribution path (v0.9.0
  PR #5): new `docs/validation/testplans.md` — a real-car harness that
  upgrades a plan from `verified = "needs verification"` (the default on
  every plan in `community/testplans/`) to `"verified"`, mirroring
  `service-functions.md` (pre-flight, walk-the-plan, what a negative
  result looks like, report-filing). `community/testplans/README.md`
  gains the plan-level verification-label contract and CONTRIBUTING.md
  gains the plan axis (rule 4) alongside the existing read/write label
  axes. All 11 PR #2 corpus plans now ship `verified =
  "needs verification"` — the TOML marker the walkthrough UI will read
  to surface a NEEDS VERIFICATION badge (UI rendering is a small
  follow-up; the marker is the data contract). The marker lives in TOML
  (not a comment) and is ignored by the loader (no
  `deny_unknown_fields`), so the branch-integrity gate stays green. Tier
  A docs; no Rust/Python change beyond the data marker. Completes the
  v0.9.0 "Guided Fault Finding" cycle.
- Guided fault-finding walkthrough UI (v0.9.0 PR #4): new `src/js/main.js`
  mounts a branching test-plan walkthrough panel (`#walkthrough-panel`)
  beside the opinion / schematics panels in the DTC-detail composition, and
  `src/css/app.css` adds the panel styles. Clicking a DTC loads its plan via
  the read-only `get_test_plan` command (v0.9.0 PR #3) and renders step
  cards with Pass / Fail / Continue branch buttons, freeze-frame context
  seeding on the entry step, a breadcrumb of the path taken, and a
  conclusion card. Branch traversal is a pure, unit-tested reducer
  (`src/js/testplan_walk.js`, `src/js/test/testplan_walk.test.cjs` — 12
  tests). Tier A frontend; no Rust/Python change.
- Guided fault-finding plan loader + query command (v0.9.0 PR #3): new
  `src-tauri/src/testplans.rs` loads `community/testplans/*.toml` into an
  in-memory KB at startup and exposes a read-only `get_test_plan(dtc_code)`
  Tauri command returning the plan graph (`Option<TestPlan>`). Branch
  traversal is intentionally left to the frontend — the command is a
  stateless lookup, same class as `get_opinions`, and is added to the
  `async_commands` sync allowlist with justification. Loader handles a
  missing dir, skips malformed/suppressed files, and is case-insensitive.
  **Tier B** (touches `commands.rs` / `lib.rs`) — hand-merged after review.
- Guided fault-finding first corpus (v0.9.0 PR #2): 11 grounded test
  plans under `community/testplans/` — 2A82 (VANOS solenoid), 29E0 / 29E1
  / 29E2 (fuel rail pressure family), 30FF (boost leak), 29CC (misfire),
  2E81 / 2E82 (electric coolant pump), P0171 (lean, with N55/S55 fuel-trim
  DIDs 0x1201/0x1202), P0300 (misfire), and P0420 (catalyst — diagnose
  only; readiness-monitor masking is a permanent exclusion). Every step
  cites an in-repo source (opinions / oracle / stories / dim01 / dim04 /
  TECH_SPECS). `docs/testplans.md` gains the corpus table and a
  known-missing list (2A99, wastegate-branch 30FF, P0011/P0014, P0087,
  P0128, VANOS timing family) rather than faking ungrounded plans. All 11
  pass the branch-integrity gate; data-only, no code change.
- Guided fault-finding test-plan schema (v0.9.0 PR #1): new
  `community/testplans/<dtc>.toml` `[[step]]` format for branching
  diagnostic walkthroughs (measurement verbs, `on_pass`/`on_fail`/`next`
  branches, conclusion nodes, mandatory per-step in-repo `source`
  citation). Contract documented in `docs/testplans.md` with an
  author-facing quick reference in `community/testplans/README.md`. The
  schema is enforced by a new CI gate
  (`community::tests::shipped_testplans_branch_integrity`): branch
  targets must resolve, a conclusion must be reachable from `s1`, every
  step must be sourced, `dtc` must match the filename, and the reachable
  graph must be acyclic. A `[meta.suppressed]` placeholder is allowed for
  known-missing DTCs. No production code changed — the loader lands in a
  later slice.
- Oracle JSON parse gate (v0.9.0 PR #1): every `community/oracle/*.json`
  is now CI-gated (`community::tests::shipped_oracle_json_parses`). Before
  this, a broken Oracle file failed only as a startup `eprintln!` that CI
  never saw — the JSON analogue of the v0.8.0 TOML parse gate.

- Dark/light theme toggle completed: the whole app chrome now re-skins
  through CSS variables (`src/css/app.css`) instead of the previous
  per-panel dark overrides, and the choice persists across restarts via
  the new workspace file. (v0.7.0 PR #2)
- Workspace layout persistence: theme, app mode, active tab, connection
  panel choices, live/log profile selectors, traffic auto-refresh, and
  the per-profile log channel enabled map save to
  `~/beeemuu-exports/workspace.json` (debounced writes via the new
  `read_export_text` command); the pre-v0.7.0 `localStorage` settings
  migrate automatically on first boot. (v0.7.0 PR #2)
- Per-profile gauge colour schemes: an optional `[profile.theme]` TOML
  table recolours the live-data gauges (nine keys, per-key fallback to
  the cockpit palette, colours CSS-validated in the UI). Reference block
  in `community/profiles/b58.toml`; syntax documented in
  `docs/DECODE_FUNCTIONS.md` § 9. (v0.7.0 PR #2)
- N20/N26 engine profile (`community/profiles/n20.toml`): F-series 2.0
  turbo I4 (MEVD17.2) coverage — 10 emissions-mandated OBD-II PIDs plus
  the F-series OBDb-sourced UDS DID set mirrored from `b58.toml`, every
  UDS entry marked `[needs verification]` pending real-car validation.
  (v0.7.0 PR #3)
- S55 engine profile (`community/profiles/s55.toml`): F80/F82/F87 M
  twin-turbo I6 — N55-derived DID set with raised rpm/HPFP display
  ranges, N55-family fuel-trim DIDs, an unverified oil-temp placeholder
  (track-use criticality noted), and a BMW M tricolor `[profile.theme]`
  block — the first shipping consumer of per-profile gauge themes.
  (v0.7.0 PR #3)
- Community data rescue: five shipped data files were truncated and
  silently dead — `community/dtc_texts.toml` (cut mid-string; 0 overlay
  entries loaded), `community/freeze_schemas.toml` (cut at `bias =`),
  and the `n52`/`n54`/`n62` profiles (cut mid-parameter). The DTC
  corpus is rebuilt from in-repo sources (`backend/seed_bmw_dim01.py`,
  `backend/seed_bmw.py`, `community/opinions/`) to 208 overlay entries;
  the profiles' tails are restored to the canonical emissions-mandated
  OBD-II block; freeze-frame values restored from `community/README.md`'s
  own example. (v0.8.0 PR #1)
- Community TOML parse gate: new cargo unit tests parse every shipped
  `community/**/*.toml` (syntax) plus the `dtc_texts.toml` corpus shape,
  so a broken data file now fails CI's `cargo test` job instead of
  loading silently. (v0.8.0 PR #1)
- `CONTRIBUTING.md` completed: the file ended mid-table; the promised
  Parameter Explorer, code-contribution, and development-setup sections
  now exist, and the verification-label conventions
  (`[needs verification]`, `[UNVERIFIED placeholder]`, how labels come
  off via `docs/validation/` harness reports) are documented.
  (v0.8.0 PR #1)
- B48/B46 engine profile (`community/profiles/b48.toml`): F/G-series
  2.0 turbo modular I4 (G20 330i, G01 X3 30i era) — 10 emissions-
  mandated OBD-II PIDs plus the mirrored OBDb-sourced F-series UDS DID
  set, G-series DID applicability uncertainty documented, every UDS
  entry marked `[needs verification]`. (v0.8.0 PR #3)
- S58 engine profile (`community/profiles/s58.toml`): G80/G82/F97/F98
  M twin-turbo I6 (M-tuned B58 architecture) — mirrored DID set with
  7500 rpm and 30.0 MPa display ranges, unverified oil-temp placeholder
  (track criticality), fuel trims deliberately omitted per the
  TECH_SPECS-documents-N55-only precedent, and the BMW M tricolor
  `[profile.theme]` block. (v0.8.0 PR #3)
- N57 engine profile (`community/profiles/n57.toml`): first diesel
  profile — F-series 3.0 turbo diesel I6 (DDE). Petrol-mirrored UDS
  DIDs minus knock detection (no knock sensors on compression
  ignition), no fuel trims (petrol-only concept), 250 MPa rail display
  range, plus eight diesel enum DIDs (DPF state/regen/ash/soot, glow
  plugs, NOx, exhaust temp, EGR cooler) sourced from the
  `docs/DECODE_FUNCTIONS.md` § 8 DDE candidate catalog; everything UDS
  marked `[needs verification]`. (v0.8.0 PR #3)
- ECU scan table broadened 12 → 17 (`src-tauri/src/data/ecus.rs`): five
  F/G-series addresses grounded in the OBDb-verified DIDs of
  `research/bmw_diag_dim04_uds_dids.md` — `0x19` (DSC chassis variant on
  5-Series/X5, did:DBE4/DB32/DFE7), `0x56` (body domain, did:DCDD),
  `0x63` (current gear, did:D031; exact module unconfirmed), `0x0D`
  (secondary cluster target, did:D240), `0x07` (HV battery, PHEV/BEV
  only). The existing 12 entries gained honest provenance comments (OBDb
  + sim / sim + DTC corpus / standard E-series assignment with no
  in-repo confirmation yet). The simulator answers the new addresses,
  and `docs/hardware/addressing-model.md` documents why the one-byte
  scan-table model holds on both K+DCAN and ENET (HSFZ one-byte src/tgt
  routed by the ZGW; DoIP u16 logical addresses appear only in vehicle
  discovery). (v0.8.0 PR #4)
- Service-function verification status + `[UNVERIFIED]` write gating
  (`src-tauri/src/data/service_functions.rs`): `ServiceFunction` gains a
  `verified` flag; all six existing routines are marked
  `verified: false` after an audit found their routine IDs
  (`0x0F01`–`0x0F04`, `0x0A01`/`0x0A02`) are v0.4.0 simulator
  placeholders with no in-repo chassis grounding (BMW routine IDs are
  security-sensitive/unpublished per `research/bmw_diag_landscape.md`).
  No new routine IDs ship — none are grounded in-repo; DPF regen,
  throttle/Valvetronic adaptation, steering-angle calibration, EGS
  adaptation reset, and EMF service mode are documented as
  known-missing instead. The Service Functions UI renders an
  `UNVERIFIED` tag and prepends a "routine ID not chassis-validated"
  preamble to the run confirmation; new harness doc
  `docs/validation/service-functions.md` (referenced from
  `CONTRIBUTING.md`) is the label-removal path. A new contract test
  locks every shipped entry to `verified == false` until a harness
  report lands. (v0.8.0 PR #2)

## [0.6.0] - 2026-07-16

### Added
- OBD-II mode 01 PID auto-discovery
  ([`src-tauri/src/protocol/mod.rs`](src-tauri/src/protocol/mod.rs))
  — new `scan_obd2_pids()` helper walks SAE J1979 PID bitmasks
  (`0x00 / 0x20 / 0x40 / 0x60`) to report which standard OBD-II
  PIDs a single ECU actually responds to. Stop-at-first-zero
  bitmask byte keeps the scan bounded; bitmask PIDs that fail
  their own probe are skipped per-block. Wrapped in a new
  Tauri command `list_supported_pids(address)` and surfaced
  on the Vehicle Test tab via a "Scan OBD-II PIDs" button
  that renders the supported set as a grid of monospace
  hex cells. Five new unit tests in `protocol/mod.rs` cover
  the bitmask decoder (MSB-first), the multi-block walk, the
  empty bitmask case, and the "bitmask says yes but data read
  fails" drop-on-mismatch case. See PR #81.
- Real-car injector-time validation harness
  ([`docs/validation/injector-validation.md`](docs/validation/injector-validation.md))
  — checklist for an F/G-series owner to validate the
  `inj_time` channel (DID `0x4363`, target `0x12`) on B58 /
  N55 by comparing against ISTA at three steady-state points
  (idle / cruise / WOT). Mirrors the v0.5.0 PR #72 u8_enum
  harness shape. Doc-only.
- The `inj_time` labels in
  [`community/profiles/b58.toml`](community/profiles/b58.toml)
  and [`community/profiles/n55.toml`](community/profiles/n55.toml)
  now carry the `[needs verification, UDS only]` marker,
  matching the v0.5.0 PR #73 discipline for the example
  enum / fuel-trim DIDs. The DID, decode, and range are
  unchanged — only the label is updated.
- Unknown U8Enum bytes now render as `0xNN ?` in the gauge instead of
  silently disappearing. `live::decode_enum_string_or_unknown` is the
  wider-stance sibling of `decode_enum_string` — `commands::read_live_data`
  uses it so every sample produces a `LiveValue`. Five new unit tests.
  See PR #66.
- `npm run test:js` runs the new `node --test` harness covering
  `src/js/live_format.js` (the pure helpers shared between
  `Gauge.set` and `buildLogCsv`). Eight tests lock down CSV cell
  formatting (enum labels as quoted JSON strings, numeric `toFixed(2)`,
  missing-point handling) and gauge numeric-clamp semantics. Add
  a new helper in `live_format.js`? Add a test alongside it.
  See PR #65.
- Frontend wiring for `LiveValue.text` enum labels (backend in PR #60).
  `Gauge.set(value, label?)` enters text mode when a label is present:
  dial, ticks, and needle are hidden and the label is drawn centred with
  the unit underneath. `pollOnce` and `logTick` pass `v.text` through,
  and `buildLogCsv` emits the label in a quoted CSV cell so a gear-change
  log exports `0.00,"P/N",0.00,"1",...` rather than `0.00,0,0.00,1,...`.
  Numeric gauges and the chart are unchanged for non-enum params.
- Schematics deploy: `ops/beemuu.com.conf` now serves `/static/schematics/`
  from disk (CC0 wiring-diagram SVGs), and `docs/deploy-schematics.md`
  carries the end-to-end rollout runbook. See PR #51.
- v0.4.0 roadmap scope published in `ROADMAP.md` ("Tuner Friendly"
  cycle) with explicit Ready / Needs-research / Deferred split.
- `docs/v0.4.0_first_pr.md` — spec for the v0.4.0 first PR (README
  drift cleanup).
- `u8_enum` decoder + per-parameter enum-map pipeline
  (`src-tauri/src/data/live.rs`, `src-tauri/src/community.rs`,
  `src-tauri/src/commands.rs`). Resolves raw bytes against a
  `HashMap<u8, String>` loaded from TOML and emits the label as
  `LiveValue.text`. Six new unit tests + three TOML-loader tests.
- Example enum DIDs in `community/profiles/b58.toml` and
  `community/profiles/n55.toml`: `gear` (DA0A), `engine_state`
  (4004), `knock_detect` (401F). Marked `[needs verification]`
  pending real-car validation.
- `docs/hardware/enet-cable-pinout.md` — DIY OBD-II → RJ45 wiring
  for the $5 AliExpress BMW ENET cable (F/G-series). Covers the
  pinout (3, 11, 12, 13 ↔ 1, 2, 3, 6), the 100 Ω termination
  resistor, verification steps, and the Rx/Tx-crossed failure mode
  that bites the unwary.
- `docs/hardware/README.md` — index page for the new hardware-docs
  directory.
- Histogram viewer for the Logging tab (`src/js/histogram.js` +
  13 unit tests + modal UI). Operates over the existing
  `LogSession` data; reuses Chart.js bar mode (no new deps).
  Channels whose `LiveValue.text` is set (u8_enum from PR #60)
  are filtered out — no numeric distribution to plot.
- `ServiceFunction` extended to carry `routines: &[ModuleRoutine]`
  instead of a single `(target, routine)` pair
  (`src-tauri/src/data/service_functions.rs`, 8 new unit tests).
  The existing six entries stay byte-identical in shape; the new
  `ModuleRoutine[]` field is the path forward for adding
  chassis-validated EGS / DSC CBS resets without inventing
  routine IDs. The Rust `run_service_function` command takes a
  `module_index: Option<usize>` (defaults to 0 for back-compat);
  the UI now renders one row per (service × module) and sends
  the index on invocation.

### Changed
- README § "What's coming" rewritten so shipped features (Diagnostic
  Story, Community Oracle, DTC Opinions, VPS backend) are labelled
  ✅ shipped and removed from the "coming" list; aspirational items
  (Adaptive Drift Tracker, Tuning Fingerprint Detector) are moved to
  a clearly-labelled "ideas being explored, not on the roadmap"
  subsection. No code change.
- `docs/DECODE_FUNCTIONS.md` § 8 updated with the actual user-facing
  TOML syntax (`enum = { "0" = "P/N", ... }`, quoted decimal byte
  keys) and the `parse_enum_map` rationale.

### Fixed
- N/A

### Security
- N/A

## [0.5.0] — 2026-07-15

The "Ground Truth" release. v0.5.0 closes the loop on the v0.3/v0.4
decoder + UI plumbing by validating the abstractions against real
hardware, surfacing the small tuner-facing features that depend
on real-car evidence, and providing the harness for F/G-series
owners to fill in the remaining `[needs verification]` markers.

### Added

- **Real-car u8_enum validation harness**
  ([`docs/validation/u8_enum-validation.md`](docs/validation/u8_enum-validation.md))
  — checklist for an F/G-series owner with an ENET adapter to
  validate the example enum DIDs (`gear` / `engine_state` /
  `knock_detect`) shipped in v0.4 (PR #60). Three identical-shape
  per-DID tables with pass/fail checkboxes, expected-state
  mappings, and results-submission instructions. Doc-only.
  See PR #72.
- **N55 fuel-trim / adaptation DIDs** in
  [`community/profiles/n55.toml`](community/profiles/n55.toml) —
  long-term fuel trim (`DID 0x1201`) and idle adaptation
  (`DID 0x1202`) on N55 F/G-series DME. Both marked
  `[needs verification]` until an F/G-series owner validates
  them via the same harness pattern as the u8_enum DIDs. The
  DIDs are sourced from the project's own
  [`TECH_SPECS.md`](TECH_SPECS.md) (Adaptation Drift
  Tracker section), not forum threads. Existing `s16_div100`
  decoder covers the percent scaling; no new decoder needed.
  B58 fuel-trim deliberately deferred (no documented source).
  See PR #73.
- **Severity-class styling for enum channels** — pure JS / CSS
  helper `severityClass(text)` in
  [`src/js/live_format.js`](src/js/live_format.js) maps enum-style
  labels to `severity-critical` / `severity-warning` / `""` CSS
  classes. Case-insensitive exact match. The gauge grid and
  the Logging-tab channel list both apply the class so
  `knock_detect`'s "Moderate" or "Severe" states get visible
  amber / red emphasis. 14 unit tests (8 prior + 6 new).
  See PR #74.
- **`v0.5.0_first_pr.md`** — spec doc for the v0.5.0 cycle's
  first PR (the validation harness). Mirrors
  `v0.4.0_first_pr.md`'s shape.

## [0.4.0] — 2026-07-15

The "Tuner Friendly" release. v0.4.0 closes the loop on the v0.3.0
decoder foundation — the one decoder that genuinely didn't ship
(`u8_enum`) is now in, the user-facing docs stop contradicting the
shipped state, and a histogram viewer gives the first client-side
"tuner" affordance on top of the existing Logging tab.

### Added

- **`u8_enum` decoder + per-parameter enum-map pipeline**
  ([`src-tauri/src/data/live.rs`](src-tauri/src/data/live.rs),
  [`src-tauri/src/community.rs`](src-tauri/src/community.rs)) — new
  `Decode::U8Enum` variant + `decode_enum_string(...)` helper maps
  raw bytes to human-readable labels via an inline
  `enum = { "0" = "P/N", ... }` TOML map per parameter (quoted
  decimal byte keys). `LiveValue.text` carries the resolved label
  across the IPC boundary; gauges and CSV export render it
  (PRs #60, #64, #65). Unknown bytes get a `"0xNN ?"` sentinel
  rather than silently dropping the sample (PR #66).
- **Example enum DIDs** in
  [`community/profiles/b58.toml`](community/profiles/b58.toml) and
  [`community/profiles/n55.toml`](community/profiles/n55.toml):
  `gear` (DA0A), `engine_state` (4004), `knock_detect` (401F).
  Marked `[needs verification]` pending real-car validation.
- **Histogram viewer for the Logging tab** (PR #62) — pure
  client-side over the existing `LogSession` data; modal with
  channel + bin-count dropdowns, Chart.js bar mode (no new deps),
  and a stats readout (n / min / max / mean / median / std dev).
  Enum channels are filtered out. 13 unit tests in
  [`src/js/histogram.js`](src/js/histogram.js).
- **`ServiceFunction` multi-module data shape** (PR #67) —
  `ServiceFunction` now carries `routines: &[ModuleRoutine]`
  instead of a single `(target, routine)` pair. The existing six
  entries stay byte-identical in shape; `run_service_function`
  takes `module_index: Option<usize>` (defaults to 0). EGS / DSC
  routine IDs deliberately not invented — wrong IDs can brick NV
  memory; the shape defers to real-car validation. 8 new unit
  tests.
- **DIY ENET cable pinout doc** (PR #61) —
  [`docs/hardware/enet-cable-pinout.md`](docs/hardware/enet-cable-pinout.md)
  covers OBD-II → RJ45 wiring (pins 3/11/12/13 ↔ 1/2/3/6), the
  100 Ω termination resistor, and the Rx/Tx-crossed failure mode
  for the $5 AliExpress F/G-series cable. Plus
  [`docs/hardware/README.md`](docs/hardware/README.md) index.
- **`docs/v0.4.0_first_pr.md`** — written record of why PR #59
  was the v0.4.0 cycle starter (the README / roadmap drift
  cleanup).

### Changed

- README "What's coming" rewritten so shipped features are
  labelled ✅ shipped and aspirational items are clearly labelled
  "ideas being explored, not on the roadmap" (PR #59).
- [`ROADMAP.md`](ROADMAP.md) rewritten with explicit Ready /
  Needs-research / Deferred-to-v0.5.0+ splits per cycle (PR #59).
- [`docs/DECODE_FUNCTIONS.md`](docs/DECODE_FUNCTIONS.md) § 8
  documents the canonical `u8_enum` TOML syntax and the
  `parse_enum_map` rationale.

### Fixed
- N/A

### Security
- N/A

## [0.3.0] — 2026-07-11

The "Community Intelligence" release. v0.3.0 turns the v0.2.0 data layer into
something you can play with: a gamified Hunt game on top of the Parameter
Explorer, an Oracle that surfaces patterns across anonymized community data,
opinionated DTC explainers, and a Story generator that turns a session into a
mechanic's narrative. It also ships the full VPS-hosted backend (admin panel,
DTC bootstrap, hosted dashboard panel) so anyone can stand up their own
read-only deployment.

### Added

**Community Intelligence features**
- **Parameter Hunt** (gamified reverse engineering) — new Hunt tab turns the
  Parameter Explorer into a game. +10 per new responding identifier
  discovered, +50 per unknown byte mapped to a physical value, +100 per
  confirmed freeze-frame schema saved, +500 per contribution merged into a
  release (via the leaderboard file). 11 badges, monthly challenges, a
  global leaderboard, a recent-activity feed, and award toasts. Simulator
  runs log as practice and score 0 points. Offline-first: ledger persists to
  `<home>/beeemuu-exports/hunt_state.json`; leaderboard and challenges ship
  as static community files updated via PR (same pattern as Oracle/Story).
  New files: `src-tauri/src/hunt.rs`, `src/js/hunt.js`, `src/css/hunt.css`,
  `community/hunt/leaderboard.json`, `community/hunt/challenges.json`.
- **Community Oracle** — opt-in pattern matching across anonymized community
  data. "42 other N55 owners saw this exact DTC set — 80% fixed it by
  replacing the HPFP." New module: `src-tauri/src/oracle.rs`,
  `community/oracle/generic.json`, `community/oracle/n55.json`.
- **DTC Opinions** — opinionated explainers attached to specific fault codes
  (when to fix immediately vs. monitor vs. ignore). New module:
  `src-tauri/src/opinions.rs`, `community/opinions/{29E0,2A82,P0171}.toml`.
- **Diagnostic Story** — turns a session snapshot into a mechanic's narrative
  report. New module: `src-tauri/src/story.rs`,
  `community/stories/{generic,n55}.toml`.

**VPS-hosted backend (`backend/`, stdlib-only Python)**
- **Read-only hosted API** — `/api/health`, `/api/landing-content`,
  `/api/stats` for hosted dashboard panels and external landing pages.
- **Admin panel (Phase 1)** — sqlite-backed auth (`backend/db.py`,
  `backend/auth.py`) using `hashlib.scrypt` from the Python standard
  library (zero new pip dependencies, OWASP 2024 parameters with
  `maxmem=128MB` to bypass OpenSSL's 32MB default). Cookie sessions.
- **DTC bootstrap (Phase 2)** — idempotent CLI and ops wrapper
  (`backend/bootstrap.py`, `backend/bootstrap_dtc.py`, `backend/seed.py`,
  `backend/seed_dtcs.py`, `backend/seed_bmw.py`) that seeds generic
  OBD-II SAE J2012 codes + BMW-specific codes from the `community/` TOMLs
  into the backend database. Source registry tracks which DTC came from
  which community file.
- **44-test backend suite** — integration tests for app, auth, bootstrap,
  db, and all three seeders (Python 3.11+, runs on Windows + Linux).
- **Static web fallback server** on `localhost:8765` for local-only preview.
- **Frontend hosted-dashboard panel** (`frontend/`) — admin-facing UI
  served by the backend on the VPS.

**VPS deployment (`ops/`)**
- `ops/beemuu-api.service` — systemd unit (module mode, env-file admin
  password).
- `ops/beemuu.montanablotter.com.conf` — nginx config that serves the
  frontend on `/` and proxies `/api/*` to `beemuu-api`.
- `ops/bootstrap.sh` — first-boot installer.
- `DEPLOY.md` — full deployment guide including the env-file password
  pattern (no secrets in unit files).

**Protocol & data layer**
- **`bmw_diag/` Python core** — extracted as a standalone library so it
  can be used from any Python 3.11+ project without Tauri. New files:
  `bmw_diag/core/constants.py`, `bmw_diag/core/dtc/parser.py`,
  `bmw_diag/core/interfaces/ftdi.py`, `bmw_diag/core/protocols/kwp2000.py`,
  `bmw_diag/core/protocols/uds.py`, `bmw_diag/utils/logger.py`.
- **Per-ECU security unlock state** — `src-tauri/src/protocol/security.rs`
  rewritten to track unlock state per ECU, with NRC-aware UI and retry
  countdown.
- **Chart playback refinements** — session replay now shows fault display
  alongside the scrubber.
- **Freeze-frame schema builder** with TOML persistence
  (`src-tauri/src/data/freeze.rs`, `community/freeze_schemas.toml`).
- **Anonymization helper** (`src-tauri/src/anonymize.rs`) for sharing
  log snippets and DTC sets without leaking VIN.

**Documentation & project infrastructure**
- `README.md` rewrite — leads with what BeeEmUu actually does (independent
  BMW diagnostics), corrects the license badge (GPL-3.0-or-later), and
  links to CONTRIBUTING/COMMUNITY_FRAMEWORK/ROADMAP/CHANGELOG/SECURITY.
- `CONTRIBUTING.md` complete rewrite — data vs. code paths, confidence
  labels, Parameter Explorer workflow, commit style, PR checklist.
- `CONTRIBUTORS.md` updated for v0.2.0 credits.
- `SECURITY.md` policy — how to disclose, what's in scope, threat model.
- `CODE_OF_CONDUCT.md` — Contributor Covenant-style community standards.
- `COMMUNITY_FRAMEWORK.md` — governance commitments (response times, public
  roadmap, no-feature-without-Discussion).
- `TECH_SPECS.md` — byte-level protocol reference.
- `UNIQUE_FEATURES.md` — positioning vs. other BMW diagnostic tools.
- `ROADMAP.md` — v0.3.0 ("Real Car") and v0.4.0 ("Tuner Friendly")
  plans, item-by-item status.
- `docs/DECODE_FUNCTIONS.md` — spec for the v0.3.0 decode-function work.
- `docs/ROADMAP_ISSUES.md` — pre-written roadmap issues for tracking.
- `docs/feature-hosted-dashboard-panel.md` — feature spec.
- `docs/AGENTS_SETUP.md` — guide for setting up Claude Code / Codex /
  OpenCode agents on the repo.

**CI / agents**
- `.github/workflows/build.yml` — split into CI (lint/test) + release
  (tag-triggered) jobs.
- `.github/workflows/release.yml` — Windows release workflow.
- `.github/workflows/codeql.yml` — CodeQL security analysis.
- `.github/workflows/claude*.yml` + `claude-auto-merge.yml` — Claude Code
  GitHub Actions integration (opt-in, doc-only auto-merge per CLAUDE.md
  rule #2).
- `.github/FUNDING.yml` — community funding links.
- `.github/ISSUE_TEMPLATE/did_mapping.md` — standardized form for DID
  contributors.

### Changed
- `package.json` + `src-tauri/Cargo.toml` version bumped to `0.3.0`.
- README version badge updated, link to `RELEASE_NOTES_v0.3.0.md`.
- Engine profile warnings sharpened (`profiles/n52.toml`, `n54.toml`,
  `n55.toml`, `n62.toml`, `b58.toml`): the E-series `local:10` oil-temp
  placeholder is now annotated as part of a structural data desert, with
  a clear pointer to the Parameter Explorer and the BSD-protocol
  alternative on N52.
- `community/dtc_texts.toml` reformatted with consistent source labels and
  confidence tiers.
- `freeze_schemas.toml` annotated as simulator-only.
- `community/profiles.toml` removed redundant entries inlined into
  per-engine files.

### Deprecated
- E-series `local:10` oil-temp placeholder across `profiles/{n52,n54,n55,n62}.toml`.
  No open-source verification exists for any BMW E-series DME KWP2000 local
  identifier table. Use the Parameter Explorer or contribute your own findings.

### Removed
- N/A

### Fixed
- **KWP2000 slow-module timeout** — CIC and other slow modules no longer
  time out on sequential block reads (latency-timer detection in
  `transport/kdcan.rs` per the hardware-not-software rule).
- **ENET/DoIP adapter detection on Windows 11** — broadcast discovery now
  enumerates all active interfaces.
- **README conflict markers** from a prior merge resolved.
- **CI TOML lint truncated** (PR #17) — repair + bump actions + profile
  style fix.
- **`beemuu-api` service post-merge regression** (PR #20) — service now
  runs in module mode with env-file admin password.
- **Hosted dashboard panel** (PRs #23, #26) — frontend now talks to
  production endpoints `/api/stats` + `/api/landing-content` instead of
  the broken `/api/dashboard`.

### Security
- `SECURITY.md` published — coordinated disclosure policy, threat model,
  what's in scope.
- `hashlib.scrypt` for admin password hashing (no bcrypt dependency,
  OWASP 2024 parameters with `maxmem=128MB` to bypass OpenSSL's 32MB
  default).
- Admin password stored only in `EnvironmentFile` referenced by the
  systemd unit, never inlined.

---

## [0.2.0] — 2026-07-06

### Added
- Community DTC fault texts expanded from 7 to ~150 codes (misfire, fuel, VANOS, turbo, lambda, throttle, cooling, sensors, battery, transmission, DSC, body, CAN, HVAC, airbag, immobilizer)
- UDS DID parameters for B58 (F/G-series): oil temp (4506), coolant (411E), IAT (4015), ATF temp (DA12), kickdown (DA1F) — all OBDb-verified
- UDS DID parameters for F-series N55: same 5 verified DIDs + 7 commented DIDs needing new decode functions (`u16_tenths`, `u16_div100`, `s16`, `u8_enum`, etc.)
- Research artifacts: 10 deep-research documents covering DTCs, UDS DIDs, KWP2000 local IDs, freeze frames, cross-verification, and insights
- `docs/open_source_maintenance_guide.md` — playbook for project health
- `docs/forum_post.md` — 4 platform-specific forum post templates
- CI workflow: TOML validation, proprietary data heuristic scan, `cargo fmt`, `cargo clippy`, `cargo test` on Ubuntu + Windows
- Dependabot config for npm, cargo, and GitHub Actions security updates

### Changed
- `CONTRIBUTING.md` complete rewrite with data/code paths, confidence labels, Parameter Explorer workflow, commit style, PR checklist
- `profiles/n52.toml`, `n54.toml`, `n62.toml`: prominent warnings that `local:10` oil temp is unverified and no open-source KWP2000 local ID table exists for E-series
- `profiles/n55.toml`: clarified E-series (KWP2000) vs F-series (UDS) protocol split
- `freeze_schemas.toml`: added warning that schema is simulator-only; no real-world BMW freeze-frame layouts found in open sources
- `.github/workflows/build.yml`: split into CI (lint/test) + release (tag-triggered) jobs

### Deprecated
- `local:10` oil temp placeholder on all E-series profiles (N52, N54, N55, N62) — no open-source verification exists; confirm with Parameter Explorer or use OBD-II PID 0x5C where available

### Fixed
- N/A

### Security
- N/A

---

## Template for next release

```markdown
## [X.Y.Z] — YYYY-MM-DD

### Added
- New features

### Changed
- Behavior changes that are not bug fixes

### Deprecated
- Features marked for removal in a future version

### Removed
- Features removed in this version

### Fixed
- Bug fixes

### Security
- Security vulnerability fixes
```

---

## Release History

<!-- Copy the template above and fill it for each release. -->
<!-- Example: -->

<!--
## [0.2.0] — 2025-01-15

### Added
- Parameter Explorer: byte-mutation heatmap for reverse-engineering unknown DIDs
- SecurityAccess (0x27) seed/key registry with pluggable algorithms
- EGS (0x18) support: read fault memory, live data, and CBS counters
- CSV export with chart playback
- Vehicle info panel: VIN decode, mileage, exportable report

### Changed
- Transport layer refactored for KWP2000, UDS, and ENET/DoIP
- UI theme updated for dark mode consistency

### Fixed
- KWP2000 timeout on slow modules (e.g., CIC)
- ENET adapter detection on Windows 11

## [0.1.0] — 2024-11-01

### Added
- Initial release: module scan, fault memory, live gauges (OBD-II), simulator
- N52, N54, N55, N62, B58 engine profiles
- K+DCAN USB cable support
-->
