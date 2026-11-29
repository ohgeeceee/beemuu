# Evidence packs

Real-car CAN broadcast validation packs for the v0.22 evidence program.

Each pack is a JSON file recording one or more CAN frames captured from a
real vehicle, paired with the expected decoded values. These packs
serve two purposes:

1. **Decoder verification**: confirm that the byte-level math in
   `src/js/can_decoders.js` and `src-tauri/src/transport/sim.rs`
   produces the same numbers a real car does.
2. **Regression guard**: prevent future refactors from silently
   changing a decoder's scale or offset.

## File naming

One file per engine family, matching the community profile filename:

```
docs/evidence/<family>.example.json
```

Examples: `b58.example.json`, `n55.example.json`, `n52.example.json`,
`e-series.example.json`.

## Trace format

See `schema.json` for the formal schema. Each trace is a JSON array of
frame records:

```json
[
  {
    "id": "0x0AA",
    "data": [11, 176, 0, 0, 0, 0, 128, 0],
    "expected": { "rpm": 748.0, "throttle": 50.2 },
    "source": "real-car capture via K+DCAN cable on E90 335i (N54)",
    "captured_at": "2026-09-05T14:30:00Z"
  }
]
```

Fields:
- `id` — CAN arbitration ID as a hex string (e.g. `"0x0AA"`)
- `data` — 8-byte payload array (0-255 per byte)
- `expected` — decoded values the decoder MUST produce for this frame
- `source` — provenance: vehicle, cable, tool used
- `captured_at` — ISO 8601 timestamp

## How to contribute a pack

1. Connect to a real car with a K+DCAN or ENET cable.
2. Use the Parameter Explorer or a CAN sniffer to capture raw frames.
3. Verify the expected decoded values match what ISTA, INPA, or a
   known-good tool shows for the same vehicle.
4. Submit a PR with the JSON file. Include the vehicle VIN (or WMI +
   last 6 if privacy is a concern), the cable type, and any notes
   about the capture conditions (engine warm/cold, idle/load, etc.).

## Coverage ledger

`coverage.toml` is the Update-3 wiring for the profile
`[needs verification]` markers. Every marker in
`community/profiles/*.toml` maps to exactly one `[[entry]]` — either an
evidence record (`status = "evidence"`, pointing at a pack in this
directory) or a named gap (`status = "gap"`, referencing a
`[gap.<name>]` table whose `closes_when` says exactly what capture
retires it). `backend/tests/test_evidence_coverage.py` enforces the
mapping in CI both ways: a marker without an entry fails, and an entry
whose marker disappears fails, so the ledger cannot silently rot.

Today every entry is a named gap — no profile DID has a real-car
capture yet (`n55.example.json` is a simulator baseline for the CAN
broadcast decoders, adjacent but not DID validation). To close a gap:
land the capture, flip the entry to `status = "evidence"`, and only
then remove the marker from the profile label. The coverage guard
enforces the promotion discipline: an evidence entry must point at a
pack holding a `result = "pass"` record for that exact parameter —
a fail or inconclusive capture keeps the marker on, and profile-level
(`*`) markers are never promoted by a single pack.

## UDS DID packs

CAN broadcast packs (above) validate the decoders; UDS packs validate
the polled parameters that carry the `[needs verification]` markers.
One file per engine family: `docs/evidence/<family>.uds.json`, an array
of DID read records per `schema-uds.json`:

```json
[
  {
    "profile": "b58",
    "param": "hpfp_rail",
    "did": "0x44F0",
    "decode": "u16_tenths",
    "request": "22 44 F0",
    "response": [98, 68, 240, 4, 76],
    "expected": { "value": 110.0, "unit": "bar" },
    "result": "pass",
    "vehicle": { "chassis": "G20", "engine": "B58" },
    "firmware": { "sw": "08.14", "integration_level": "F020-21-03-500" },
    "adapter": { "kind": "enet" },
    "source": "real-car capture via ENET, cross-checked against ISTA",
    "captured_at": "2026-12-14T10:30:00Z"
  }
]
```

Every record identifies chassis, firmware, adapter, parameter, units
and result — the update-3 identity contract. `did` and `decode` must
match the profile's own claims; `response` is the full raw positive
response including the `0x62` service byte and DID echo. A DID the car
refuses is evidence too: record the `nrc` with `result = "fail"` — it
keeps the marker on with proof instead of silence.
`scripts/validate_evidence_packs.py` checks all of this, cross-references
each record against the profile it claims, and runs in CI via
`backend/tests/test_evidence_packs.py`.

## Security

Evidence packs are read-only reference data. They are never executed
and never sent to any server — they live in-repo only. The desktop
app reads them via `src-tauri/src/community.rs` for validation
reporting, but no pack is auto-downloaded.
