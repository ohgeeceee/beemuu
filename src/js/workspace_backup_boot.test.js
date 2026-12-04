"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { webcrypto } = require("node:crypto");
const { JSDOM } = require("jsdom");

const ROOT = path.resolve(__dirname, "../..");
const HTML = fs.readFileSync(path.join(ROOT, "src/index.html"), "utf8");
const load = (window, name) => window.eval(fs.readFileSync(path.join(ROOT, "src/js", name), "utf8"));

const GARAGE_A = JSON.stringify({ version: 1, activeId: null, vehicles: [{ id: "car-a", label: "E90 335i", vin: null, model: "", chassis: "", updatedAt: 1 }] });
const GARAGE_B = JSON.stringify({ version: 1, activeId: null, vehicles: [{ id: "car-b", label: "F30 340i", vin: null, model: "", chassis: "", updatedAt: 2 }] });
const PREFS = JSON.stringify({ version: 1, theme: "dark", mode: "advanced" });
const OLD_PREFS = JSON.stringify({ version: 1, theme: "light", mode: "basic" });

function waitFor(predicate, message) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > 2000) return reject(new Error(message || "timed out waiting for condition"));
      setTimeout(tick, 5);
    };
    tick();
  });
}

function boot(options) {
  const opts = options || {};
  const dom = new JSDOM(HTML, { runScripts: "outside-only", url: "http://localhost/" });
  const { window } = dom;
  window.TextEncoder = TextEncoder;
  Object.defineProperty(window, "crypto", { value: webcrypto, configurable: true });

  const files = new Map(Object.entries(opts.files || {}));
  let lastBackup = null;
  window.__TAURI__ = {
    core: {
      invoke: async (command, args) => {
        if (command === "read_export_text") {
          if (!files.has(args.filename)) throw new Error("file not found");
          return files.get(args.filename);
        }
        if (command === "export_text") {
          if (args.filename.startsWith("beeemuu-workspace-")) lastBackup = args;
          else files.set(args.filename, args.content);
          return "C:/Users/test/beeemuu-exports/" + args.filename;
        }
        return null;
      },
    },
    app: { getVersion: async () => "5.5.0" },
  };
  window.confirm = () => true;
  for (const [key, value] of Object.entries(opts.initial || {})) window.localStorage.setItem(key, value);
  load(window, "workspace_backup.js");
  load(window, "workspace_backup_boot.js");
  return {
    dom, window, doc: window.document,
    exported: () => lastBackup,
    files: () => files,
  };
}

async function exportFrom(app) {
  app.doc.getElementById("backup-export").click();
  await waitFor(() => app.exported(), "export_text was not invoked");
  return app.exported();
}

async function importInto(app, text, options) {
  const input = app.doc.getElementById("backup-file");
  Object.defineProperty(input, "files", { value: [{ text: async () => text }], configurable: true });
  input.dispatchEvent(new app.window.Event("change"));
  const expectPreview = !options || options.expectPreview !== false;
  const waitForStatus = options && options.waitForStatus;
  await waitFor(() => {
    const textValue = app.doc.getElementById("backup-status").textContent;
    if (waitForStatus) return waitForStatus instanceof RegExp ? waitForStatus.test(textValue) : textValue.trim().length > 0 && !textValue.startsWith("Checking");
    return !!app.doc.querySelector(".backup-table");
  }, "restore preview did not render");
  if (expectPreview) assert.ok(app.doc.querySelector(".backup-table"), "restore preview did not render");
}

test("export panel writes a checksummed backup and shows its location", async () => {
  const app = boot({ initial: { "beeemuu.garage.v1": GARAGE_A, "beeemuu.coldstart.v1": "armed" } });
  const args = await exportFrom(app);
  assert.match(args.filename, /^beeemuu-workspace-.+\.json$/);
  const parsed = JSON.parse(args.content);
  assert.equal(parsed.format, "beeemuu.workspace.backup");
  assert.equal(parsed.version, 2);
  assert.equal(parsed.appVersion, "5.5.0");
  assert.equal(parsed.records["beeemuu.garage.v1"], GARAGE_A);
  assert.equal(parsed.integrity.algorithm, "SHA-256");
  assert.match(app.doc.getElementById("backup-status").textContent, /Exported 2 record/);
  app.dom.window.close();
});

test("preferences are exported only when ticked and are previewed with their current state", async () => {
  const app = boot({
    initial: { "beeemuu.garage.v1": GARAGE_A },
    files: { "workspace.json": PREFS },
  });
  app.doc.getElementById("backup-include-prefs").checked = true;
  const args = await exportFrom(app);
  const parsed = JSON.parse(args.content);
  assert.equal(parsed.scope, "local-records+preferences");
  assert.equal(parsed.files["workspace.json"], PREFS);
  assert.match(app.doc.getElementById("backup-status").textContent, /1 preference file/);
  app.dom.window.close();
});

