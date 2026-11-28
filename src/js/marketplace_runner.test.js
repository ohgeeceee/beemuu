"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const runner = require("./marketplace_runner.js");

test("grantsFor grants reads, iframe-local ui and download-only filesystem", () => {
  const { granted, refused } = runner.grantsFor(["read-vin", "read-dtc", "live-data", "ui", "filesystem"]);
  assert.deepEqual(granted.sort(), ["filesystem", "live-data", "read-dtc", "read-vin", "ui"]);
  assert.deepEqual(refused, []);
});

test("grantsFor refuses writes, network and unknown names, with reasons", () => {
  const { granted, refused } = runner.grantsFor(["clear-dtc", "coding-write", "ecu-flash", "network", "teleport"]);
  assert.deepEqual(granted, []);
  const byCap = new Map(refused.map(r => [r.capability, r.reason]));
  assert.equal(byCap.size, 5);
  assert.match(byCap.get("clear-dtc"), /writes to an ECU/);
  assert.match(byCap.get("coding-write"), /writes to an ECU/);
  assert.match(byCap.get("ecu-flash"), /not grantable/);
  assert.match(byCap.get("network"), /no network access/);
  assert.equal(byCap.get("teleport"), "unknown capability");
});

test("harness document is a locked-down sandbox: no network, no same-origin, downloads only", () => {
  const html = runner.harnessHtml();
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /allow-same-origin/);
  assert.doesNotMatch(html, /fetch\(/);
});

test("harness builds context only from granted capabilities", () => {
  const script = runner.harnessScript();
  for (const capability of ["read-vin", "read-dtc", "live-data", "ui", "filesystem"]) {
    assert.match(html_source_check(capability), /granted\.includes/);
  }
  // The subscribeLive shim accepts the marketplace (pids, cb) shape.
  assert.match(script, /subscribeLive = \(pids, cb\)/);
  // deactivate is called on shutdown, guarded.
  assert.match(script, /plugin\.deactivate/);
});
function html_source_check(capability) {
  const script = runner.harnessScript();
  const needle = `granted.includes("${capability}")`;
  assert.ok(script.includes(needle), `harness must gate ${capability}`);
  return needle;
}

test("startPlugin requires the capability bridge and a host; app code stays text-only", () => {
  assert.throws(() => runner.startPlugin({ container: null, entry: { manifest: { capabilities: [] } }, host: null }), /plugin_capabilities/);
  const ui = fs.readFileSync(path.join(__dirname, "marketplace_ui.js"), "utf8");
  assert.doesNotMatch(ui, /innerHTML|allow-same-origin/);
  assert.match(ui, /setAttribute\("sandbox", "allow-scripts allow-downloads"\)|startPlugin/);
});


test("host storage is promise-based and never weakens the iframe sandbox", () => {
  const script = runner.harnessScript();
  assert.match(script, /if \(storageAvailable\)/);
  assert.match(script, /context\.storage = Object\.freeze/);
  assert.match(script, /call\("storageSet"/);
  assert.match(script, /call\("storageClear"\)/);
  assert.doesNotMatch(script, /localStorage|sessionStorage|indexedDB/);
  assert.doesNotMatch(runner.harnessHtml(), /allow-same-origin/);
});

test("plugin storage completes a real harness postMessage round trip", async () => {
  const vm = require("node:vm");
  const store = require("./marketplace_store.js");
  const id = "round-trip";
  let entries = [{
    manifest: { id, name: "Round Trip", version: "1.0.0", capabilities: ["ui"] },
    source: "export function activate() {}", enabled: true, sha256: "a".repeat(64),
  }];
  let notice = "";
  let receive = null;
  let ready;
  let failed;
  const completed = new Promise((resolve, reject) => { ready = resolve; failed = reject; });
  const timeout = setTimeout(() => failed(new Error("storage round trip timed out")), 3000);

  const host = {
    getItem: key => store.getPluginData(entries, id, key),
    setItem(key, value) { entries = store.setPluginData(entries, id, key, value); },
    removeItem(key) { entries = store.removePluginData(entries, id, key); },
    clear() { entries = store.clearPluginData(entries, id); },
  };
  const methods = { storageGet: "getItem", storageSet: "setItem", storageRemove: "removeItem", storageClear: "clear" };
  const parent = {
    postMessage(message) {
      queueMicrotask(() => {
        if (message.t === "beemuu:mkt-loaded") {
          receive({ source: parent, data: {
            t: "beemuu:mkt-init", granted: ["ui"], appVersion: "5.5.0", storageAvailable: true,
            source: `export async function activate(context) {
              const missing = await context.storage.getItem("alpha");
              await context.storage.setItem("alpha", "one");
              await context.storage.setItem("beta", "two");
              const value = await context.storage.getItem("alpha");
              await context.storage.removeItem("alpha");
              const removed = await context.storage.getItem("alpha");
              await context.storage.clear();
              await context.storage.setItem("final", "persisted");
              context.ui.notify(JSON.stringify({ missing, value, removed }));
            }`,
          } });
        } else if (message.t === "beemuu:mkt-call") {
          Promise.resolve().then(() => host[methods[message.method]](message.key, message.value))
            .then(value => receive({ source: parent, data: { t: "beemuu:mkt-reply", id: message.id, ok: true, value: value ?? null } }))
            .catch(error => receive({ source: parent, data: { t: "beemuu:mkt-reply", id: message.id, ok: false, error: error.message } }));
        } else if (message.t === "beemuu:mkt-notify") {
          notice = message.message;
        } else if (message.t === "beemuu:mkt-ready") {
          ready();
        } else if (message.t === "beemuu:mkt-error") {
          failed(new Error(message.message));
        }
      });
    },
  };
  const sandbox = {
    parent,
    window: { addEventListener(type, listener) { if (type === "message") receive = listener; } },
    document: {},
    Blob: class { constructor(parts) { this.text = parts.join(""); } },
    URL: {
      createObjectURL: blob => `data:text/javascript;base64,${Buffer.from(blob.text).toString("base64")}`,
      revokeObjectURL() {},
    },
    setTimeout,
  };
  vm.runInNewContext(runner.harnessScript(), sandbox, { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER });
  await completed;
  clearTimeout(timeout);
  assert.deepEqual(JSON.parse(notice), { missing: null, value: "one", removed: null });
  assert.equal(store.getPluginData(entries, id, "final"), "persisted");
  assert.deepEqual(Object.keys(entries[0].data), ["final"]);
});
