# Next ten updates

Proposed sequence approved for development on 2026-10-19. Each cycle should
produce a focused PR with relevant regression checks and accurate limitations.
Version assignment and release publication are separate maintainer decisions.
The calendar-time sequencing of these updates lives in
[product_calendar.md](product_calendar.md).

| Order | Update | Acceptance target | Dependencies / review |
|---|---|---|---|
| 1 | Establish the v5 baseline | Reconcile release claims, feature status, plugin boundaries and installer availability. | Documentation; Tier A. |
| 2 | Connection health and recovery | Explain connection failures, prevent duplicate connection attempts and distinguish stale readings. | Extend existing UI; transport/command changes require Tier B review. |
| 3 | Hardware validation and coverage | Evidence records identify chassis, firmware, adapter, parameter, units and result; unverified coverage stays explicit. | Vehicle/capture access; data/UI Tier A, protocol changes Tier B. |
| 4 | Diagnostic case workspace | Resume a vehicle investigation with faults, checks, snapshots and notes. | Existing Garage/snapshot tools; storage design first. |
| 5 | Explain analysis results | Trace results to sessions, channels, time windows and missing evidence. | Existing v3/v4 engines; Tier A. |
| 6 | Repeatable repair verification | Compare before/after evidence and expose mismatched operating conditions. | Existing repair verification; Tier A where no command changes are needed. |
| 7 | Backup and restore | Versioned workspace export, restore preview and conflict handling; invalid imports preserve records. | Inventory storage surfaces; native command changes Tier B. |
| 8 | Read-only plugin integration | Installed sample plugin completes a consented host read; denial, revocation and stop/disable cleanup tested end to end. | Audit existing runtime and bridge; Tier B if Rust boundary changes. |
| 9 | Publisher trust | Verify signatures, reject tampering and review changed publisher keys or permissions. | Author-key threat model; Rust verification Tier B. |
| 10 | Evidence-backed contributions | Templates and fixtures make data and plugin submissions reproducible and traceable. | Existing PR/registry review flow; deployment remains separate. |

Hardware evidence collection for update 3 can run alongside application work.
Do not label a cycle complete until its acceptance target is verified. Use
[feature status](feature-status.md) to avoid rebuilding existing modules.

## Development progress

- Update 1: baseline documentation merged in PR #374.
- Update 2: first connection-recovery slice documented in
  [connection-recovery.md](connection-recovery.md). The second slice
  (2026-11-27, same document) brought the profile gauge grid to the same
  freshness semantics, fixed the About modal metadata, fixed the unloaded
  `live_data_panel.js` script tag plus the latent top-level collision it had
  been masking, and pinned both with a `window.*` wiring test and the
  script-collision guard in CI. Adapter health probes have a design note
  (2026-11-28, [adapter-health-probe.md](adapter-health-probe.md)) and the
  real-cable bench checklist is staged in
  [connection-recovery.md](connection-recovery.md), which now also states
  the freshness story of all eleven UI polling paths. Remaining before the
  cycle closes: probe implementation (Tier B), automatic reconnect, and
  the bench pass itself.
- Update 3: the UDS evidence schema, validator, CI guard, and coverage ledger
  have landed (`docs/evidence/`). Real-car captures and validation packs remain
  outstanding; no unverified profile coverage has been promoted.
- Update 4: the local diagnostic case workspace is implemented under Vehicle
  Info. Versioned Garage-linked cases restore notes, selected fault reads,
  guided checks, and session summaries after restart. Storage is bounded and
  corrupt or future-version records are preserved rather than overwritten. See
  [diagnostic-case-workspace.md](diagnostic-case-workspace.md).
- Update 5: v3/v4 diagnostic analysis panels now expose a shared Evidence and
  limitations view. It identifies replay versus current recordings, source
  records, channels, sample ranges, rejected rows, and missing evidence. It
  explicitly states when capture-time freshness was not retained.
- Update 6: repair comparisons save fresh live values with each scan and report
  matched, mismatched, partial, or insufficient operating-condition evidence.
  Cold/warm coolant mismatches and incompatible units are visible warnings;
  the result remains an evidence comparison, never a repair verdict.
- Update 7 (2026-12-03): a versioned workspace backup format exports Garage,
  cases, repair evidence, service history, investigation stores, gauge layout
  and installed plugins into one JSON file. Format v2 adds `workspace.json`
  preferences as an explicit opt-in. Import verifies a SHA-256 checksum, refuses
  unknown keys/files and future versions, previews each item as
  new/changed/identical/not-checked, defaults changed items to keep-local,
  writes a pre-restore snapshot, and rolls the whole batch back on failure.
  A verified undo restores the snapshot. See
  [workspace-backup.md](workspace-backup.md). Verified by 16 store tests, 6
  jsdom panel tests, and a Playwright pass wired into CI.
- Update 8 (2026-12-10): one read-only session per plugin run resolves every
  worker call — `readVin`/`readDtc` through `session.call`,
  `subscribeLive` through a session token, release and shutdown through
  `session.release` / `session.stop`. Grants are re-derived from the installed
  manifest, so a frame that lies about its capabilities is refused; a refusal
  the user recorded stays refused for the whole run. The decision layer's
  `subscribe-live` was renamed to `live-data` to match the shipped runtime, the
  positional-vs-args host adapter was fixed (it had made `subscribeLive` answer
  `host_unavailable` silently), and the audit view now renders the stop event.
  Verified by 11 vertical tests (real host, real frame bridge, real context), a
  real-Chromium iframe pass (`scripts/test-plugin-session-browser.cjs`, wired
  into the `plugins-browser` CI job) and the decision layer's own 40 tests. See
  [plugin-session.md](plugin-session.md).
- Update 9 (2026-12-10): every install/update now shows what changed about
  trust before replacing anything — a renamed publisher, a newly requested
  capability, dropped official status, a downgrade, a same-version re-package or
  a moved download host are review items; a different package id is refused.
  `marketplace_trust.js` compares the installed record with the registry entry
  and names capabilities without classifying them, so the grant table remains
  the single authority. Update-all skips refused entries and counts only the
  accepted ones. Installs now record `downloadUrl` so a moved host is visible
  next time. Verified by 17 model tests, 2 consent tests in the real jsdom UI,
  and a store round-trip guard. Per-plugin author signatures remain
  unimplemented; see [plugin-trust.md](plugin-trust.md).
- Update 10 (2026-12-10): contributions now carry their own evidence.
  `templates/contribution/{plugin,data}` are complete, CI-validated submissions;
  `scripts/validate-contribution.cjs` refuses unknown keys, a missing reproduce
  command, a short `sourceCommit`, a capture whose bytes no longer match its
  recorded digest, a path that escapes the submission, a `plugin.json` that
  disagrees with the record, an unknown capability (checked against
  `plugin_capabilities.js`) and a data payload with a stale digest. The
  pull-request template asks for the contract, the `js` CI job validates both
  templates, and 17 tests prove each refusal. See
  [contributions.md](contributions.md).

All ten updates now have their submission-side machinery. Still open, and
stated as such: update 2's adapter health probe and automatic reconnect (Tier B,
needs a real cable), and update 3's real-car captures and bench pass — no
unverified profile coverage has been promoted.

Follow-up baseline finding: resolved 2026-11-27 — the About modal in
`src/index.html` now shows the current version and the correct
`ohgeeceee/beemuu` repository spelling.

GitHub Issues is disabled in this repository as of 2026-10-19, so this document
and focused PRs carry the development status instead of a separate issue tracker.
