"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const api = require("./repair_job_sheet.js");

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function makeCheck(overrides) {
  const check = {
    id: "repair-1",
    vehicleId: "veh-1",
    note: "Replace coolant sensor",
    createdAt: "2027-01-01T10:00:00.000Z",
    before: {
      capturedAt: "2027-01-01T09:00:00.000Z",
      values: [
        { id: "coolant", label: "Coolant", value: 20, unit: "C" },
        { id: "rpm", label: "RPM", value: 800, unit: "rpm" }
      ],
      modules: [{ name: "DME", address: 1, dtcs: [{ code: "P0101", text: "Mass air flow low" }] }]
    },
    after: {
      capturedAt: "2027-01-01T11:00:00.000Z",
      values: [
        { id: "coolant", label: "Coolant", value: 90, unit: "C" },
        { id: "rpm", label: "RPM", value: 850, unit: "rpm" }
      ],
      modules: [{ name: "DME", address: 1, dtcs: [] }]
    },
    faults: {
      cleared: [{ code: "P0101", module: "DME", text: "Mass air flow low" }],
      remaining: [],
      newFaults: []
    },
    values: [
      { id: "coolant", label: "Coolant", unit: "C", before: 20, after: 90, comparable: true, delta: 70 },
      { id: "rpm", label: "RPM", unit: "rpm", before: 800, after: 850, comparable: true, delta: 50 }
    ],
    conditions: {
      status: "mismatched",
      pairs: 2,
      mismatches: ["Coolant temperature crosses the cold/warm boundary: 20 °C vs 90 °C"],
      missing: [],
      summary: "Operating conditions differ; this is not a like-for-like repair comparison."
    },
    assessment: "evidence-comparison-only"
  };
  return overrides ? Object.assign(check, overrides) : check;
}

function build(check, vehicle, extra) {
  return api.buildJobSheet(Object.assign({ check: check, vehicle: vehicle || { label: "E90", vin: "WBA00000000000001", model: "330i" } }, extra || {}));
}

test("build assembles vehicle, note, conditions, faults and values", () => {
  const doc = build(makeCheck());
  assert.equal(doc.vehicle.label, "E90");
  assert.equal(doc.vehicle.vin, "WBA00000000000001");
  assert.equal(doc.vehicle.model, "330i");
  assert.equal(doc.note, "Replace coolant sensor");
  assert.equal(doc.conditions.status, "mismatched");
  assert.equal(doc.conditions.pairs, 2);
  assert.equal(doc.faults.cleared.length, 1);
  assert.equal(doc.values.length, 2);
  assert.equal(doc.values[0].delta, 70);
});

test("build rejects a check without both scans", () => {
  assert.throws(() => build(Object.assign({}, makeCheck(), { before: null })), /both a baseline and a follow-up/);
  assert.throws(() => api.buildJobSheet({}), /A saved repair check is required/);
});

test("build falls back gracefully for empty optional sections", () => {
  const doc = build(makeCheck({
    faults: { cleared: [], remaining: [], newFaults: [] },
    values: [],
    conditions: { status: "insufficient", pairs: 0, mismatches: [], missing: [], summary: "" }
  }));
  assert.equal(doc.vehicle.label, "E90");
  assert.equal(doc.conditions.summary, api.DEFAULT_LABELS.job_sheet_no_conditions);
  assert.equal(doc.values.length, 0);
});

test("html escapes user text and keeps the disclaimer", () => {
  const doc = build(makeCheck({
    note: "<img src=x onerror=\"alert(1)\">",
    faults: { cleared: [{ code: "P0101", module: "DME", text: "<script>alert(2)</script>" }], remaining: [], newFaults: [] }
  }));
  const html = api.jobSheetHtml(doc);
  assert.ok(!html.includes("<img src=x"), "raw markup must not appear");
  assert.ok(!html.includes("<script>alert(2)</script>"), "raw script must not appear");
  assert.ok(html.includes("&lt;img"), "note should be escaped");
  assert.ok(html.includes("&lt;script&gt;"), "DTC text should be escaped");
  assert.ok(html.includes(api.DEFAULT_LABELS.job_sheet_disclaimer));
  assert.ok(html.includes("@page"));
});

