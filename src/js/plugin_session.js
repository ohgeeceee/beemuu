"use strict";

/*
 * Plugin grant session — the app side of a running plugin.
 *
 * `plugin_capabilities.js` guards a method surface, `plugin_host.js` implements
 * the reads, `plugin_bridge.js` carries calls out of the sandbox and
 * `plugin_capability_bridge.js` decides what a manifest may ever be granted.
 * None of them owns a *session*: the run-scoped record of what the user
 * consented to, what has been withdrawn since, what is still in flight, and
 * what has to be released when the plugin stops.
 *
 * That is this module. It is deliberately thin: every grant decision is
 * delegated to `createRunner()`, so this file can add lifecycle behaviour
 * without becoming a second, divergent permission model.
 *
 * Lifecycle rules:
 *  - Fail closed. A missing consent record is not "allow everything"; the
 *    runner recomputes grants and a capability the manifest did not declare is
 *    never reachable.
 *  - Revocation is immediate and named. A revoked capability answers
 *    `reason: "revoked"` from that call on, without touching the others.
 *  - Stopping releases everything. Subscriptions are unsubscribed, further calls
 *    answer `reason: "session_stopped"`, and `stop()` is idempotent.
 *  - Every grant, refusal and run attempt is recorded, and the audit view is
 *    sorted so two runs of the same session read the same.
 *
 * Pure: no DOM, no postMessage, no timers. The runner wires `call()` to the
 * frame; tests call it directly.
 */

