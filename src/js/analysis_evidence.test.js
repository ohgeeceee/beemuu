"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const evidence = require("./analysis_evidence.js");

test("log evidence names channels, sample windows, replay, and stale inputs", () => {
  const series = new Map([
    ["rpm", { unit: "rpm", data: [{ x: 4, y: 800 }, { x: 1, y: 700 }, { x: 9, y: 900 }] }],
    ["coolant", { unit: "C", stale: true, data: [] }],
  ]);
  const result = evidence.seriesEvidence(series, { title: "Signal integrity", replay: true });
  assert.equal(result.source, "Loaded snapshot / replay");
  assert.equal(result.records, 3);
  assert.deepEqual(result.timeWindow, { start: 1, end: 9, unit: "seconds in log" });
  assert.deepEqual(result.channels[0], { id: "rpm", label: "rpm", unit: "rpm", samples: 3, start: 1, end: 9, stale: false });
  assert.match(result.missing.join(" "), /coolant: no samples/);
  assert.match(result.missing.join(" "), /coolant: marked stale/);
});

test("record evidence preserves invalid-input gaps", () => {
  const result = evidence.recordEvidence({ records: 2, missing: ["line 3: bad date"], timeWindow: { start: "2026-01-01", end: "2026-02-01", unit: "" } });
  assert.equal(result.records, 2);
  assert.deepEqual(result.missing, ["line 3: bad date"]);
});

function bootV4({ replay = false } = {}) {
  const root = path.resolve(__dirname, "../..");
  const html = fs.readFileSync(path.join(root, "src/index.html"), "utf8");
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "http://localhost/" });
  const { window } = dom;
  window.beeemuuV3 = {
    logSeries: () => new Map([
      ["rpm", { unit: "rpm", data: [{ x: 0, y: 800 }, { x: 1, y: 850 }, { x: 2, y: 900 }] }],
      ["coolant", { unit: "C", data: [{ x: 0, y: 80 }, { x: 1, y: 81 }, { x: 2, y: 82 }] }],
    ]),
    isReplay: () => replay,
    onData: () => {},
  };
  for (const name of ["analysis_evidence.js", "signal_quality.js", "drive_cycle.js", "fleet_dashboard.js", "service_provenance.js", "sensor_plausibility.js", "opinion_consensus.js", "plugin_capabilities.js", "plugin_capability_bridge.js", "v4_ui.js"]) {
    window.eval(fs.readFileSync(path.join(root, "src/js", name), "utf8"));
  }
  window.beeemuuV4UI.mountAll();
  return { dom, window, doc: window.document };
}

test("a real panel exposes its actual channels and replay time window", () => {
  const { dom, doc } = bootV4({ replay: true });
  doc.getElementById("v4-signal-run").click();
  const details = doc.getElementById("v4-signal-body").nextElementSibling;
  assert.equal(details.tagName, "DETAILS");
  assert.match(details.textContent, /Loaded snapshot \/ replay/);
  assert.match(details.textContent, /rpm \(3 samples, 0–2 s, rpm\)/);
  assert.match(details.textContent, /Capture-time freshness is not retained/);
  dom.window.close();
});

test("manual analysis exposes parsed record ranges and rejected lines", () => {
  const { dom, doc } = bootV4();
  const input = doc.getElementById("v4-prov-input");
  input.value = "2026-01-01 | 10000 | 20 | oil\nnot-a-date | 11000 | 30 | filters";
  doc.getElementById("v4-prov-run").click();
  const details = doc.getElementById("v4-prov-body").nextElementSibling;
  assert.match(details.textContent, /Records: 1/);
  assert.match(details.textContent, /2026-01-01–2026-01-01/);
  assert.match(details.textContent, /date must be YYYY-MM-DD/);
  assert.match(details.textContent, /missing receipts/);
  dom.window.close();
});

test("evidence text cannot inject markup from a channel name", () => {
  const dom = new JSDOM("<div id='body'></div>", { url: "http://localhost/" });
  const body = dom.window.document.getElementById("body");
  const publish = evidence.attach(body, "Test");
  assert.equal(evidence.attach(body, "Test"), publish, "remounting must reuse the evidence view");
  publish(evidence.seriesEvidence(new Map([["<img src=x>", { label: "<img src=x onerror=alert(1)>", data: [] }]]), {}));
  assert.equal(dom.window.document.querySelectorAll("img").length, 0);
  assert.match(body.nextElementSibling.textContent, /<img src=x/);
  dom.window.close();
});
