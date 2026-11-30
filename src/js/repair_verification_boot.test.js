"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.resolve(__dirname, "../..");
const HTML = fs.readFileSync(path.join(ROOT, "src/index.html"), "utf8");
function load(window, name) { window.eval(fs.readFileSync(path.join(ROOT, "src/js", name), "utf8")); }

function boot(savedChecks) {
  const dom = new JSDOM(HTML, { runScripts: "outside-only", url: "http://localhost/" });
  const { window } = dom;
  load(window, "garage.js");
  load(window, "repair_verification.js");
  const garage = window.BeemuuGarage.upsert(window.localStorage, { vin: "WBA00000000000001", label: "E90" });
  window.beeemuuGarageActiveId = () => garage.activeId;
  let values = [{ id: "coolant", label: "Coolant", value: 20, unit: "C" }, { id: "rpm", label: "RPM", value: 800, unit: "rpm" }];
  window.beeemuuV3 = {
    vehicleModules: () => [{ name: "DME", address: 1, dtcs: [] }],
    faultMemoryRead: () => true,
    vehicleInfo: () => ({ vin: "WBA00000000000001" }),
    vehicleAddress: () => 1,
    dtcs: () => [],
    liveValues: () => values,
  };
  if (savedChecks) window.localStorage.setItem("beeemuu.repair.checks.v1", savedChecks);
  load(window, "repair_verification_boot.js");
  window.dispatchEvent(new window.CustomEvent("beemuu:fault-read"));
  return {
    dom, window, doc: window.document,
    setValues(next) { values = next; },
  };
}

test("before/after UI saves and displays a cold-versus-warm mismatch", () => {
  const { dom, doc, setValues } = boot();
  doc.getElementById("repair-note").value = "Replace coolant sensor";
  doc.getElementById("repair-capture-baseline").click();
  assert.match(doc.getElementById("repair-check-status").textContent, /2 fresh live value/);
  setValues([{ id: "coolant", label: "Coolant", value: 90, unit: "C" }, { id: "rpm", label: "RPM", value: 850, unit: "rpm" }]);
  doc.getElementById("repair-capture-followup").click();
  assert.match(doc.getElementById("repair-check-status").textContent, /operating-condition mismatch/);
  assert.match(doc.getElementById("repair-check-list").textContent, /not a like-for-like/);
  assert.match(doc.getElementById("repair-check-list").textContent, /cold\/warm boundary/);
  assert.match(doc.getElementById("repair-check-list").textContent, /does not confirm a repair/);
  dom.window.close();
});

test("a saved comparison without fresh conditions warns instead of implying verification", () => {
  const first = boot();
  first.doc.getElementById("repair-capture-baseline").click();
  first.setValues([]);
  first.doc.getElementById("repair-capture-followup").click();
  const saved = first.window.localStorage.getItem("beeemuu.repair.checks.v1");
  const second = boot(saved);
  assert.match(second.doc.getElementById("repair-check-list").textContent, /Operating conditions cannot be compared/);
  assert.match(second.doc.getElementById("repair-check-list").textContent, /missing from the follow-up/);
  first.dom.window.close(); second.dom.window.close();
});

test("an unreadable pending baseline does not destroy saved comparisons", () => {
  const { dom, window, doc } = boot();
  window.localStorage.setItem("beeemuu.repair.checks.v1", "[]");
  window.localStorage.setItem("beeemuu.repair.pending.v1", "{bad");
  doc.getElementById("repair-capture-followup").click();
  assert.match(doc.getElementById("repair-check-status").textContent, /saved comparisons were not changed/);
  assert.equal(window.localStorage.getItem("beeemuu.repair.checks.v1"), "[]");
  dom.window.close();
});
