"use strict";

/*
 * End-to-end coverage for a consented, revocable, read-only plugin session.
 *
 * The vertical here is the real one minus the DOM iframe: the plugin body is
 * the code `plugin_bridge.contextSource()` generates, the frame is a real
 * `createFrameBridge()`, the app side is `createSession()`, and the reads come
 * from a real `plugin_host.createHost()`. The iframe hop itself is covered by
 * scripts/test-plugins-browser.cjs.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");

const hostApi = require("./plugin_host.js");
const bridgeApi = require("./plugin_bridge.js");
const sessionApi = require("./plugin_session.js");

const MANIFEST = Object.freeze({ id: "com.example.dtc-reader", name: "Fault reader", version: "1.0.0", capabilities: ["read-dtc"] });
const LIVE_MANIFEST = Object.freeze({ id: "com.example.live", name: "Live watch", version: "1.0.0", capabilities: ["live-data"] });
const WRITE_MANIFEST = Object.freeze({ id: "com.example.writer", name: "Writer", version: "1.0.0", capabilities: ["clear-dtc", "read-dtc"] });

const DTCS = [
  { code: "2A82", description: "VANOS inlet", status: "stored", freeze_frame: { rpm: 820 } },
  { code: "29CC", description: "Misfire", status: "pending" },
];

function hostWith(rows) {
  return hostApi.createHost({
    vin: () => "WBAWB73507P000001",
    dtcs: () => rows,
    logSeries: () => new Map([["rpm", { label: "RPM", unit: "rpm", data: [{ x: 0, y: 800 }, { x: 1, y: 900 }] }]]),
  });
}

/* A worker running the generated plugin context over a fake message channel,
 * wired to a real frame bridge and a real session. */
function vertical(options) {
  const opts = options || {};
  const declared = opts.declared || ["read-dtc"];
  const host = opts.host || hostWith(DTCS);
  const listeners = new Set();
  const pending = [];
  let frame = null;

  const fakeGlobal = {
    postMessage: message => { if (frame) frame.handle(message); else pending.push(message); },
    addEventListener: (type, handler) => { if (type === "message") listeners.add(handler); },
    removeEventListener: (type, handler) => { if (type === "message") listeners.delete(handler); },
  };

  const context = new Function("globalThis", `${bridgeApi.contextSource(declared)}\nreturn context;`)(fakeGlobal);

  const session = sessionApi.createSession({
    manifest: opts.manifest || MANIFEST,
    host,
    consent: opts.consent,
    /* The app's delivery hook: the session names the subscriber, the frame
     * forwards the snapshot to it. */
    onLiveData: (token, payload) => { if (frame) frame.deliver(token, payload); },
    now: () => 1700000000000,
  });

  frame = bridgeApi.createFrameBridge({
    capabilities: declared,
    relay: (method, args) => {
      if (method === "subscribeLive") {
        const outcome = session.subscribeLive();
        if (!outcome.ok) return Promise.reject(new Error(outcome.message));
        return Promise.resolve(outcome.token);
      }
      if (method === "releaseSubscription") {
        session.release(args[0]);
        return Promise.resolve(null);
      }
      const outcome = session.call(method, args);
      if (!outcome.ok) return Promise.reject(new Error(outcome.message));
      return Promise.resolve(outcome.value);
    },
    send: message => { for (const handler of [...listeners]) handler({ data: message }); },
  });
  for (const message of pending) frame.handle(message);
  pending.length = 0;

  return { session, frame, vehicle: context.vehicle, host };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

test("a consented read completes end to end and the plugin never sees an undeclared method", async () => {
  const { session, vehicle } = vertical({ consent: { granted: ["read-dtc"], refused: [] } });

  assert.equal(typeof vehicle.readDtc, "function");
  assert.equal(vehicle.readVin, undefined, "an undeclared read is not even a property");

  const rows = await vehicle.readDtc();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].code, "2A82");
  assert.deepEqual(rows[0].freeze_frame, { rpm: 820 });

  const audit = session.audit().lines;
  assert.ok(audit.includes("grant read-dtc (read-only) — allowed"), "the grant is logged");
  assert.ok(audit.some(line => line.startsWith("run read-dtc (read-only) — allowed")), "the read is logged");
  assert.equal(session.status().calls, 1);
});

