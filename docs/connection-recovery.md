# Connection recovery — first implementation slice

The Connect button is disabled while a connect/disconnect request is pending.
The adapter selector stays locked during an active connection. A K+DCAN
connection with no selected port is rejected before invoking the backend.
Failed connections show cable-specific recovery in the First BMW scan guide;
raw errors remain in the status log. A disconnect error clears the local
session but explicitly leaves transport closure unconfirmed.

## Live Gauges freshness

The DID-backed Live Gauges source tracks the timestamp of each successful
numeric or enum reading independently. An explicit parameter error marks that
channel stale immediately; otherwise a channel becomes stale at five seconds.
This is a presentation threshold, not a change to transport timeouts or polling.
The dial shows Stale, Waiting, Stopped or No data instead of presenting a cached
number as current. Stale enum labels are removed from the status line.

Profile changes, connection changes and listener restarts clear cached readings
and peaks. The existing live-data polling path allows one request at a time and
discards responses from an earlier profile/session or a stopped poll cycle.
No automatic reconnection or replay of diagnostic operations is introduced.

## Verification and remaining work

`scripts/test-connection-recovery.cjs` exercises the shipping app shell with a
mocked Tauri boundary: duplicate clicks, failure/retry, missing ports,
disconnect errors, late read responses, canvas stale states and recovery.
Unit tests exercise per-channel age, errors, labels, reset and peak behavior.
This does not validate cable hardware or certify a chassis/ECU combination.

## Second slice — profile gauge grid freshness (2026-11-27)

The profile gauge grid on the Live Data tab (`main.js::pollOnce`) now applies
the same freshness semantics as the DID-backed Live Gauges source. A pure
tracker (`src/js/live_freshness.js`, dual-exported as
`window.beeemuuLiveFreshness`) records the last successful read and the last
explicit per-PID error per channel, plus whether the sweep loop is running.
The gauge cell greys and its freshness line says `waiting for first read`,
`stale — last read N s ago`, `stale — read rejected`, or `polling stopped`
instead of presenting a cached number as current. `stopPolling()` — user
toggle, systemic sweep failure, or disconnect — marks every channel stopped
immediately. Profile changes and connect/disconnect reset the tracker. The
five-second age threshold is a presentation choice, unchanged from the first
slice; transport timeouts and polling are untouched.

The same slice fixed two load-order defects the wiring guard now pins: the
About modal still showed `v0.1.0` and the `ohgeeceee/beeemuu` repo spelling,
and — more seriously — `live_data_panel.js` was never loaded by
`index.html`, so `startPolling()` dereferenced an undefined
`window.beeemuuLiveDataPanel` in the shipping shell while the module's unit
tests passed under `require()`. Loading it exposed a second latent defect: a
top-level `const api` collision with `workspace_state.js` across the shared
classic-script scope, so both `live_data_panel.js` and the new
`live_freshness.js` use the root/factory IIFE pattern. The new
`src/js/test/script_globals.test.cjs` wiring test fails on any
`window.beeemuu*` global `main.js` dereferences that no loaded script
provides, and the previously unrun `scripts/check-script-collisions.cjs`
guard is now a CI step in `test.yml`.

## Review findings — explorer watch and logging paths

- **Parameter explorer watch** (`watchOnce`, 300 ms): stops on the first
  error and the byte heatmap renders accumulated samples with a sample-count
  header — historical by construction, so no freshness gap. Acceptable as-is.
- **Logging** (`logTick`, 250 ms): stops on sweep error; every recorded point
  carries its own timestamp and the recording pauses visibly. Recorded data
  is historical by design, so no freshness gap. Acceptable as-is.

## Polling path inventory (December gate)

Every polling path in the app and its stated freshness story. Paths marked
✓ are enforced by a tracker; the rest are safe or historical by
construction, with the reason named.

| Path | Loop | Freshness story |
| --- | --- | --- |
| Live Gauges, DID-backed source | per-source | ✓ Slice 1: per-channel timestamps, stale at 5 s, explicit error marks stale immediately; dial shows Stale / Waiting / Stopped / No data. |
| Live Gauges, CAN simulator source | 10 Hz tick | Synthetic data — live by construction; no staleness semantics apply. |
| Live Gauges, CAN hardware source | 100 ms poll | Stand-in: the `get_latest_can_frames` command is not implemented yet, so the stream is empty by design. When the Tier B command lands it must adopt the K+DCAN bridge freshness contract below. |
| Live Gauges, K+DCAN CAN bridge source | event-driven + 1 s FPS window | ✓ Bridge `freshness()` drives the same Live / Waiting / Stale / Stopped dial states; `lastFrameAt` is the age signal. |
| Profile gauge grid sweep (`pollOnce`) | user interval | ✓ Slice 2: `live_freshness.js` tracker, same 5 s semantics; `stopPolling()` marks every channel stopped. |
| Parameter explorer watch (`watchOnce`) | 300 ms | Stops on first error; the byte heatmap renders accumulated samples with a sample-count header — historical by construction. |
| Logging (`logTick`) | 250 ms | Stops on sweep error and the pause is visible; every recorded point carries its own timestamp — historical by design. |
| Logging trigger watch (`triggerPoll`) | 1 s | Best-effort: a failed read produces no values, so an errored sweep can never fire the trigger. No channel data is displayed; the status line shows idle / watching / fired. |
| Traffic monitor auto-refresh (`refreshTraffic`) | 1 s opt-in | Renders the latest bus snapshot. On error the last good snapshot stays on screen and the error goes to the status log — named gap: the table has no age indicator; the auto-refresh toggle is the only signal that updates stopped. Acceptable for a monitor; a stale-table age line is candidate polish. |
| SecurityAccess retry countdown (`secCountdown`) | 1 s | Pure UI countdown of the ECU-mandated delay; no channel data involved. |
| Workspace autosave (`workspaceSaveTimer`) | 500 ms debounce | Write path, not a read — no freshness semantics. |

The Rust-side Tester Present keep-alive (3 s, isolated async worker) is
session maintenance, not a UI polling path — listed here so the inventory
is complete. Nothing may stall it.

## Real-cable recovery checklist (bench pass, week of Dec 7)

Gate: reconnect after a cable pull recovers **without an app restart** —
or the failure is documented and surfaced. Fill the Actual column during
the pass; attach a status-log excerpt per row as evidence.

**K+DCAN on E70**

| Step | Expected | Actual |
| --- | --- | --- |
| Verify FTDI latency timer | 1 ms in Device Manager before starting | |
| Connect, start gauge sweep | Channels live within one sweep | |
| Pull USB mid-read | Connect error with K+DCAN recovery hint; gauges mark Stopped; no phantom fresh values | |
| Replug, retry connect | Recovers without app restart | |
| Resume sweep | Fresh readings replace stopped state; Tester Present session re-established or cleanly restarted | |

**ENET on F/G**

| Step | Expected | Actual |
| --- | --- | --- |
| Connect via discovery | Vehicle found via UDP 13400, no hardcoded address | |
| Pull Ethernet mid-read | Connect error with ENET recovery hint; gauges mark Stopped | |
| Replug, retry connect | Discovery re-runs; recovers without app restart | |
| Resume sweep | Fresh readings; no stale cached vehicle address | |

## Remaining work

Adapter health probes now have a design note
([adapter-health-probe.md](adapter-health-probe.md)); probe
implementation (Tier B), automatic reconnect, and the real-cable bench
pass above remain before update 2 closes.
