"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.resolve(__dirname, "../..");
const HTML = fs.readFileSync(path.join(ROOT, "src/index.html"), "utf8");

function load(window, name) {
  window.eval(fs.readFileSync(path.join(ROOT, "src/js", name), "utf8"));
}

function savedCheck() {
  return {
    id: "repair-1",
    vehicleId: "veh-1",
    note: "Replace coolant sensor",
    createdAt: "2027-01-01T10:00:00.000Z",
    before: {
      capturedAt: "2027-01-01T09:00:00.000Z",
      values: [{ id: "coolant", label: "Coolant", value: 20, unit: "C" }],
      modules: [{ name: "DME", address: 1, dtcs: [{ code: "P0101", text: "Low flow" }] }]
    },
    after: {
      capturedAt: "2027-01-01T11:00:00.000Z",
      values: [{ id: "coolant", label: "Coolant", value: 90, unit: "C" }],
      modules: [{ name: "DME", address: 1, dtcs: [] }]
    },
    faults: { cleared: [{ code: "P0101", module: "DME", text: "Low flow" }], remaining: [], newFaults: [] },
    values: [{ id: "coolant", label: "Coolant", unit: "C", before: 20, after: 90, comparable: true, delta: 70 }],
    conditions: {
      status: "matched",
      pairs: 1,
      mismatches: [],
      missing: [],
      summary: "Compared 1 operating condition within tolerance."
    },
    assessment: "evidence-comparison-only"
  };
}

function boot({ checks, openWindow } = {}) {
  const dom = new JSDOM(HTML, { runScripts: "outside-only", url: "http://localhost/" });
  const { window } = dom;
  load(window, "garage.js");
  const garage = window.BeemuuGarage.upsert(window.localStorage, { id: "veh-1", vin: "WBA00000000000001", label: "E90", model: "330i" });
  window.beeemuuGarageActiveId = () => garage.activeId;
  if (checks) {
    const vehicleId = garage.vehicles[0].id;
    checks = checks.map((check) => Object.assign({}, check, { vehicleId }));
    window.localStorage.setItem("beeemuu.repair.checks.v1", JSON.stringify(checks));
  }
  window.BeemuuV3 = {
    vehicleModules: () => [],
    faultMemoryRead: () => true,
    vehicleInfo: () => ({ vin: "WBA00000000000001" }),
    vehicleAddress: () => 1,
    dtcs: () => [],
    liveValues: () => []
  };

  const opened = [];
  window.open = (url, target) => {
    if (openWindow === null) return null;
    const win = {
      document: {
        html: "",
        open() {},
        write(html) { this.html = html; },
        close() {}
      },
      focus() {},
      print() { this.printed = true; }
    };
    opened.push(win);
    return win;
  };

  let csvBlob = null;
  let download = null;
  window.URL.createObjectURL = (blob) => { csvBlob = blob; return "blob:fake"; };
  window.URL.revokeObjectURL = () => {};
  window.HTMLAnchorElement.prototype.click = function () {
    download = { href: this.href, download: this.download };
  };

  load(window, "repair_verification.js");
  load(window, "repair_job_sheet.js");
  load(window, "i18n.js");
  load(window, "repair_verification_boot.js");
  load(window, "repair_job_sheet_boot.js");

  return {
    dom, window, doc: window.document, opened, get csvBlob() { return csvBlob; },
    get download() { return download; },
    garage
  };
}

test("job sheet controls enable for the latest saved check and print a standalone page", () => {
  const { doc, opened } = boot({ checks: [savedCheck()] });
  const print = doc.getElementById("btn-job-sheet");
  const csv = doc.getElementById("btn-job-sheet-csv");
  assert.equal(print.disabled, false);
  assert.equal(csv.disabled, false);
  assert.match(doc.getElementById("job-sheet-status").textContent, /Latest repair check loaded/);

  print.click();
  assert.equal(opened.length, 1);
  const html = opened[0].document.html;
  assert.match(html, /<!doctype html>/);
  assert.match(html, /Replace coolant sensor/);
  assert.match(html, /E90/);
  assert.match(html, /Evidence comparison only/);
  assert.match(html, /@page/);
  assert.equal(opened[0].printed, true);
  assert.match(doc.getElementById("job-sheet-status").textContent, /opened for printing/);
  dom_close(doc);
});

test("csv export writes the note and a safe filename", async () => {
  const ctx = boot({ checks: [savedCheck()] });
  ctx.doc.getElementById("btn-job-sheet-csv").click();
  assert.ok(ctx.download, "a download should be triggered");
  assert.match(ctx.download.download, /^repair-job-sheet-.+\.csv$/);
  assert.ok(ctx.csvBlob, "a blob should be created");
  const csv = await ctx.csvBlob.text();
  assert.match(csv, /^section,item,module,before,after,change,unit,note$/m);
  assert.ok(csv.includes("Replace coolant sensor"));
  assert.ok(csv.includes("P0101"));
  ctx.dom.window.close();
});

test("no saved checks keeps both controls disabled", () => {
  const { doc } = boot({ checks: [] });
  assert.equal(doc.getElementById("btn-job-sheet").disabled, true);
  assert.equal(doc.getElementById("btn-job-sheet-csv").disabled, true);
  assert.match(doc.getElementById("job-sheet-status").textContent, /No repair check saved yet/);
  dom_close(doc);
});

test("a blocked print window says why instead of failing silently", () => {
  const { doc } = boot({ checks: [savedCheck()], openWindow: null });
  doc.getElementById("btn-job-sheet").click();
  assert.match(doc.getElementById("job-sheet-status").textContent, /Allow pop-ups/);
  dom_close(doc);
});

function dom_close(doc) {
  if (doc.defaultView && doc.defaultView.close) doc.defaultView.close();
}