(function (root, factory) {
  const isCommonJs = typeof module === "object" && module.exports;
  let capabilityBridge = null;
  try {
    capabilityBridge = isCommonJs
      ? require("./plugin_capability_bridge.js")
      : (root && root.beeemuuPluginCapabilityBridge) || null;
  } catch (_) {
    capabilityBridge = null;
  }
  const api = factory(capabilityBridge);
  if (isCommonJs) module.exports = api;
  if (root && typeof window !== "undefined") root.BeemuuPluginSession = api;
})(typeof window !== "undefined" ? window : null, function (capabilityBridge) {
  "use strict";

  if (!capabilityBridge || typeof capabilityBridge.createRunner !== "function") {
    throw new Error("plugin_session.js requires plugin_capability_bridge.js to be loaded first.");
  }

  /* The three read methods a session can carry, and the capability each one
   * needs. A method that is not in this table cannot be called through a
   * session at all, whatever a worker sends. */
  const METHODS = Object.freeze({
    readVin: "read-vin",
    readDtc: "read-dtc",
    subscribeLive: "live-data",
  });

  const CAPABILITIES = Object.freeze({
    "read-vin": "readVin",
    "read-dtc": "readDtc",
    "live-data": "subscribeLive",
  });

  /* `plugin_host.js` exposes positional methods; `createRunner()` hands a host
   * function the whole args array. This adapter joins the two shapes, which is
   * also why a host with no `readDtc` answers `host_unavailable` instead of
   * throwing when it is called. */
  function hostForCapabilities(host) {
    const facade = {};
    if (!host || typeof host !== "object") return facade;
    for (const capability of Object.keys(CAPABILITIES)) {
      const method = CAPABILITIES[capability];
      const fn = host[method];
      if (typeof fn !== "function") continue;
      facade[capability] = args => fn.apply(host, Array.isArray(args) ? args : []);
    }
    return facade;
  }

  const REASON_TEXT = Object.freeze({
    not_granted: "this plugin was not granted that capability",
    host_unavailable: "the host cannot serve that read right now",
    revoked: "the user withdrew that capability",
    session_stopped: "the plugin was stopped",
    unknown_method: "the plugin asked for a method this build does not carry",
    bad_request: "the call was malformed",
  });

  function reasonText(reason) {
    return REASON_TEXT[reason] || "the call was refused";
  }

  function requestedCapabilities(manifest, check) {
    const declared = manifest && Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
    const out = [];
    for (const entry of declared) {
      if (typeof entry !== "string") continue;
      /* An unusable manifest declares nothing grantable. */
      if (check && !check.ok) continue;
      if (!out.includes(entry)) out.push(entry);
    }
    return out;
  }

  /* options:
   *   manifest    the installed package's manifest
   *   host        plugin_host.js createHost() instance
   *   consent     the recorded decision: {granted:[...], refused:[{capability,reason}]}
   *               A refusal with reason "denied_by_user" is honoured by the
   *               runner; the rest of the decision is advisory, because grants
   *               are recomputed from the manifest and never taken on trust.
   *   onLiveData  (token, payload) => void — the app's delivery hook. The
   *               session never posts anything itself: it hands the token and
   *               the snapshot to the app, which forwards them to the frame.
   *   now         optional clock (ms) for audit timestamps
   */
  function createSession(options = {}) {
    const { manifest, host, consent, onLiveData, now } = options;
    const check = capabilityBridge.validateManifest(manifest);
    const runner = capabilityBridge.createRunner(manifest, consent, hostForCapabilities(host));
    const requested = requestedCapabilities(manifest, check);

    const revoked = new Set();
    const subscriptions = new Map();
    const events = [];
    let stopped = false;
    let nextSubscription = 0;

    /* A capability the user declined stays declined for the whole session. The
     * runner enforces this on every call; the session mirrors it so `granted()`
     * and `refused()` describe the same reality the calls do. */
    const declined = new Set();
    if (consent && Array.isArray(consent.refused)) {
      for (const entry of consent.refused) {
        if (entry && typeof entry.capability === "string" && entry.reason === "denied_by_user") {
          declined.add(entry.capability);
        }
      }
    }

    function at() {
      return typeof now === "function" ? now() : Date.now();
    }

    function record(event) {
      events.push({ at: at(), ...event });
    }

    for (const capability of runner.granted) record({ type: "grant", capability });
    if (consent && Array.isArray(consent.refused)) {
      for (const entry of consent.refused) {
        if (entry && typeof entry.capability === "string") {
          record({ type: "refuse", capability: entry.capability, reason: entry.reason || "not_granted" });
        }
      }
    }

    function granted() {
      return runner.granted.filter(capability => !revoked.has(capability) && !declined.has(capability));
    }

    function refused() {
      const out = [];
      for (const capability of requested) {
        if (revoked.has(capability)) out.push({ capability, reason: "revoked" });
        else if (declined.has(capability) || !runner.granted.includes(capability)) out.push({ capability, reason: "not_granted" });
      }
      return out;
    }

    /* One call. Returns a named outcome rather than throwing, so a refusal can
     * cross the wire as data instead of as an unhandled rejection. */
    function call(method, args) {
      if (stopped) return refusedCall("session_stopped", method);
      const capability = Object.prototype.hasOwnProperty.call(METHODS, method) ? METHODS[method] : null;
      if (!capability) {
        record({ type: "run", capability: String(method), ok: false, reason: "unknown_method" });
        return refusedCall("unknown_method", method);
      }
      if (revoked.has(capability)) {
        record({ type: "run", capability, ok: false, reason: "revoked" });
        return refusedCall("revoked", method, capability);
      }
      let outcome;
      try {
        outcome = runner.run({ capability, args: Array.isArray(args) ? args : [] });
      } catch (_) {
        outcome = { ok: false, reason: "host_unavailable" };
      }
      record({ type: "run", capability, ok: !!outcome.ok, reason: outcome.ok ? null : outcome.reason });
      if (!outcome.ok) return refusedCall(outcome.reason, method, capability);
      return { ok: true, method, capability, value: outcome.result === undefined ? null : outcome.result };
    }

    function refusedCall(reason, method, capability) {
      return { ok: false, method, capability: capability || null, reason, message: reasonText(reason) };
    }

    /* Withdraw a capability for the rest of this session. Anything not granted
     * to begin with is not revocable, so a plugin cannot use revoke() to learn
     * what the app would have allowed. */
    function revoke(capability) {
      if (typeof capability !== "string" || !runner.granted.includes(capability)) return false;
      if (revoked.has(capability)) return false;
      revoked.add(capability);
      record({ type: "refuse", capability, reason: "revoked" });
      return true;
    }

    function restore(capability) {
      if (typeof capability !== "string" || !revoked.has(capability)) return false;
      revoked.delete(capability);
      record({ type: "grant", capability });
      return true;
    }

    /* Subscribe to live data on the plugin's behalf. Returns an opaque token
     * the app forwards to the frame; the frame hands that token back with every
     * `deliver()`, and the session routes each host snapshot to
     * `onLiveData(token, payload)`. The session never invents a payload and
     * never posts one itself. */
    function subscribeLive() {
      const outcome = call("subscribeLive", [forward]);
      if (!outcome.ok) return { ok: false, reason: outcome.reason, message: outcome.message };
      const token = `sub-${++nextSubscription}`;
      const off = typeof outcome.value === "function" ? outcome.value : null;
      subscriptions.set(token, { off });
      return { ok: true, token };
    }

    function forward(payload) {
      if (typeof onLiveData !== "function") return;
      for (const token of [...subscriptions.keys()]) {
        try { onLiveData(token, payload); } catch (_) { /* one bad delivery must not stop the rest */ }
      }
    }

    /* Ask the host to push a snapshot. The app calls this when new live data
     * arrives; the host fans it out to the subscriptions it handed out. */
    function publish() {
      if (stopped) return 0;
      if (!host || typeof host.publish !== "function") return 0;
      try { return host.publish(); } catch (_) { return 0; }
    }

    function release(token) {
      const entry = subscriptions.get(token);
      if (!entry) return false;
      subscriptions.delete(token);
      try { if (typeof entry.off === "function") entry.off(); } catch (_) { /* already released */ }
      return true;
    }

    /* Stop the plugin. Idempotent; returns what cleanup actually released. */
    function stop() {
      if (stopped) return { alreadyStopped: true, releasedSubscriptions: 0 };
      stopped = true;
      const released = subscriptions.size;
      for (const token of [...subscriptions.keys()]) release(token);
      record({ type: "stop", capability: null, released });
      return { alreadyStopped: false, releasedSubscriptions: released };
    }

    function audit() {
      return {
        lines: capabilityBridge.auditLines(events),
        events: events.map(event => ({ ...event })),
      };
    }

    function status() {
      return {
        stopped,
        requested: requested.slice(),
        granted: granted(),
        refused: refused(),
        revoked: [...revoked],
        subscriptions: subscriptions.size,
        calls: events.filter(event => event.type === "run").length,
      };
    }

    return {
      requested,
      granted,
      refused,
      revoke,
      restore,
      call,
      subscribeLive,
      publish,
      release,
      stop,
      audit,
      status,
      /* The consent prompt the UI shows before a run starts. */
      consentPrompt: () => capabilityBridge.consentPrompt(manifest),
      reasonText,
    };
  }

  const api = { METHODS, REASON_TEXT, reasonText, createSession };
  return api;
});
