"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildLogCsv } = require("./csv_log_export.js");
const { parseBeemuuCsv } = require("./log_import_beemuu.js");
const {
  buildReplayBundle,
  parseReplayBundle,
  trafficEntriesToKwpObd2Pack,
} = require("./replay_bundle.js");

test("buildReplayBundle + parseReplayBundle round-trips entries, vehicle, adapter, and csvText", () => {
  const entries = [
    {
      seq: 1,
      t_ms: 120,
      target: 0x12,
      request: "21 01",
      response: "61 01 02 EE",
      ok: true,
      detail: "OK",
      dur_ms: 14,
    },
    {
      seq: 2,
      t_ms: 250,
      target: 0x12,
      request: "21 FF",
      response: "7F 21 12",
      ok: false,
      detail: "NRC 0x12",
      dur_ms: 9,
    },
  ];
  const vehicle = { chassis: "E46", engine: "M54B30", vin: "WBAVB13506KT12345" };
  const adapter = { kind: "kdcan", latency_timer_ms: 1 };
  const csvText = "time_s,Engine speed (rpm)\n0.00,750.00,750.00\n";

  const bundle = buildReplayBundle({ entries, vehicle, adapter, csvText });
  assert.equal(bundle.version, 1);
  assert.equal(typeof bundle.captured_at, "string");
  assert.ok(!Number.isNaN(Date.parse(bundle.captured_at)));

  const parsed = parseReplayBundle(JSON.stringify(bundle));
  assert.equal(parsed.version, 1);
  assert.deepEqual(parsed.entries, entries);
  assert.deepEqual(parsed.vehicle, vehicle);
  assert.deepEqual(parsed.adapter, adapter);
  assert.equal(parsed.csv, csvText);

  assert.throws(() => parseReplayBundle("not-json"));
  assert.throws(() => parseReplayBundle(JSON.stringify({ ...bundle, version: 2 })));
  assert.throws(() => parseReplayBundle(JSON.stringify({ ...bundle, entries: "bad" })));
});

test("redactVin: true strips 17-char vin, preserves wmi + serial_last6, and redacts vin= in embedded csv", () => {
  const fullVin = "WBAVB13506KT12345";
  const csvText = [
    '# beemuu log v1 session_tag="Road test" vin="WBAVB13506KT12345" profile="E46"',
    "time_s,Engine speed (rpm)",
    "0.00,750.00,750.00",
    "",
  ].join("\n");

  const bundle = buildReplayBundle({
    entries: [],
    vehicle: { chassis: "E46", vin: fullVin },
    adapter: { kind: "kdcan", latency_timer_ms: 1 },
    csvText,
    redactVin: true,
  });

  assert.equal("vin" in bundle.vehicle, false);
  assert.equal(bundle.vehicle.wmi, "WBA");
  assert.equal(bundle.vehicle.serial_last6, "T12345");
  assert.ok(!bundle.csv.includes(fullVin), "full VIN must not appear in redacted CSV");
  assert.match(bundle.csv, /vin="\[REDACTED\]"/);
});