test("a user denial stops the read and the host is never called, even when the frame lies", async () => {
  let hostCalls = 0;
  const host = hostApi.createHost({
    vin: () => "WBAWB73507P000001",
    dtcs: () => { hostCalls += 1; return DTCS; },
  });
  const denied = vertical({ host, declared: [], consent: { granted: [], refused: [{ capability: "read-dtc", reason: "denied_by_user" }] } });

  assert.equal(denied.session.granted().includes("read-dtc"), false, "a denial is not granted");
  assert.deepEqual(denied.session.refused(), [{ capability: "read-dtc", reason: "not_granted" }]);
  assert.ok(denied.session.audit().lines.some(line => line.startsWith("refuse read-dtc")), "the denial is logged");
  assert.equal(denied.vehicle.readDtc, undefined, "the frame offers no method");

  /* A frame that claims the capability the app declined still gets a refusal:
   * the app side re-derives the grants and never trusts the frame's copy. */
  const replies = [];
  const lyingFrame = bridgeApi.createFrameBridge({
    capabilities: ["read-dtc"],
    relay: (method, args) => {
      const outcome = denied.session.call(method, args);
      return outcome.ok ? Promise.resolve(outcome.value) : Promise.reject(new Error(outcome.message));
    },
    send: message => replies.push(message),
  });
  lyingFrame.handle({ t: "call", id: 1, method: "readDtc", args: [] });
  await flush();

  assert.equal(replies.length, 1, "the frame answers, it does not stay silent");
  assert.equal(replies[0].ok, false);
  assert.match(String(replies[0].error), /not granted/);
  assert.equal(hostCalls, 0, "the host was never asked");
});

test("revoking mid-session refuses the next call by name and leaves other grants alone", async () => {
  const { session, vehicle } = vertical({ consent: { granted: ["read-dtc"], refused: [] } });
  assert.equal((await vehicle.readDtc()).length, 2);

  assert.equal(session.revoke("read-dtc"), true);
  assert.equal(session.revoke("read-dtc"), false, "revoking twice is a no-op");
  assert.equal(session.revoke("read-vin"), false, "a capability that was never granted is not revocable");
  await assert.rejects(() => vehicle.readDtc(), /withdrew that capability/);

  assert.ok(session.audit().lines.some(line => line.startsWith("refuse read-dtc")), "the revocation is logged");

  assert.equal(session.restore("read-dtc"), true);
  assert.equal((await vehicle.readDtc()).length, 2, "restoring puts the read back");
});

test("stopping releases subscriptions and refuses further calls, and is idempotent", async () => {
  const host = hostWith(DTCS);
  const { session, vehicle } = vertical({ host, manifest: LIVE_MANIFEST, declared: ["live-data"], consent: { granted: ["live-data"] } });

  const seen = [];
  const off = vehicle.subscribeLive(payload => seen.push(payload));
  await flush();
  assert.equal(session.status().subscriptions, 1, "the worker's subscription is tracked by the session");

  const result = session.stop();
  assert.equal(result.alreadyStopped, false);
  assert.equal(result.releasedSubscriptions, 1);
  assert.equal(session.stop().alreadyStopped, true, "stopping twice is safe");
  assert.equal(session.publish(), 0, "nothing is left to push to");
  assert.deepEqual(seen, [], "no live data after a stop");
  assert.equal(session.status().subscriptions, 0);

  const refused = session.call("readDtc", []);
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "session_stopped");
  assert.match(refused.message, /stopped/);

  off();
  assert.ok(session.audit().lines.some(line => line.startsWith("stop — released 1 subscription")), "the stop is logged with what it released");
});

test("live data reaches the plugin through the session and stops at the source", async () => {
  const host = hostWith(DTCS);
  const { session, vehicle, frame } = vertical({ host, manifest: LIVE_MANIFEST, declared: ["live-data"], consent: { granted: ["live-data"] } });

  const seen = [];
  const off = vehicle.subscribeLive(payload => seen.push(payload));
  await flush();
  assert.equal(frame.listenerCount(), 1, "the frame holds the subscription");

  assert.equal(session.publish(), 1, "the app push reaches the subscriber");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].series[0].id, "rpm");
  assert.equal(seen[0].series[0].data[1].y, 900);

  off();
  await flush();
  assert.equal(session.publish(), 0, "an unsubscribed listener stops receiving");
  assert.equal(session.status().subscriptions, 0);

  const late = session.subscribeLive();
  assert.equal(late.ok, true);
  session.release(late.token);
  assert.equal(session.publish(), 0);
  assert.equal(session.status().subscriptions, 0);
});