test("html shows empty states instead of empty tables", () => {
  const doc = build(makeCheck({
    faults: { cleared: [], remaining: [], newFaults: [] },
    values: []
  }));
  const html = api.jobSheetHtml(doc);
  assert.ok(html.includes(api.DEFAULT_LABELS.job_sheet_no_faults));
  assert.ok(html.includes(api.DEFAULT_LABELS.job_sheet_no_values));
});

test("html renders every fault group with counts", () => {
  const doc = build(makeCheck({
    faults: {
      cleared: [{ code: "P0101", module: "DME" }],
      remaining: [{ code: "P0200", module: "ABS" }],
      newFaults: [{ code: "P0300", module: "DME" }]
    }
  }));
  const html = api.jobSheetHtml(doc);
  assert.ok(html.includes("No longer reported (1)"));
  assert.ok(html.includes("Still reported (1)"));
  assert.ok(html.includes("Newly reported (1)"));
  assert.ok(html.includes("DME P0101"));
  assert.ok(html.includes("ABS P0200"));
});

test("html marks incomparable values instead of inventing a delta", () => {
  const doc = build(makeCheck({
    values: [
      { id: "coolant", label: "Coolant", unit: "C", before: 20, after: 90, comparable: true, delta: 70 },
      { id: "rpm", label: "RPM", unit: "rpm", before: 800, after: null, comparable: false, delta: null }
    ]
  }));
  const html = api.jobSheetHtml(doc);
  assert.ok(html.includes(">70<"));
  assert.ok(html.includes("<td>—</td>"));
});

test("csv is stable, quoted where required and complete", () => {
  const doc = build(makeCheck({
    note: "Sensor, aftermarket \"fitment\"\nsecond line",
    faults: { cleared: [{ code: "P0101", module: "DME", text: "Low, expected \"flow\"" }], remaining: [], newFaults: [] },
    values: [
      { id: "coolant", label: "Coolant", unit: "C", before: 20, after: 90, comparable: true, delta: 70 },
      { id: "rpm", label: "RPM", unit: "rpm", before: 800, after: null, comparable: false, delta: null }
    ]
  }));
  const csv = api.jobSheetCsv(doc);
  const rows = parseCsv(csv);
  assert.deepEqual(rows[0], ["section", "item", "module", "before", "after", "change", "unit", "note"]);
  assert.equal(rows.length, 7);
  assert.ok(rows.some((row) => row[0] === "note" && row[7] === doc.note));
  assert.ok(rows.some((row) => row[0] === "conditions" && row[1] === "mismatched"));
  assert.ok(rows.some((row) => row[0] === "fault" && row[1] === "P0101" && row[2] === "DME" && row[7] === "Low, expected \"flow\""));
  assert.ok(rows.some((row) => row[0] === "value" && row[1] === "RPM" && row[7] === "not comparable"));
});

test("filename uses the vin, a safe slug and the generation date", () => {
  const doc = build(makeCheck(), { label: "E90 X/Drive", vin: "WBA00000000000001" }, { generatedAt: "2027-02-03T04:05:06.000Z" });
  assert.equal(api.jobSheetFilename(doc, "html"), "repair-job-sheet-wba00000000000001-20270203.html");
  assert.equal(api.jobSheetFilename(doc, "../../csv"), "repair-job-sheet-wba00000000000001-20270203.csv");
  assert.equal(api.jobSheetFilename(build(makeCheck(), { label: "../E90/X", vin: "" }, { generatedAt: "2027-01-01T10:00:00.000Z" }), "html"), "repair-job-sheet-e90-x-20270101.html");
});

test("the same inputs produce the same html (no hidden clock)", () => {
  const input = { check: makeCheck(), vehicle: { label: "E90", vin: "WBA1" }, generatedAt: "2027-01-01T10:00:00.000Z" };
  assert.equal(api.jobSheetHtml(api.buildJobSheet(input)), api.jobSheetHtml(api.buildJobSheet(input)));
});

test("custom labels override the defaults", () => {
  const doc = build(makeCheck(), null, { labels: Object.assign({}, api.DEFAULT_LABELS, { job_sheet_conditions: "Betriebsbedingungen" }) });
  assert.ok(api.jobSheetHtml(doc).includes("Betriebsbedingungen"));
});