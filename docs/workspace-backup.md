# Workspace backup and restore

## Purpose

One versioned JSON file carries the records a BeeEmUu installation builds up
over time, so a new machine, a reinstall, or a before/after repair experiment
does not start from an empty workspace. This is update 7 of the approved
sequence in [next-updates.md](next-updates.md).

The feature is deliberately narrower than "back up everything":

| Included | Excluded (and why) |
|---|---|
| Garage vehicles, diagnostic cases, repair comparisons, pending baseline | **Exported log files** in `~/beeemuu-exports/` — they already have their own file workflow and can be much larger than localStorage. |
| CBS timeline, service history, vehicle dossiers | `workspace.json` connection/theme preferences — device-local settings, not vehicle records. |
| Adaptation drift, parameter-hunt findings, cold-start state, triggers, math channels, gauge layout | Marketplace registry cache — rebuildable network state, not user data. |
| Installed plugins and marketplace plugins (including private plugin data) | Saved log sessions are opt-in because they dominate file size. |

The in-app copy states the same boundary. A backup is a plain JSON document the
user can inspect; it is never uploaded.

## Format

```text
{
  format: "beeemuu.workspace.backup",
  version: 1,
  createdAt: "<ISO-8601>",
  appVersion: "<source version that exported it>",
  scope: "local-records",
  records: { "<storage key>": "<raw string as stored>" },
  items:   [{ key, label, group, bytes, summary }],
  integrity: { algorithm: "SHA-256", value: "<hex>" }
}
```

`records` is authoritative. `items` is a human-readable export summary and is
recomputed on import, never trusted. The checksum covers the canonical form of
`records` only — sorted `[key, value]` pairs — so metadata cannot mask a changed
record.

## Restore rules

- **Allowlist only.** A backup may contain only the keys this version knows
  (`CATALOG` in `src/js/workspace_backup.js`) plus keys matching
  `beeemuu-log-session-*`. An unknown key refuses the whole file; the backup
  format is not a general-purpose storage writer.
- **Raw write, no merge.** Each selected value is written back exactly as
  exported. Parsed objects are never merged into a live store, so a crafted
  backup cannot introduce `__proto__`/`constructor` keys into Garage or case
  storage.
- **Preview before write.** Every record is classified as `new`, `identical`,
  or `changed` against current storage. New records are pre-selected; changed
  records are **not**. Replacing a changed local record is an explicit tick or
  an explicit "Replace everything" confirmation.
- **Pre-restore snapshot.** Before the first write, the previous raw values of
  every selected key are stored under `beeemuu.backup.pre-restore.v1`. One
  snapshot is kept; a later restore replaces it.
- **All-or-nothing batch.** Each write is read back and compared. On any
  failure the batch is rolled back to the snapshot and the snapshot key is
  removed, so a failed restore leaves storage as it was.
- **No live-vehicle restore.** The UI refuses a restore while a vehicle session
  is connected. Restart the app after a restore so Garage, cases, repair and
  plugin panels read the restored stores.

## Failure behavior

| Situation | Result |
|---|---|
| Truncated or non-JSON file | Refused with "not valid JSON"; nothing written. |
| Wrong `format` or future `version` | Refused; nothing written. |
| Checksum mismatch | Refused; nothing written. |
| Missing checksum | Preview proceeds with an "integrity was not verified" warning. |
| Unknown record key | Whole file refused. |
| Record larger than 4 MiB, file over 8 MiB, more than 250 records | Refused before preview. |
| Quota failure writing the pre-restore snapshot | Aborted before any restore write. |
| Quota failure or read-back mismatch during restore | Batch rolled back; snapshot removed; error reported. |

Limits: 4 MiB per record, 8 MiB total, 250 records, 40 saved log sessions.

## Verification

`src/js/workspace_backup.test.js` covers the export round trip, checksum
tamper refusal, unknown-key and future-version refusal, plain-string records
(cold-start arming), new/changed/identical previews, selective restore,
pre-restore snapshot contents, write-failure rollback, snapshot-failure abort,
and empty-selection refusal.

`src/js/workspace_backup_boot.js` only wires the panel; the store rules stay in
the pure module so they remain Node-testable. Restoring does not reconnect to a
vehicle and does not claim that saved faults or live values are current.
