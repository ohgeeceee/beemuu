"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildServiceBaySummary,
  classifyMaintenanceItem,
} = require("./service_bay_view.js");

test("classifyMaintenanceItem marks overdue, due_soon, and ok deterministically", () => {
  assert.equal(classifyMaintenanceItem({ id: "engine_oil", remaining_km: -500 }), "overdue");
  assert.equal(classifyMaintenanceItem({ id: "front_brake", remaining_km: 1200 }), "due_soon");
  assert.equal(classifyMaintenanceItem({ id: "brake_fluid", remaining_months: 1 }), "due_soon");
  assert.equal(classifyMaintenanceItem({ id: "rear_brake", remaining_km: 15000 }), "ok");
  assert.equal(classifyMaintenanceItem({ id: "unknown" }), "unknown");
});

test("buildServiceBaySummary correlates CBS, recurring DTCs, and freeze-frame context read-only", () => {
  const summary = buildServiceBaySummary({
    cbsItems: [
      { id: "engine_oil", label: "Engine oil", remaining_km: -200 },
      { id: "front_brake", label: "Front brake pads", remaining_km: 1500 },
    ],
    dtcs: [
      {
        code: "P0300",
        text: "Random misfire detected",
        freeze_frame: [{ label: "RPM", value: "750" }, { label: "Coolant", value: "88 C" }],
      },
      { code: "P0171", text: "System too lean" },
    ],
    recurringCallouts: [
      { code: "P0300", occurrences: 3, last_seen_human: "2d ago", same_address: true },
    ],
    address: 0x12,
  });

  assert.equal(summary.readOnly, true);
  assert.equal(summary.attentionLevel, "action_needed");
  assert.equal(summary.maintenance.length, 2);
  assert.equal(summary.maintenance[0].status, "overdue");
  assert.equal(summary.faults.length, 2);
  assert.equal(summary.faults[0].code, "P0300");
  assert.equal(summary.faults[0].recurring.occurrences, 3);
  assert.equal(summary.faults[0].freezeFrame.length, 2);
  assert.ok(summary.limitations.some((l) => l.includes("P0171") && l.includes("freeze-frame")));
});

test("buildServiceBaySummary reports insufficient_data when no CBS or DTC inputs are present", () => {
  const summary = buildServiceBaySummary({});
  assert.equal(summary.readOnly, true);
  assert.equal(summary.attentionLevel, "insufficient_data");
  assert.equal(summary.maintenance.length, 0);
  assert.equal(summary.faults.length, 0);
  assert.ok(summary.limitations.length >= 2);
});

test("correlateFreezeFrames detects persistent faults and sensor drift across scans", () => {
  const { correlateFreezeFrames, formatServiceBayText } = require("./service_bay_view.js");
  const corr = correlateFreezeFrames(
    [
      { code: "P0300", freezeFrame: [{ label: "RPM", value: "750" }, { label: "Coolant", value: "92 C" }] },
      { code: "P0171", freezeFrame: [] },
    ],
    [
      { code: "P0300", freezeFrame: [{ label: "RPM", value: "750" }, { label: "Coolant", value: "45 C" }] },
    ]
  );

  assert.equal(corr[0].code, "P0300");
  assert.equal(corr[0].status, "persistent");
  assert.deepEqual(corr[0].deltas, [{ label: "Coolant", before: "45 C", after: "92 C" }]);
  assert.equal(corr[1].status, "new");

  const text = formatServiceBayText(buildServiceBaySummary({ dtcs: [{ code: "P0300", text: "Misfire" }] }));
  assert.match(text, /read-only/);
  assert.match(text, /P0300/);
});
