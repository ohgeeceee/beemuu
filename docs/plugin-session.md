# The read-only plugin session

Update 8 of the approved sequence is *read-only plugin integration*: an
installed package completes a consented host read, and denial, revocation and
stop/disable cleanup are verified end to end. This is the document for that
session — what runs, what it refuses, and how it is proven.

## What a session is

`src/js/plugin_session.js` (`window.BeemuuPluginSession`) is created once per
plugin run:

```js
const session = BeemuuPluginSession.createSession({
  manifest,                  // the installed package's manifest
  host,                      // plugin_host.js createHost() instance
  consent: { granted, refused },
  onLiveData: (token, payload) => { /* the app forwards this to the frame */ },
});
```

It owns four things the frame must never own:

1. **The grants.** They are recomputed from the manifest the user installed,
   never from the list the frame claims. A frame that lies about its
   capabilities gets a refusal, not a read.
2. **The audit trail.** `session.audit().lines` is the user-facing log:
   `grant read-dtc (read-only) — allowed`,
   `run read-dtc (read-only) — allowed`,
   `run read-dtc (read-only) — blocked: the user withdrew it`,
   `stop — released 1 subscription`.
3. **The live-data subscriptions.** Each `subscribeLive()` returns an opaque
   token; the app maps it to the worker call id and hands it to the frame.
   Payloads only ever flow app → `onLiveData` → frame. The session never
   invents a snapshot and never posts one itself.
4. **The stop.** `stop()` is idempotent, releases every host subscription it
   handed out and reports what it released.

`session.publish()` is the app asking the host for a snapshot; it is a no-op
once the session is stopped or when the host cannot publish, so a late call
cannot resurrect a dead run.

## The two vocabularies, reconciled

The repo carried two names for the same capability: the shipped runtime
(`plugin_capabilities.js`, `plugin_bridge.js`, `marketplace_runner.js`,
`marketplace_registry.js` and their tests) used **`live-data`**, while the
decision layer (`plugin_capability_bridge.js`) had invented **`subscribe-live`**.
The context validator in `plugin_bridge.js` rejects anything
`plugin_capabilities.js` does not know, so a frame built with `subscribe-live`
threw `Unknown capability` before it ever reached the bridge.

This cycle settled on **`live-data`** — the name the marketplace spec,
`plugin_capability_bridge_plan.md`, the shipped modules and their tests already
used. The decision layer and its tests were renamed to match; there is now one
name per capability.

## The host adapter

`plugin_host.js` exposes positional methods (`readVin()`, `readDtc()`,
`subscribeLive(listener)`); `createRunner()` hands a host function the whole
args array. `hostForCapabilities()` joins the two shapes:

```js
facade[capability] = args => fn.apply(host, Array.isArray(args) ? args : []);
```

Getting this wrong is not loud — the host throws `subscribeLive expects a
function`, the runner catches it and answers `host_unavailable`, and the
plugin simply never receives data. That failure mode is why the adapter is
spelled out here.

## What is refused

- **Writes.** `clear-dtc`, `coding-write`, `ecu-write`, `flash-ecu`,
  `filesystem`, `network` and `ui` are never granted by this path. A write
  method is not carried by the session at all, and asking for one answers
  `unknown_method`.
- **Undeclared reads.** A read the manifest did not declare is refused and the
  message names the missing declaration.
- **A declined capability.** A refusal recorded by the user
  (`reason: "denied_by_user"`) is honoured for the whole session: it is
  excluded from `granted()`, reported by `refused()`, and enforced on every
  call. `revoke()` subtracts a live grant and `restore()` puts it back.

## Where it runs

`marketplace_runner.startPlugin()` builds one session per run and resolves
every worker call through it:

| Worker call | Session path |
|---|---|
| `readVin`, `readDtc` | `session.call(method, [])`; a refusal is replied to with its message rather than dropped |
| `subscribeLive` | `session.subscribeLive()` → token stored against the worker's call id |
| `beemuu:mkt-release` | `session.release(token)` |
| shutdown | `session.stop()` |

`startPlugin()` returns `{ iframe, granted, refused, stop, session, audit }`, so
the UI can read the audit or revoke a capability mid-run without knowing how
the frame works.

## How it is verified

- **`src/js/plugin_session.test.js`** — 11 tests driving a real
  `plugin_host.createHost()`, a real `plugin_bridge.createFrameBridge()` and a
  real plugin context in one vertical: grant, refusal, revocation, undeclared
  method, denial by the user, a lying frame, live-data delivery and release,
  stop and idempotent stop.
- **`src/js/test/plugin_capability_bridge.test.cjs`** — the decision layer's
  own 40 tests, including the renamed capability set.
- **`scripts/test-plugin-session-browser.cjs`** — a real Chromium pass with a
  real sandboxed iframe: a package declaring `read-dtc` reads the host's faults,
  `revoke("read-dtc")` refuses the next read by name, `stop()` removes the frame
  and leaves nothing subscribed, and a package that never declared the read has
  no method to call. Wired into the `plugins-browser` CI job.

## Known limits

- Read-only. No vehicle write path is enabled by this session, by design.
- Live data is push-shaped: the app decides when to publish, and a plugin
  receives snapshots, not a replay of history.
- The session is per run. It does not persist grants across restarts; consent
  is re-derived from the installed manifest each time.
