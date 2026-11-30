"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.resolve(__dirname, "../..");
const HTML = fs.readFileSync(path.join(ROOT, "src/index.html"), "utf8");
const load = (window, name) => window.eval(fs.readFileSync(path.join(ROOT, "src/js", name), "utf8"));

function boot(saved) {
  const dom = new JSDOM(HTML, { runScripts: "outside-only", url: "http://localhost/" });
  const { window } = dom;
  window.TextEncoder = TextEncoder;
  load(window, "garage.js");
  load(window, "diagnostic_cases.js");
  if (saved?.garage) window.localStorage.setItem(window.BeemuuGarage.STORAGE_KEY, saved.garage);
  if (saved?.cases) window.localStorage.setItem(window.BeemuuDiagnosticCases.STORAGE_KEY, saved.cases);
  if (!saved?.garage) window.BeemuuGarage.addManual(window.localStorage, "E90");
  window.beeemuuGarageActiveId = () => window.BeemuuGarage.read(window.localStorage).activeId;
  window.beeemuuV3 = {
    faultMemoryRead: () => true,
    vehicleAddress: () => 1,
    vehicleModules: () => [{ name: "DME", address: 1, present: true }],
    dtcs: () => [{ code: "2A82", text: "VANOS", freeze_frame: [{ label: "RPM", value: 800 }] }],
    guidedCheck: () => ({ plan: { dtc: "2A82", steps: [] }, answers: ["pass"] }),
    isConnected: () => false,
    isReplay: () => true,
    logSeries: () => new Map([["rpm", { unit: "rpm", data: [{ x: 0, y: 800 }] }]]),
  };
  load(window, "diagnostic_cases_boot.js");
  return { dom, window, doc: window.document };
}

test("case UI captures faults, checks, and snapshot summaries and restores after reboot", () => {
  const first = boot();
  first.doc.getElementById("case-title").value = "Cold start";
  first.doc.getElementById("case-create").click();
  first.doc.getElementById("case-notes").value = "Repeat when warm";
  first.doc.getElementById("case-save-notes").click();
  for (const kind of ["faults", "check", "snapshot"]) {
    first.doc.querySelector(`[data-case-evidence="${kind}"]`).click();
  }
  assert.equal(first.doc.querySelectorAll(".case-evidence-card").length, 3);
  assert.match(first.doc.getElementById("case-list").textContent, /2A82/);
  assert.match(first.doc.getElementById("case-list").textContent, /1 channel/);

  const saved = {
    garage: first.window.localStorage.getItem(first.window.BeemuuGarage.STORAGE_KEY),
    cases: first.window.localStorage.getItem(first.window.BeemuuDiagnosticCases.STORAGE_KEY),
  };
  const second = boot(saved);
  assert.equal(second.doc.getElementById("case-notes").value, "Repeat when warm");
  assert.equal(second.doc.querySelectorAll(".case-evidence-card").length, 3);
  assert.match(second.doc.getElementById("case-status").textContent, /saved to the case|^$/);
  first.dom.window.close(); second.dom.window.close();
});

test("reopening a saved guided check emits its plan and answers without mutating them", () => {
  const { window, doc } = boot();
  doc.getElementById("case-create").click();
  doc.querySelector('[data-case-evidence="check"]').click();
  let restored = null;
  window.addEventListener("beemuu:restore-guided-check", event => { restored = event.detail; });
  doc.querySelector(".case-evidence-card button").click();
  assert.equal(restored.plan.dtc, "2A82");
  assert.deepEqual(Array.from(restored.answers), ["pass"]);
  assert.match(doc.getElementById("case-status").textContent, /historical until repeated/);
});

test("invalid stored JSON is visible and leaves case actions disabled", () => {
  const { window, doc } = boot({ cases: "{bad" });
  assert.match(doc.getElementById("case-status").textContent, /left untouched/);
  assert.equal(doc.getElementById("case-create").disabled, false);
  assert.equal(doc.getElementById("case-save-notes").disabled, true);
  assert.equal(doc.querySelector("[data-case-evidence]").disabled, true);
  assert.equal(window.localStorage.getItem(window.BeemuuDiagnosticCases.STORAGE_KEY), "{bad");
});
