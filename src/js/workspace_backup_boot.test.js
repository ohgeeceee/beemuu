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

function boot(initial) {
  const dom = new JSDOM(HTML, { runScripts: "outside-only", url: "http://localhost/" });
  const { window } = dom;
  window.TextEncoder = TextEncoder;
  Object.defineProperty(window, "crypto", { value: webcrypto, configurable: true });
  let exported = null;
  window.__TAURI__ = {
    core: {
      invoke: async (command, args) => {
        if (command === "export_text") { exported = args; return "C:/Users/test/beeemuu-exports/" + args.filename; }
        return null;
      },
    },
    app: { getVersion: async () => "5.5.0" },
  };
  window.confirm = () => true;
  for (const [key, value] of Object.entries(initial || {})) window.localStorage.setItem(key, value);
  load(window, "workspace_backup.js");
  load(window, "workspace_backup_boot.js");
  return {
    dom, window, doc: window.document,
    exported: () => exported,
  };
}

async function exportFrom(app) {
  app.doc.getElementById("backup-export").click();
  for (let attempt = 0; attempt < 50 && !app.exported(); attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.ok(app.exported(), "export_text was not invoked");
  return app.exported();
}

async function importInto(app, text, options) {
  const input = app.doc.getElementById("backup-file");
  Object.defineProperty(input, "files", { value: [{ text: async () => text }], configurable: true });
  input.dispatchEvent(new app.window.Event("change"));
  const expectPreview = !options || options.expectPreview !== false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const text = app.doc.getElementById("backup-status").textContent;
    let ready;
    if (options && options.waitForStatus) {
      ready = options.waitForStatus instanceof RegExp ? options.waitForStatus.test(text) : text.trim().length > 0 && !text.startsWith("Checking");
    } else {
      ready = !!app.doc.querySelector(".backup-table");
    }
    if (ready) break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  if (expectPreview) assert.ok(app.doc.querySelector(".backup-table"), "restore preview did not render");
}

test("export panel writes a checksummed backup and shows its location", async () => {
  const app = boot({ "beeemuu.garage.v1": GARAGE_A, "beeemuu.coldstart.v1": "armed" });
  const args = await exportFrom(app);
  assert.match(args.filename, /^beeemuu-workspace-.+\.json$/);
  const parsed = JSON.parse(args.content);
  assert.equal(parsed.format, "beeemuu.workspace.backup");
  assert.equal(parsed.appVersion, "5.5.0");
  assert.equal(parsed.records["beeemuu.garage.v1"], GARAGE_A);
  assert.equal(parsed.integrity.algorithm, "SHA-256");
  assert.match(app.doc.getElementById("backup-status").textContent, /Exported 2 record/);
  app.dom.window.close();
});

test("import previews changed and new records, keeps changed local by default, and restores only ticked rows", async () => {
  const source = boot({ "beeemuu.garage.v1": GARAGE_A, "beeemuu.coldstart.v1": "armed" });
  const args = await exportFrom(source);
  source.dom.window.close();

  const app = boot({ "beeemuu.garage.v1": GARAGE_B });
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

  assert.equal(app.window.localStorage.getItem("beeemuu.garage.v1"), GARAGE_A);
  assert.equal(app.window.localStorage.getItem("beeemuu.coldstart.v1"), null);
  const snapshot = JSON.parse(app.window.localStorage.getItem("beeemuu.backup.pre-restore.v1"));
  assert.equal(snapshot.records["beeemuu.garage.v1"], GARAGE_B);
  assert.match(app.doc.getElementById("backup-status").textContent, /Restart BeeEmUu/);
  app.dom.window.close();
});

test("restore is refused while a vehicle session is connected", async () => {
  const app = boot({ "beeemuu.garage.v1": GARAGE_A });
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
  const app = boot({ "beeemuu.garage.v1": GARAGE_A });
  const args = await exportFrom(app);
  const parsed = JSON.parse(args.content);
  parsed.records["beeemuu.garage.v1"] = GARAGE_B;
  await importInto(app, JSON.stringify(parsed), { expectPreview: false, waitForStatus: /checksum does not match/ });
  assert.equal(app.doc.querySelector(".backup-table"), null);
  assert.match(app.doc.getElementById("backup-status").textContent, /checksum does not match/);
  assert.equal(app.window.localStorage.getItem("beeemuu.garage.v1"), GARAGE_A);
  app.dom.window.close();
});
