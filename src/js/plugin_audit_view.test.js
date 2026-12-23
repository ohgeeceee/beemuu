"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { summarizePluginAudit } = require("./plugin_audit_view.js");

test("summarizePluginAudit tracks pinned author keys and refused/revoked events", () => {
  const report = summarizePluginAudit({
    installed: [
      {
        manifest: { id: "demo-pack", version: "1.2.0", author: "Alice", capabilities: ["read-vin"] },
        enabled: true,
        authorKey: "1111222233334444",
      },
      {
        manifest: { id: "legacy-pack", version: "1.0.0", author: "Bob", capabilities: [] },
        enabled: false,
      },
    ],
    auditEvents: [
      { type: "call", pluginId: "demo-pack", capability: "read-vin", outcome: "allowed" },
      { type: "call", pluginId: "demo-pack", capability: "read-dtc", outcome: "refused" },
      { type: "revoke", pluginId: "demo-pack", capability: "read-vin", outcome: "revoked" },
    ],
  });

  assert.equal(report.plugins.length, 2);
  assert.equal(report.plugins[0].pinnedKey, "1111222233334444");
  assert.equal(report.plugins[1].pinnedKey, null);
  assert.equal(report.events.length, 3);
  assert.match(report.summary, /2 plugin\(s\) \(1 key-pinned\), 3 audit event\(s\) \(2 refused\/revoked\)/);
});

test("summarizePluginAudit handles empty inputs cleanly", () => {
  const report = summarizePluginAudit();
  assert.equal(report.plugins.length, 0);
  assert.equal(report.events.length, 0);
  assert.match(report.summary, /0 plugin\(s\)/);
});
