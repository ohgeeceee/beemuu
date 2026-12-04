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