test("import previews changed and new records, keeps changed local by default, and restores only ticked rows", async () => {
  const source = boot({ initial: { "beeemuu.garage.v1": GARAGE_A, "beeemuu.coldstart.v1": "armed" } });
  const args = await exportFrom(source);
  source.dom.window.close();

  const app = boot({ initial: { "beeemuu.garage.v1": GARAGE_B } });
  await importInto(app, args.content);

  const boxes = [...app.doc.querySelectorAll(".backup-table input[type=checkbox]")];
  const garageBox = boxes.find(box => box.dataset.key === "beeemuu.garage.v1");
  const coldBox = boxes.find(box => box.dataset.key === "beeemuu.coldstart.v1");
  assert.equal(garageBox.checked, false, "changed local record must default to keep-local");
  assert.equal(coldBox.checked, true, "new record should be pre-selected");
  assert.match(app.doc.querySelector(".backup-table").textContent, /Changed/);
  assert.match(app.doc.querySelector(".backup-table").textContent, /New/);

  coldBox.checked = false;
  garageBox.checked = true;
  garageBox.dispatchEvent(new app.window.Event("change"));
  app.doc.getElementById("backup-apply").click();
  await waitFor(() => /Restored 1 record/.test(app.doc.getElementById("backup-status").textContent), "restore did not finish");

  assert.equal(app.window.localStorage.getItem("beeemuu.garage.v1"), GARAGE_A);
  assert.equal(app.window.localStorage.getItem("beeemuu.coldstart.v1"), null);
  const snapshot = JSON.parse(app.window.localStorage.getItem("beeemuu.backup.pre-restore.v1"));
  assert.equal(snapshot.records["beeemuu.garage.v1"], GARAGE_B);
  assert.equal(app.doc.getElementById("backup-undo").hidden, false);
  app.dom.window.close();
});

test("restore is refused while a vehicle session is connected", async () => {
  const app = boot({ initial: { "beeemuu.garage.v1": GARAGE_A } });
  const args = await exportFrom(app);
  app.window.localStorage.setItem("beeemuu.garage.v1", GARAGE_B);
  await importInto(app, args.content);

  app.window.beeemuuV3 = { isConnected: () => true };
  const garageBox = [...app.doc.querySelectorAll(".backup-table input[type=checkbox]")]
    .find(box => box.dataset.key === "beeemuu.garage.v1");
  garageBox.checked = true;
  garageBox.dispatchEvent(new app.window.Event("change"));
  app.doc.getElementById("backup-apply").click();

  assert.match(app.doc.getElementById("backup-status").textContent, /Disconnect from the vehicle/);
  assert.equal(app.window.localStorage.getItem("beeemuu.garage.v1"), GARAGE_B);
  assert.equal(app.window.localStorage.getItem("beeemuu.backup.pre-restore.v1"), null);
  app.dom.window.close();
});

test("a tampered backup is refused before the preview appears", async () => {
  const app = boot({ initial: { "beeemuu.garage.v1": GARAGE_A } });
  const args = await exportFrom(app);
  const parsed = JSON.parse(args.content);
  parsed.records["beeemuu.garage.v1"] = GARAGE_B;
  await importInto(app, JSON.stringify(parsed), { expectPreview: false, waitForStatus: /checksum does not match/ });
  assert.equal(app.doc.querySelector(".backup-table"), null);
  assert.match(app.doc.getElementById("backup-status").textContent, /checksum does not match/);
  assert.equal(app.window.localStorage.getItem("beeemuu.garage.v1"), GARAGE_A);
  app.dom.window.close();
});

test("a preference file previews as changed and Undo restores both records and preferences", async () => {
  const source = boot({
    initial: { "beeemuu.garage.v1": GARAGE_A },
    files: { "workspace.json": PREFS },
  });
  source.doc.getElementById("backup-include-prefs").checked = true;
  const args = await exportFrom(source);
  source.dom.window.close();

  const app = boot({
    initial: { "beeemuu.garage.v1": GARAGE_B },
    files: { "workspace.json": OLD_PREFS },
  });
  await importInto(app, args.content);

  const fileBox = [...app.doc.querySelectorAll(".backup-table input[type=checkbox]")]
    .find(box => box.dataset.key === "file:workspace.json");
  const garageBox = [...app.doc.querySelectorAll(".backup-table input[type=checkbox]")]
    .find(box => box.dataset.key === "beeemuu.garage.v1");
  assert.equal(fileBox.checked, false, "changed preference file must default to keep-local");
  assert.match(app.doc.querySelector(".backup-table").textContent, /BeeEmUu preferences/);

  fileBox.checked = true;
  fileBox.dispatchEvent(new app.window.Event("change"));
  garageBox.checked = true;
  garageBox.dispatchEvent(new app.window.Event("change"));
  app.doc.getElementById("backup-apply").click();
  await waitFor(() => /Restored 1 record/.test(app.doc.getElementById("backup-status").textContent), "restore did not finish: " + app.doc.getElementById("backup-status").textContent);

  assert.equal(app.files().get("workspace.json"), PREFS);
  assert.equal(app.window.localStorage.getItem("beeemuu.garage.v1"), GARAGE_A);
  assert.equal(app.doc.getElementById("backup-undo").hidden, false);
  assert.match(app.doc.getElementById("backup-restore-point").textContent, /pre-restore snapshot/);

  app.doc.getElementById("backup-undo").click();
  await waitFor(() => /Undo complete/.test(app.doc.getElementById("backup-status").textContent), "undo did not finish");

  assert.equal(app.window.localStorage.getItem("beeemuu.garage.v1"), GARAGE_B);
  assert.equal(app.files().get("workspace.json"), OLD_PREFS);
  assert.equal(app.window.localStorage.getItem("beeemuu.backup.pre-restore.v1"), null);
  assert.equal(app.doc.getElementById("backup-undo").hidden, true);
  app.dom.window.close();
});
