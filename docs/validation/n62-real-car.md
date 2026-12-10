# N62 / E70 bench-verification harness — v0.14.3

> **Status:** v0.14.2 slice 1 (PR #175) replaced the unverified
> `local:10` oil-temp placeholder in `community/profiles/n62.toml`
> with the standard OBD-II PID `0x5C` (engine oil temperature,
> `byte - 40 °C`). v0.14.3 slices 1–3 (PRs #185, #186, #187) added
> the three deferred PIDs (`0x5E` fuel rate L/h, `0x5F` engine
> runtime s, `0x62` fuel rate g/s) and the decoders they need.
> Bench verification on the E70 X5 4.8i / N62 is the gating step
> for every new entry. **This doc is the harness for that step.**

## What this is

v0.14.2's N62 profile enrichment shipped **only one new OBD-II PID
(`0x5C`)** instead of the four the cycle plan originally called for
(`0x5C`, `0x5E`, `0x5F`, `0x62`). v0.14.3 (PRs #185 + #186) added the
three decoders the deferred PIDs need (`u16_fiftieths`, `u32_be`,
`u16_half`) and re-enabled the three profile entries with the
`[needs verification, N62/E70 bench]` discipline that the original
plan called for. The historical reason this was a multi-cycle split
is in PR #175's description: the three deferred PIDs each require a
decoder that doesn't yet exist in the catalog — shipping a profile
entry that references a non-existent decoder breaks every consumer
at load time with `unknown decode: X`, so the **decoder-first
discipline is preserved**.

What the profile does ship, and what this doc verifies:

- `0x05` (coolant temp) — already emissions-mandated; the harness
  confirms the encoder is `temp_u8` (byte - 40 °C) on the E70.
- `0x0C` (engine speed) — already emissions-mandated; the harness
  confirms the encoder is `u16_quarter` on the E70.
- `0x0F` (intake air temp) — already emissions-mandated.
- `0x04` (engine load) — already emissions-mandated.
- `0x11` (throttle position) — emissions-mandated. **The
  Valvetronic footnote matters here**: throttle reads high at part
  load because the valve is doing the throttling.
- `0x0B` (manifold pressure) — emissions-mandated.
- `0x0D` (vehicle speed) — emissions-mandated.
- `0x42` (module voltage) — emissions-mandated; the N62 idle-voltage
  heuristic (see "Idle voltage target" in `community/profiles/n62.toml`)
  depends on this reading.
- `0x5C` (engine oil temperature) — **the v0.14.2 new PID**. Standard SAE
  J1979 PID, `byte - 40 °C`. Replaces the unverified `local:10`
  placeholder. Bench verification on the E70 is the gating step.
- `0x5E` (engine fuel rate L/h) — **the v0.14.3 new PID**. Standard SAE
  J1979 PID, `raw × 0.02` (`u16_fiftieths` decoder). Idle on a warm
  N62 should be ~1–2 L/h; wide-open throttle ~50–90 L/h. Same
  bench-verification gate as `0x5C`.
- `0x5F` (engine runtime since start) — **the v0.14.3 new PID**.
  Standard SAE J1979 PID, 4-byte BE seconds (`u32_be` decoder).
  Resets on each ignition cycle; `0xFFFFFFFF` is the overflow
  sentinel. Cold-reading row below is the verification target.
- `0x62` (engine fuel rate g/s) — **the v0.14.3 new PID**. Standard
  SAE J1979 PID, `raw × 0.5` (`u16_half` decoder). The load-bearing
  PID for BSFC (brake-specific fuel consumption) heuristics — divide
  by `rpm × cyl_count` for instantaneous BSFC. Idle on a warm N62
  should be ~1–2 g/s; wide-open throttle ~40–70 g/s. Same
  bench-verification gate as `0x5C` / `0x5E`.

The harness is the report-back loop. You read each profile PID via
the desktop app, compare against a known-good expected value at
key-off / idle / cruise, and file a single issue with the diff.
Everything below is the recipe for doing that.

## What you need

- A real BMW E70 X5 4.8i (N62/BTU, MSV80-family DME, D-CAN @
  500 kbps). E60 545i and E65 750i are mechanically the same DME
  family — they all use the same Bosch ME9.2 firmware; the harness
  is identical for any of them, just change "E70" to "E60" / "E65"
  in your report.
- A K+DCAN cable (INPA-compatible, FTDI-based). The K+DCAN cable
  **cannot** passively listen to raw broadcast frames (its FTDI
  firmware terminates ISO-TP upstream on both D-CAN and K-line), so
  the live-data path goes through the UDS diagnostic services, not
  the CAN broadcast IDs the v0.14.0 harness doc validates. The
  `read_live_data` Tauri command is what reads each `[[profile.param]]`.
- The BeeEmUu desktop app connected to the car.
- A diagnostic session where the ignition is on (engine-off is fine
  for cold values, key-on engine-off is fine for voltage / oil temp
  ambient readings; engine running is required for coolant warm-up,
  oil-temp cruise band, and Valvetronic load/throttle traces).

## Step 1 — wire up

1. Connect the K+DCAN cable to the E70 OBD-II port (pin 6+14 for
   D-CAN). If the DME does not respond after 30 seconds, try the
   K-line fallback on pin 7.
2. Open the BeeEmUu app, click **Connect**, select **`n62`** from
   the profile dropdown.
3. Click the **Live Data** tab. You should see the 13 gauges
   (engine speed, coolant, oil, IAT, load, throttle, MAP, speed,
   voltage, ambient, fuel rate L/h, engine runtime, fuel rate g/s)
   populated within ~1 second.

If any gauge is missing, the corresponding `[[profile.param]]` entry
failed to read — the most likely cause is the DME returning an NRC
(0x11 serviceNotSupported, 0x12 subFunctionNotSupported, 0x14
responseTooLong, 0x31 requestOutOfRange). See Step 5 for the
report-back shape; this is exactly the failure mode the v0.14.2
slice 2 NRC error surface is designed to surface in the log.

## Step 2 — capture the cold readings

With the engine **off** and the ignition **on** (so the DME is
awake but the engine is not running), read each gauge and record
the value:

| PID | OBD-II query | Decoder | Expected at key-on engine-off | Notes |
|---|---|---|---|---|
| Engine speed | `obd:0C` | `u16_quarter` | 0 rpm | Cranking will spike; key-on idle is 0 |
| Coolant temp | `obd:05` | `temp_u8` | ambient (typically 20–30 °C if the car sat overnight) | Critical for the slow-warm-up detection |
| Oil temp | `obd:5C` | `temp_u8` | ambient ± 2 °C | **The new PID** — this is the primary verification target |
| IAT | `obd:0F` | `temp_u8` | ambient | Same ambient as above; if it diverges, the sensor is suspect |
| Engine load | `obd:04` | `percent_a` | 0 % | Engine is not running |
| Throttle | `obd:11` | `percent_a` | 10–20 % (idle, foot off) | Valvetronic idle position; **not** 0 % |
| MAP | `obd:0B` | `u8` | ~100 kPa (atmospheric) at sea level | Drops as altitude rises |
| Vehicle speed | `obd:0D` | `u8` | 0 km/h | Stationary |
| Module voltage | `obd:42` | `u16_milli` | 12.0–12.6 V (battery, alternator not charging) | Alternator is OFF at key-on engine-off |
| Ambient | `obd:46` | `temp_u8` | ambient | Climatronic sensor, not IAT |
| Fuel rate (L/h) | `obd:5E` | `u16_fiftieths` | ~0 L/h (engine off) | **The v0.14.3 new PID**; raw × 0.02 |
| Engine runtime | `obd:5F` | `u32_be` | ~0 s on a cold start (resets each ignition cycle) | **The v0.14.3 new PID**; 4-byte BE seconds; 0xFFFFFFFF = overflow sentinel |
| Fuel rate (g/s) | `obd:62` | `u16_half` | ~0 g/s (engine off) | **The v0.14.3 new PID**; raw × 0.5; idle ~1–2, WOT ~40–70 |

The **critical row is oil temp**. If `0x5C` returns a value within
±2 °C of the IAT reading, the encoder is `temp_u8` and the swap
from the `local:10` placeholder is **confirmed**. If it returns
`-40 °C` (the SAE J1979 sentinel for "unsupported"), the PID is
absent on this DME firmware and the slice 1 enrichment needs a
fallback to `local:10` or a different OBD-II PID. See Step 4.

The **v0.14.3 critical rows are fuel rate (L/h) at idle/WOT and
fuel rate (g/s) at idle/WOT**. If both fuel-rate gauges read ~0
L/h and ~0 g/s on a warm idle (engine running, oil temp ≥ 90 °C,
throttle at idle), the decoders (`u16_fiftieths`, `u16_half`) are
fine but the OBD-II PID is unsupported on this DME firmware and
the entries should be removed. The v0.14.3 backend ships the
support for that path: `protocol::nrc_from_error` parses the
per-PID `(sid, nrc)` pair (PR #187) and the async Tauri command
`remove_profile_pid` (also PR #187) writes the updated TOML
behind a `tauri-plugin-dialog` confirmation. The frontend
consumer of that backend (per-PID dim + one-click-remove UI) is
**slice 3b, still open** — until slice 3b lands, the user has to
edit `community/profiles/n62.toml` by hand to remove a stale
fuel-rate entry. If the fuel-rate gauges read wildly *high*
(> 100 L/h at idle), the decoder scale constant is wrong and
`decode = "u16_fiftieths"` / `decode = "u16_half"` in
`community/profiles/n62.toml` needs to be swapped — see Step 4
for the report shape.

## Step 3 — capture the running readings

Start the engine. Wait 10 minutes for the oil and coolant to reach
operating temperature (or just idle until the coolant stabilises).
Read each gauge and record:

| PID | Expected at idle (warm) | Plausible range | Notes |
|---|---|---|---|
| Engine speed | 700–800 rpm (idle, warm) | 0–6800 rpm | 750 ± 50 is the target |
| Coolant | 88–95 °C (thermostat closed) | -40–150 °C | **Watch the slow warm-up curve** — see N62 instrumentation context |
| Oil temp | 95–110 °C (sustained cruise) | -40–150 °C | **Healthy N62: oil ≥ coolant.** Oil consistently > coolant + 15 °C = clogged oil cooler |
| IAT | ambient + 5–15 °C (under-hood heating) | -40–150 °C | Diverge from coolant = sensor problem |
| Engine load | 15–25 % (idle, warm) | 0–100 % | Valvetronic idle load |
| Throttle | 10–20 % (idle) | 0–100 % | **Valvetronic inverse**: at part throttle, throttle is high, load is low |
| MAP | 30–50 kPa (idle, vacuum) | 0–255 kPa | Lower than atmospheric = vacuum |
| Vehicle speed | 0 km/h | 0–255 km/h | Stationary |
| Module voltage | 13.8–14.4 V (alternator regulating) | 0–65.535 V | **< 13.5 V sustained = failing voltage regulator** |
| Ambient | ambient (steady) | -40–150 °C | Climatronic sensor |
| Fuel rate (L/h) | 1–2 L/h (idle, warm) | 0–100 L/h | **v0.14.3 row**; WOT 50–90 L/h; clamped to 0 if NRC 0x11/0x12 surfaces in the log |
| Engine runtime | monotonic since ignition | 0–4 294 967 295 s | **v0.14.3 row**; if the gauge jumps to `0xFFFFFFFF` and stays, the decoder is fine but the DME hit the overflow sentinel — note the timestamp and continue |
| Fuel rate (g/s) | 1–2 g/s (idle, warm) | 0–100 g/s | **v0.14.3 row**; BSFC numerator — divide by `rpm × 8` (N62 cyl count) for instantaneous BSFC; WOT 40–70 g/s |

If any value is wildly off, the decoder scale or the OBD-II PID
encoding on the DME is non-standard. **The fix is one constant
in `community/profiles/n62.toml`** (the `decode` field for that
PID) — see Step 4 for the report shape.

## Step 4 — file the report

GitHub Issues are **disabled** on this repo (since 2026-10-19), so
reports land one of two ways:

1. **Reply on the community-call thread** — the December 2026 call for
   N52/N54/N62 bench reports (`docs/validation/community-call-2026-12.md`)
   lists where it was posted; reply there with the template below.
2. **Open a PR directly** with an evidence pack —
   `docs/evidence/<family>.json` per `docs/evidence/README.md`. The pack
   IS the report; CI validates it, and the coverage-ledger flip rides
   in the same PR.

The report template:

```markdown
### N62 / E70 bench verification

**Chassis:** E70 X5 4.8i / N62 / ME9.2 (or E60 545i / E65 750i)
**Firmware:** [MSV80 version, e.g. from ISTA — or "unknown"]
**Adapter:** K+DCAN (INPA-compatible, FTDI-based) — latency timer: [_ ms, from Device Manager]
**Profile:** `n62`
**App version:** [from the about panel]

**Cold readings (key-on engine-off, ambient = X °C):**

| PID | Value | Expected |
|---|---|---|
| Engine speed | _ rpm | 0 rpm |
| Coolant | _ °C | ambient |
| Oil temp | _ °C | ambient ± 2 °C |
| IAT | _ °C | ambient |
| ... | ... | ... |
| Fuel rate (L/h) | _ L/h | ~0 L/h (engine off) |
| Engine runtime | _ s | ~0 s on cold start |
| Fuel rate (g/s) | _ g/s | ~0 g/s (engine off) |

**Running readings (idle, 10 min warm-up):**

| PID | Value | Expected |
|---|---|---|
| Engine speed | _ rpm | 700–800 |
| Coolant | _ °C | 88–95 |
| Oil temp | _ °C | 95–110 |
| ... | ... | ... |
| Fuel rate (L/h) | _ L/h | 1–2 (idle), 50–90 (WOT) |
| Engine runtime | _ s | monotonic since ignition (note any 0xFFFFFFFF jumps) |
| Fuel rate (g/s) | _ g/s | 1–2 (idle), 40–70 (WOT) |

**PID(s) that failed to read** (if any): [list, with the NRC the
app surfaced in the log if available]

**N62-instrumentation observations** (any of the four
context-block notes from the profile — slow warm-up, oil-temp
cruise band, Valvetronic load/throttle, idle voltage — that
exhibited the documented failure mode):

**Suggested fix (if obvious):** [the `decode = "..."` value or the
`query = "obd:XX"` value to change in `community/profiles/n62.toml`]
```

## Step 5 — what we will do with the report

A passing report (all 13 gauges within expected ranges; `0x5C` oil
temp matches IAT at key-on and reaches 95–110 °C at idle cruise;
`0x5E` ≈ 1–2 L/h at idle and 50–90 L/h at WOT; `0x5F` is monotonic
since ignition; `0x62` ≈ 1–2 g/s at idle and 40–70 g/s at WOT)
**removes the `[needs verification, N62/E70 bench]` label from all
four v0.14.2/v0.14.3 PIDs (`0x5C`, `0x5E`, `0x5F`, `0x62`) in the
next release cut**. Since the evidence program landed (Nov 2026),
the removal runs through the coverage ledger: the report becomes a
`docs/evidence/` pack, the `docs/evidence/coverage.toml` entries for
those params flip from the named gap to `status = "evidence"` (CI
requires a `pass` record for each), and only then do the markers
come off the profile.

A failing report (oil temp returns `-40 °C`, any of `0x5E` / `0x5F`
/ `0x62` returns an NRC, or the fuel-rate gauges read wildly off)
**reverts the enrichment for that PID only** — the corresponding
`[[profile.param]]` entry is removed (or, for `0x5C`, restored to
the `local:10` placeholder) and marked `[UNVERIFIED placeholder]`
with a comment pointing at the failing report. The harness is
extended with a new Step 2.5 that captures the raw PID request and
response bytes via the **Parameter Explorer**
(`src/js/explorer.js`).

## Cross-references

- v0.14.2 plan: `docs/v0.14.2_plan.md` (slice 3 lines 75–92,
  142–151)
- v0.14.3 plan: `docs/v0.14.3_plan.md` (slice 4 lines 126–131)
- v0.14.3 cycle: this doc's Step 2 / Step 3 / Step 4 / Step 5
  extensions are the harness-doc surface for the three PIDs added
  by slices 1–3 (PRs #185, #186, #187)
- Companion slice: PR #175 (slice 1, `n62.toml` `0x5C` enrichment),
  PR #177 (slice 2, Live Data panel UX polish),
  PR #185 (slice 1, three new decoders), PR #186 (slice 2, three
  new profile entries), PR #187 (slice 3, per-PID NRC + remove UI)
- N62 instrumentation context: `community/profiles/n62.toml`
  header block
- NRC error surface: `src/js/live_data_panel.js::parseNrcError` +
  `src/js/live_data_panel.js::isUnsupportedNrc` (slice 2,
  PR #177); backend per-PID `(sid, nrc)` extraction
  (`protocol::nrc_from_error`) + async `remove_profile_pid`
  Tauri command (slice 3a, PR #187); frontend consumer of both
  (per-PID dim + remove UI in `src/js/main.js::pollOnce` +
  `src/js/live_data_panel.js`) **shipped in v0.14.3 PR #190**.
- v0.14.0 broadcast harness (for users who eventually get an
  OBDLink SX on the same chassis): `docs/validation/can-broadcast.md`
- Decoder spec: `docs/DECODE_FUNCTIONS.md` §10 (`u16_fiftieths`),
  §11 (`u32_be`), §12 (`u16_half`)
