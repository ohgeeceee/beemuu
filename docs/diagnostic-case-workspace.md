# Diagnostic case workspace

## Purpose

A diagnostic case keeps one vehicle's investigation together across app restarts:
notes, selected fault-memory reads, guided-check progress, and session snapshot
summaries. It supplements My Garage and the snapshot library; it does not replace
either one.

## Storage and privacy

Cases are stored only in webview `localStorage` under `beeemuu.cases.v1`. They
are never uploaded. A case is linked to a Garage vehicle id, not duplicated by
VIN. Removing a vehicle does not silently delete its cases.

The version-1 record is:

```text
{
  version: 1,
  activeByVehicle: { [garageVehicleId]: caseId },
  cases: [{
    id, vehicleId, title, notes, createdAt, updatedAt,
    evidence: [{ id, kind, capturedAt, data }]
  }]
}
```

`kind` is `faults`, `check`, or `snapshot`. Fault captures contain the selected
module and the DTCs actually read from it. Check captures contain the curated
plan and the user's answers, allowing the check to be reopened. Snapshot entries
contain a session summary (source, module/channel/sample counts and capture
time), not another copy of a complete exported log.

Storage is deliberately bounded: 50 cases, 30 evidence entries per case, 10,000
note characters, and 128 KiB of JSON per evidence entry. Oversized or invalid
entries are refused without changing the saved case. A corrupt store is left
untouched: the UI reports it and refuses writes rather than replacing it with an
empty workspace.

## Restore and failure behavior

Selecting a Garage vehicle restores its last selected case. Notes and evidence
are rendered from storage on every open, so closing and reopening the app does
not depend on in-memory state. A saved guided check can be reopened through the
existing walkthrough renderer.

A case does not reconnect to a vehicle, replay a snapshot, or claim that a saved
fault read is current. Snapshot summaries point back to the separate Snapshots
workflow for full evidence. Versioned whole-workspace export, import preview,
and conflict handling belong to the later backup-and-restore update.

## Verification

The pure store tests cover persistence, per-vehicle selection, evidence bounds,
and corrupt-storage preservation. DOM tests drive the real Vehicle Info markup
to create a case, capture evidence, reopen it from a fresh boot, and restore a
guided check.