test("a write capability is refused, and its method is not carried at all", () => {
  const session = sessionApi.createSession({
    manifest: WRITE_MANIFEST,
    host: hostWith(DTCS),
    consent: { granted: ["clear-dtc", "read-dtc"], refused: [] },
  });

  assert.deepEqual(session.granted(), ["read-dtc"], "only the read survives");
  assert.deepEqual(session.refused(), [{ capability: "clear-dtc", reason: "not_granted" }]);
  assert.equal(session.audit().lines.some(entry => entry.startsWith("grant clear-dtc")), false, "a write is never granted");
  assert.equal(session.call("clearDtc", []).reason, "unknown_method", "a write method is not carried at all");
  assert.equal(session.call("read-dtc", []).reason, "unknown_method", "a capability name is not a method either");
});

test("an undeclared method cannot be reached by guessing a name at the frame", async () => {
  const { session } = vertical({ consent: { granted: ["read-dtc"], refused: [] } });
  const replies = [];
  const spyFrame = bridgeApi.createFrameBridge({
    capabilities: ["read-dtc"],
    relay: (method, args) => {
      const outcome = session.call(method, args);
      return outcome.ok ? Promise.resolve(outcome.value) : Promise.reject(new Error(outcome.message));
    },
    send: message => replies.push(message),
  });

  spyFrame.handle({ t: "call", id: 3, method: "readVin", args: [] });
  await flush();
  assert.equal(replies.length, 1, "the frame answers, it does not stay silent");
  assert.equal(replies[0].ok, false);
  assert.match(String(replies[0].error), /without declaring/, "the refusal names the missing declaration");
});

test("an unknown or malformed method is named rather than silently ignored", () => {
  const session = sessionApi.createSession({ manifest: MANIFEST, host: hostWith(DTCS), consent: { granted: ["read-dtc"] } });
  const unknown = session.call("clearDtc", []);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.reason, "unknown_method");
  assert.equal(session.call("").reason, "unknown_method");
  assert.equal(session.call(null).reason, "unknown_method");
});

test("a manifest that declares nothing grants nothing, whatever consent was recorded", () => {
  const session = sessionApi.createSession({
    manifest: { id: "com.example.plain", version: "1.0.0", capabilities: [] },
    host: hostWith(DTCS),
    consent: { granted: ["read-dtc", "read-vin", "live-data"], refused: [] },
  });
  assert.deepEqual(session.granted(), []);
  assert.equal(session.call("readDtc", []).ok, false);
});

test("a host that cannot serve a read fails closed with a named reason", () => {
  const session = sessionApi.createSession({ manifest: MANIFEST, host: {}, consent: { granted: ["read-dtc"] } });
  const outcome = session.call("readDtc", []);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, "host_unavailable");
  assert.match(outcome.message, /host cannot serve/);
});

test("the audit view is sorted, complete and identical for identical sessions", async () => {
  const first = vertical({ consent: { granted: ["read-dtc"], refused: [] } });
  await first.vehicle.readDtc();
  first.session.revoke("read-dtc");
  first.session.call("readDtc", []);

  const second = vertical({ consent: { granted: ["read-dtc"], refused: [] } });
  await second.vehicle.readDtc();
  second.session.revoke("read-dtc");
  second.session.call("readDtc", []);

  const a = first.session.audit();
  const b = second.session.audit();
  assert.deepEqual(a.lines, b.lines, "the log does not depend on timing");
  assert.deepEqual([...a.lines].sort(), a.lines, "the log is sorted");
  assert.ok(a.events.every(event => typeof event.at === "number"), "every event is timestamped");
  assert.ok(a.lines.some(line => line.includes("the user withdrew it")), "the blocked call is explained");
  assert.equal(first.session.consentPrompt().plugin_id, "com.example.dtc-reader", "the consent prompt names the plugin");
});
