# Workspace backup and restore

## Purpose

One versioned JSON file carries the records a BeeEmUu installation builds up
over time, so a new machine, a reinstall, or a before/after repair experiment
does not start from an empty workspace. This is update 7 of the approved
sequence in [next-updates.md](next-updates.md).

The feature is deliberately narrower than "back up everything":

| Included by default | Included only when ticked | Excluded (and why) |
|---|---|---|
| Garage vehicles, diagnostic cases, repair comparisons, pending baseline | `workspace.json` preferences — theme, mode, active tab, connection and profile fields | **Exported log files** in `~/beeemuu-exports/` — they already have their own file workflow and can be much larger than localStorage. |
| CBS timeline, service history, vehicle dossiers | Saved log sessions — they dominate file size | Marketplace registry cache — rebuildable network state, not user data. |
| Adaptation drift, parameter-hunt findings, cold-start state, triggers, math channels, gauge layout, shell preferences (rail state, density) | | Installed and marketplace plugins (with private data) are always included. |

The in-app copy states the same boundary. A backup is a plain JSON document the
user can inspect; it is never uploaded.

## Format

Format version 2:

```text
{
  format: "beeemuu.workspace.backup",
  version: 2,
  createdAt: "<ISO-8601>",
  appVersion: "<source version that exported it>",
  scope: "local-records" | "local-records+preferences",
  records: { "<storage key>": "<raw string as stored>" },
  files:   { "workspace.json": "<raw preference text>" },
  items:   [{ key, label, group, bytes, summary }],
  integrity: { algorithm: "SHA-256", value: "<hex>" }
}
```

`records` and `files` are authoritative. `items` is a human-readable export
summary and is recomputed on import, never trusted. The checksum covers the
canonical form of both maps — sorted `[key, value]` and `[name, content]` pairs —
so metadata cannot mask a changed record.

Version 1 backups (records only, checksum over records) remain readable. A
version 1 file that carries `files` is refused as malformed rather than guessed
at.

## Restore rules

- **Opt-in preferences.** `workspace.json` is exported only when the user ticks
  the preference checkbox, and previewed as a separate "Preferences" row.
  Restoring it writes the same file the app already owns.
- **Allowlist only.** A backup may contain only the keys this version knows
  (`CATALOG` in `src/js/workspace_backup.js`), keys matching
  `beeemuu-log-session-*`, and the single filename `workspace.json`. Anything
  else refuses the whole file; the format is not a general-purpose storage or
  filesystem writer.
- **Raw write, no merge.** Each selected value is written back exactly as
  exported. Parsed objects are never merged into live state, so a crafted
  backup cannot introduce `__proto__`/`constructor` keys into Garage or case
  storage.
- **Preview before write.** Every record is `new`, `identical`, or `changed`
  against current storage. Preference files are compared against the current
  file when the desktop shell can read it; otherwise the row is `Not checked`
  and cannot be selected.
- **Pre-restore snapshot.** Before the first write, the previous values of
  every selected record and preference file are stored under
  `beeemuu.backup.pre-restore.v1`. One snapshot is kept; a later restore
  replaces it.
- **Undo.** After a successful restore the panel offers "Undo last restore",
  which puts back the snapshot and then clears it. Undo is verified and rolls
  back on failure. A preference file that did not exist before the restore is
  written empty when undone, because the export command cannot delete files.
- **All-or-nothing.** Every record write is read back, and a preference file is
  read back when the desktop bridge is available. On any failure both records
  and files are restored to their previous values and the snapshot is removed.
- **No live-vehicle restore.** The UI refuses restore and undo while a vehicle
  session is connected. Restart the app after either operation so Garage,
  cases, repair and plugin panels read the restored stores.

## Failure behavior

| Situation | Result |
|---|---|
| Truncated or non-JSON file | Refused with "not valid JSON"; nothing written. |
| Wrong `format` or future `version` | Refused; nothing written. |
| Checksum mismatch (records or preferences) | Refused; nothing written. |
| Missing checksum | Preview proceeds with an "integrity was not verified" warning. |
| Unknown record key or preference filename | Whole file refused. |
| Record over 4 MiB, preference file over 256 KiB, bundle over 8 MiB, over 250 records, over 40 sessions | Refused before preview. |
| Quota failure writing the pre-restore snapshot | Aborted before any restore write. |
| Quota failure, file-write failure, or read-back mismatch | Batch rolled back, snapshot removed, error reported. |
| Undo without a snapshot, corrupt snapshot, or unknown key | Refused; snapshot left untouched. |

## Verification

- `src/js/workspace_backup.test.js` — 16 store-level tests: export round trip,
  v2 checksum over records + files, v1 compatibility, preference opt-in,
  unknown/malformed/oversized file refusal, new/changed/identical/unknown
  previews, selective restore, file snapshot, write-failure rollback, undo, and
  corrupt-snapshot refusal.
- `src/js/workspace_backup_boot.test.js` — 6 jsdom tests driving the real panel:
  export, preference export, selective restore, connected refusal,
  tampered-file refusal, and preference preview plus undo.
- `scripts/test-workspace-backup.cjs` — Playwright pass over the real page with
  a stubbed Tauri boundary: export with preferences, preview a divergent local
  workspace, restore both items, then undo both. Wired into CI as the
  `workspace-backup-browser` job.

`src/js/workspace_backup_boot.js` only wires the panel; the store rules stay in
the pure module so they remain Node-testable. Restoring does not reconnect to a
vehicle and does not claim that saved faults or live values are current.
