"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { parseReplayInput, formatReplayStatus } = require("./replay_ui.js");

test("parseReplayInput accepts ReplayBundle and raw TrafficEntry[]", () => {
  const bundleCfg = parseReplayInput(JSON.stringify({
    version: 1,
    captured_at: "2026-12-22T00:00:00Z",
    entries: [{ seq: 1, target: 0x12, request: "22 F1 90", response: "62 F1 90 AA", ok: true }],
  }));
  assert.equal(bundleCfg.kind, "replay");
  assert.equal(bundleCfg.entries.length, 1);
  assert.equal(bundleCfg.entries[0].request, "22 F1 90");

  const arrayCfg = parseReplayInput(JSON.stringify([
    { target: 0x12, request: "01 0C", response: "41 0C 0B B8", ok: true },
  ]));
  assert.equal(arrayCfg.kind, "replay");
  assert.equal(arrayCfg.entries[0].seq, 1);
});

test("parseReplayInput rejects empty or invalid JSON", () => {
  assert.throws(() => parseReplayInput(""), /empty/i);
  assert.throws(() => parseReplayInput("{bad"), /Invalid replay JSON/i);
  assert.throws(() => parseReplayInput("[]"), /no traffic entries/i);
});

test("formatReplayStatus formats cursor, target, request, and outcome", () => {
  const text = formatReplayStatus({
    cursor: 0,
    total: 3,
    current: { target: 0x12, request: "01 0C", response: "41 0C 0B B8", ok: true },
  });
  assert.equal(text, "Replay 1/3 — 0x12 [01 0C] → 41 0C 0B B8");

  const errText = formatReplayStatus({
    cursor: 1,
    total: 2,
    current: { target: 0x12, request: "22 F1 90", response: "", ok: false, detail: "Timeout" },
  });
  assert.equal(errText, "Replay 2/2 — 0x12 [22 F1 90] → ERR: Timeout");
});
