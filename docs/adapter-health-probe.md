# Adapter health probe — design note

Update 2 close-out deliverable (2026-11-28), pre-implementation record.
Status: **design only** — implementation of the probe commands is Tier B
(transport-adjacent) and waits for a human merge; the report shape and UI
wiring are Tier A.

## Problem

A failed connect today surfaces as a raw transport error plus the
cable-specific recovery guide. The most common real-world failures are
adapter-side, not vehicle-side — unplugged cable, dropped USB port, FTDI
latency timer drifted off 1 ms, ENET link down — but nothing in the app
distinguishes them, so every failure reads like "the car didn't answer".

## Goals

- A read-only probe that runs **pre-flight** (on demand) and
  **post-failure** (automatically), returning a structured report.
- Map the common failure classes to specific, actionable hints.
- Preserve the hardware invariants: the FTDI VCP latency timer stays
  1 ms (detect and alert, never inflate software timeouts and never
  auto-fix the setting), and no vehicle IP is ever hardcoded
  (F/G-series discovery stays UDP broadcast on port 13400).

## Non-goals

- Automatic reconnect — tracked separately in update 2's remaining work.
- Changing driver or OS settings on the user's behalf.
- Any write to an ECU. The probe never opens a diagnostic session.

## K+DCAN (FTDI) probe

1. **Port presence** — the selected COM port still enumerates. A vanished
   port between selection and connect means unplug or USB drop.
2. **FTDI identity** — device reports the FTDI VID/PID family
   (0403/6001). Clone-chip cables work but behave differently under
   timing pressure; the report names what was found, no judgement.
3. **Latency timer** — the FTDI VCP latency setting, read from the
   OS's own record (Windows: the FTDI driver's per-device registry
   parameters; macOS/Linux: driver default, reported as such). Alert
   when it is not 1 ms — sequential block reads depend on it.
4. **Open/close sanity** — open the port at the configured line
   settings and release it. No vehicle traffic.

Report shape:

```json
{
  "adapter": "kdcan",
  "port": "COM4",
  "ftdi_present": true,
  "latency_timer_ms": 1,
  "port_open_ok": true,
  "hints": []
}
```

## ENET/DoIP probe

1. **Interface check** — a local NIC with link and an IPv4 address in
   the vehicle segment (typically APIPA 169.254.0.0/16).
2. **Discovery** — run the existing UDP broadcast discovery on port
   13400 with a short timeout. Report each vehicle announcement
   (address, logical address, round-trip time). Silence after a
   verified-good link is itself the finding.

Report shape:

```json
{
  "adapter": "enet",
  "interface": "192.168.x.x / 169.254.x.x",
  "discovery_responses": [
    { "address": "169.254.30.12", "logical_address": "0x1001", "rtt_ms": 3 }
  ],
  "hints": []
}
```

## Failure taxonomy → hint mapping

| Finding | Hint |
| --- | --- |
| COM port vanished | Cable unplugged or USB port dropped — reseat and retry. |
| Latency timer ≠ 1 ms | Set it to 1 ms: Device Manager → USB Serial Port → Port Settings → Advanced. Reads will time out otherwise. |
| Non-FTDI chip | Clone chipset — works for most reads; expect timing flakiness under load. |
| ENET: no link / no vehicle-segment address | Cable or port — the car side can't be reached at all yet. |
| ENET: link good, zero discovery responses | Ignition state or vehicle asleep — cycle ignition, retry. |
| Discovery answers, activation fails | Vehicle-side — check the battery maintainer before deeper diagnosis. |

## UI surface

- Optional "Check adapter" affordance on the connection panel; result
  renders inline, next to the selector.
- On connect failure the probe runs automatically and its top hint is
  appended to the existing cable-specific recovery text in the First
  BMW scan guide. Raw errors stay in the status log, unchanged.

## Relationship to existing workers

The Rust-side Tester Present keep-alive (3 s, isolated async worker) is
a session maintenance loop, not a probe — the probe must not reuse or
stall it. Probe commands are one-shot, read-only, and time-boxed.
