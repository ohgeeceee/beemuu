/* Real-browser end-to-end for the read-only plugin session (update 8).
 *
 * Installs an actual marketplace package (an ES module with activate(context))
 * into a real sandboxed iframe through marketplace_runner.startPlugin(), with a
 * real plugin_host instance. No vehicle, no Tauri command, no network.
 *
 * Asserts the acceptance target of update 8:
 *   - a consented plugin completes a host read,
 *   - revoking the capability refuses the next read by name,
 *   - stopping the run removes the frame and releases everything,
 *   - a manifest that never declared the read has no method to call.
 *
 * Run: node scripts/test-plugin-session-browser.cjs
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");

const DTCS = [
  { code: "2A82", description: "VANOS inlet", status: "stored" },
  { code: "29CC", description: "Misfire cylinder 6", status: "pending" },
];

/* A real plugin: reads fault memory, reports through the notify channel, and
 * re-reads when the parent asks it to. */
const PLUGIN_SOURCE = `
export function activate(context) {
  const report = value => window.parent.postMessage({ t: "beemuu:mkt-notify", message: value }, "*");

  async function readOnce(label) {
    if (typeof context.vehicle.readDtc !== "function") {
      report(label + ":no-method");
      return;
    }
    try {
      const rows = await context.vehicle.readDtc();
      report(label + ":" + JSON.stringify(rows));
    } catch (error) {
      report(label + ":error:" + error.message);
    }
  }

  window.addEventListener("message", event => {
    if (event.data && event.data.t === "beemuu:test-read") readOnce("second");
  });

  readOnce("first");
}
`;

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.on("pageerror", error => console.error("APP:", error.message));

    await page.addInitScript(() => {
      window.__TAURI__ = {
        core: {
          invoke: async command => {
            if (command === "list_profiles") return [{ id: "sim", label: "Simulator" }];
            if (command === "list_ports" || command === "list_exports" || command === "list_service_functions") return [];
            return null;
          },
        },
        app: { getVersion: async () => "6.0.0" },
        event: { listen: async () => () => {} },
      };
      window.__notify = [];
    });

    await page.goto("file://" + path.resolve(__dirname, "../src/index.html"));
    await page.waitForSelector("#shell-palette", { state: "attached" });
    await page.waitForFunction(() => !!(window.BeemuuMarketplaceRunner && window.BeemuuPluginHost && window.BeemuuPluginSession));
    if (await page.locator("#modal-accept").isVisible()) await page.locator("#modal-accept").click();

    /* --- 1 + 2. consented read, then revocation mid-run -------------------- */
    const granted = await page.evaluate(async ({ dtcs, source }) => {
      const host = window.BeemuuPluginHost.createHost({
        vin: () => "WBAWB73507P000001",
        dtcs: () => dtcs,
        logSeries: () => new Map(),
      });
      const handle = window.BeemuuMarketplaceRunner.startPlugin({
        container: document.body,
        entry: { manifest: { id: "com.example.dtc-reader", name: "Fault reader", version: "1.0.0", capabilities: ["read-dtc"] }, source },
        host,
        appVersion: "6.0.0",
        notify: text => window.__notify.push(text),
      });
      window.__handle = handle;
      return { granted: handle.granted, refused: handle.refused, hasSession: !!handle.session };
    }, { dtcs: DTCS, source: PLUGIN_SOURCE });

    assert.deepEqual(granted.granted, ["read-dtc"], "the read capability is granted to the run");
    assert.equal(granted.hasSession, true, "the run exposes its session");

    await page.waitForFunction(() => window.__notify.some(line => line.startsWith("first:")));
    const first = await page.evaluate(() => window.__notify.find(line => line.startsWith("first:")));
    assert.match(first, /^first:\[/, "the plugin received an array of faults");
    const rows = JSON.parse(first.slice("first:".length));
    assert.deepEqual(rows.map(row => row.code), ["2A82", "29CC"], "the consented read returned the host's faults");

    const revoked = await page.evaluate(() => {
      const ok = window.__handle.session.revoke("read-dtc");
      const frame = document.querySelector("iframe.plugin-marketplace-frame");
      frame.contentWindow.postMessage({ t: "beemuu:test-read" }, "*");
      return ok;
    });
    assert.equal(revoked, true, "revoke reports success");

    await page.waitForFunction(() => window.__notify.some(line => line.startsWith("second:")));
    const second = await page.evaluate(() => window.__notify.find(line => line.startsWith("second:")));
    assert.match(second, /^second:error:.*withdrew/, "the revoked read is refused by name");

    const audit = await page.evaluate(() => window.__handle.audit().lines);
    assert.ok(audit.includes("grant read-dtc (read-only) — allowed"), "the grant is in the audit");
    assert.ok(audit.some(line => line.startsWith("run read-dtc (read-only) — allowed")), "the allowed read is in the audit");
    assert.ok(audit.some(line => line.startsWith("refuse read-dtc")), "the revocation is in the audit");

    /* --- 3. stop removes the frame and releases the run ------------------- */
    const stopped = await page.evaluate(async () => {
      window.__handle.stop();
      await new Promise(resolve => setTimeout(resolve, 300));
      return {
        frames: document.querySelectorAll("iframe.plugin-marketplace-frame").length,
        status: window.__handle.session.status(),
      };
    });
    assert.equal(stopped.frames, 0, "the plugin frame is gone after stop");
    assert.equal(stopped.status.stopped, true, "the session reports itself stopped");
    assert.equal(stopped.status.subscriptions, 0, "nothing is left subscribed");

    /* --- 4. an undeclared read has no method to call ---------------------- */
    const undeclared = await page.evaluate(async source => {
      window.__notify.length = 0;
      const host = window.BeemuuPluginHost.createHost({ dtcs: () => [], vin: () => null, logSeries: () => new Map() });
      const handle = window.BeemuuMarketplaceRunner.startPlugin({
        container: document.body,
        entry: { manifest: { id: "com.example.live", name: "Live watch", version: "1.0.0", capabilities: ["live-data"] }, source },
        host,
        appVersion: "6.0.0",
        notify: text => window.__notify.push(text),
      });
      await new Promise(resolve => setTimeout(resolve, 400));
      const lines = window.__notify.slice();
      handle.stop();
      return lines;
    }, PLUGIN_SOURCE);

    assert.ok(undeclared.some(line => line.startsWith("first:no-method")), "readDtc is absent when it was never declared");

    console.log("plugin session smoke: consented read, revocation, stop cleanup and undeclared-method refusal OK");
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