test("trafficEntriesToKwpObd2Pack converts TrafficEntry[] into valid schema-kwp-obd2.json records", () => {
  const entries = [
    {
      seq: 1,
      t_ms: 100,
      target: 0x12,
      request: "21 01",
      response: "61 01 02 EE",
      ok: true,
      detail: "",
      dur_ms: 12,
    },
    {
      seq: 2,
      t_ms: 210,
      target: 0x12,
      request: "21 FF",
      response: "7F 21 12",
      ok: false,
      detail: "subFunctionNotSupported",
      dur_ms: 8,
    },
  ];

  const pack = trafficEntriesToKwpObd2Pack(entries, {
    protocol: "kwp2000",
    vehicle: { chassis: "E46", engine: "M54B30" },
    adapter: { kind: "kdcan", latency_timer_ms: 1 },
    source: "beemuu field capture test",
  });

  assert.equal(pack.length, 2);

  const rec0 = pack[0];
  assert.equal(rec0.protocol, "kwp2000");
  assert.match(rec0.target, /^0x[0-9A-Fa-f]{2,4}$/);
  assert.equal(rec0.target, "0x12");
  assert.equal(rec0.request, "21 01");
  assert.ok(typeof rec0.decode === "string" && rec0.decode.length >= 2);
  assert.deepEqual(rec0.response, [0x61, 0x01, 0x02, 0xee]);
  assert.equal(rec0.result, "inconclusive");
  assert.equal(typeof rec0.expected.unit, "string");
  assert.ok("value" in rec0.expected);
  assert.equal(rec0.vehicle.chassis, "E46");
  assert.equal(rec0.adapter.kind, "kdcan");
  assert.ok(rec0.source.length >= 5);
  assert.ok(!Number.isNaN(Date.parse(rec0.captured_at)));

  const rec1 = pack[1];
  assert.equal(rec1.result, "fail");
  assert.equal(rec1.nrc, "0x12");
  assert.equal(rec1.target, "0x12");
  assert.equal(rec1.request, "21 FF");
});

test("buildLogCsv -> buildReplayBundle -> parseReplayBundle -> parseBeemuuCsv preserves sessionTag, bookmarks, and data series", () => {
  const seriesInput = [
    [
      "rpm",
      {
        label: "Engine speed",
        unit: "rpm",
        getAllData: () => [
          { x: 0, y: 750 },
          { x: 0.5, y: 1200 },
        ],
      },
    ],
  ];
  const csvText = buildLogCsv(seriesInput, {
    sessionTag: "Cold start",
    bookmarks: [{ time: 0.5, label: "Throttle tip-in" }],
    metadata: { vin: "WBAVB13506KT12345", profile: "E46" },
  });

  const bundle = buildReplayBundle({
    entries: [],
    vehicle: { chassis: "E46", vin: "WBAVB13506KT12345" },
    adapter: { kind: "kdcan", latency_timer_ms: 1 },
    csvText,
    redactVin: true,
  });

  const parsedBundle = parseReplayBundle(JSON.stringify(bundle));
  const imported = parseBeemuuCsv(parsedBundle.csv);

  assert.equal(imported.sessionTag, "Cold start");
  assert.equal(imported.bookmarks.length, 1);
  assert.equal(imported.bookmarks[0].time, 0.5);
  assert.equal(imported.bookmarks[0].label, "Throttle tip-in");
  assert.ok(imported.series.has("engine_speed"));
  assert.deepEqual(imported.series.get("engine_speed").data, [
    { x: 0, y: 750 },
    { x: 0.5, y: 1200 },
  ]);
});

test("buildReplayBundle with redactVin scrubs raw VIN-read hex responses in entries", () => {
  const vinHex = "57 42 41 56 42 31 33 35 30 36 4B 54 31 32 33 34 35";
  const bundle = buildReplayBundle({
    entries: [
      { seq: 1, target: 0x12, request: "22 F1 90", response: `62 F1 90 ${vinHex}`, ok: true },
      { seq: 2, target: 0x12, request: "1A 90", response: `5A 90 ${vinHex}`, ok: true },
      { seq: 3, target: 0x7e0, request: "09 02", response: `49 02 01 ${vinHex}`, ok: true },
    ],
    redactVin: true,
  });

  assert.equal(bundle.entries[0].response, "62 F1 90 " + Array(17).fill("58").join(" "));
  assert.equal(bundle.entries[1].response, "5A 90 " + Array(17).fill("58").join(" "));
  assert.equal(bundle.entries[2].response, "49 02 01 " + Array(17).fill("58").join(" "));
});

test("trafficEntriesToKwpObd2Pack preserves adapter.kind obd2", () => {
  const pack = trafficEntriesToKwpObd2Pack(
    [{ seq: 1, target: 0x7e0, request: "01 0C", response: "41 0C 0B B8", ok: true }],
    { protocol: "obd2", vehicle: { chassis: "E46" }, adapter: { kind: "obd2" } }
  );
  assert.equal(pack[0].adapter.kind, "obd2");
});
