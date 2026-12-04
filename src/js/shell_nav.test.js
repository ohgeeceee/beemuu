"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const shell = require("./shell_nav.js");

test("nav groups follow the declared order and carry their views", () => {
  const groups = shell.navGroups();
  assert.deepEqual(groups.map(group => group.id), ["diagnose", "data", "vehicle", "extend"]);
  assert.deepEqual(groups[0].views.map(view => view.view), ["vehicle", "diagnostics", "service"]);
  assert.deepEqual(groups[3].views.map(view => view.view), ["plugins"]);
  for (const group of groups) {
    assert.ok(group.label && group.hint, `${group.id} has a label and hint`);
    assert.ok(group.views.every(view => view.label), `${group.id} views have labels`);
  }
});

test("nav groups filter to the views the DOM actually offers and drop empty groups", () => {
  const groups = shell.navGroups(["vehicle", "info", "plugins"]);
  assert.deepEqual(groups.map(group => group.id), ["diagnose", "vehicle", "extend"]);
  assert.deepEqual(groups.map(group => group.views.length), [1, 1, 1]);
  assert.deepEqual(shell.navGroups([]), []);
});

test("every known view maps to exactly one group and an unknown view maps to none", () => {
  const seen = new Set();
  for (const entry of shell.VIEWS) {
    const group = shell.groupForView(entry.view);
    assert.ok(group, `${entry.view} has a group`);
    seen.add(group.id);
  }
  assert.deepEqual([...seen].sort(), ["data", "diagnose", "extend", "vehicle"]);
  assert.equal(shell.groupForView("not-a-view"), null);
  assert.equal(shell.viewInfo("not-a-view"), null);
});

test("commands cover the offered views plus the supplied actions and skip unknown views", () => {
  const commands = shell.buildCommands({
    views: ["vehicle", "plugins", "ghost"],
    actions: [{ id: "backup-export", label: "Export workspace backup", hint: "Write one backup file", keywords: ["save"] }],
  });
  assert.deepEqual(commands.map(command => command.id), ["view:vehicle", "view:plugins", "action:backup-export"]);
  assert.deepEqual(commands[0].run, { type: "view", view: "vehicle" });
  assert.deepEqual(commands[2].run, { type: "click", target: "backup-export" });
  assert.ok(commands[0].keywords.includes("scan"), "view keywords come from the model");
  assert.ok(commands[2].keywords.includes("save"), "action keywords survive");
});

test("buildCommands ignores malformed actions instead of inventing targets", () => {
  const commands = shell.buildCommands({ views: ["live"], actions: [null, {}, { label: "no id" }] });
  assert.deepEqual(commands.map(command => command.id), ["view:live"]);
});

test("search ranks an exact label above a prefix, a prefix above a substring, and both above a subsequence", () => {
  const commands = shell.buildCommands({ views: ["vehicle", "live", "logging", "explorer"] });
  const first = shell.search(commands, "live");
  assert.equal(first[0].id, "view:live", "exact label wins");

  const logging = shell.search(commands, "log");
  assert.equal(logging[0].id, "view:logging", "a prefix beats a later substring");

  assert.equal(shell.search(commands, "csv")[0].id, "view:logging", "a keyword-only match still ranks the right view");
  assert.equal(shell.search(commands, "hunt")[0].id, "view:explorer", "keywords from the model reach the palette");

  const byKeyword = shell.search(commands, "faults");
  assert.equal(byKeyword[0].id, "view:vehicle", "a keyword match finds the view");

  const subsequenceOnly = shell.search(commands, "lgng");
  assert.equal(subsequenceOnly[0].id, "view:logging", "subsequence still finds the label");
});

test("search is bounded, order-stable, and returns nothing for an unmatched query", () => {
  const commands = shell.buildCommands({ views: ["vehicle", "live", "logging", "explorer", "info"] });
  assert.equal(shell.search(commands, "", { limit: 3 }).length, 3);
  assert.deepEqual(shell.search(commands, "", { limit: 3 }).map(command => command.id),
    ["view:vehicle", "view:live", "view:logging"], "an empty query keeps rail order");
  assert.deepEqual(shell.search(commands, "zzzzzz"), []);
  assert.deepEqual(shell.search(commands, "e", { limit: 2 }).length, 2);
});

test("scoreText rejects what it cannot match and rewards word starts", () => {
  assert.equal(shell.scoreText("Vehicle Test", "zz"), null);
  assert.equal(shell.scoreText("", "a"), null);
  assert.ok(shell.scoreText("Vehicle Test", "vehicle") > shell.scoreText("Vehicle Test", "test"));
  assert.ok(shell.scoreText("live data", "data") > shell.scoreText("live data", "ata"));
});

test("shortcut reference names the shell keys and nothing it does not own", () => {
  const keys = shell.shortcuts().map(entry => entry.keys);
  for (const expected of ["Ctrl K", "Ctrl B", "Ctrl 1…9", "Ctrl Shift D", "?", "Esc"]) {
    assert.ok(keys.includes(expected), `shortcut reference lists ${expected}`);
  }
  assert.ok(shell.shortcuts().every(entry => entry.label));
});

test("the shell preference shape accepts only what it understands and degrades to defaults", () => {
  assert.deepEqual(shell.normalizeShell(null), { navCollapsed: false, density: "comfortable", paletteSeen: false });
  assert.deepEqual(shell.normalizeShell("nope"), shell.defaults());
  assert.deepEqual(shell.normalizeShell([1, 2]), shell.defaults());
  assert.deepEqual(
    shell.normalizeShell({ navCollapsed: true, density: "compact" }),
    { navCollapsed: true, density: "compact", paletteSeen: false }
  );
  assert.equal(shell.normalizeShell({ density: "ultra" }).density, "comfortable");
  assert.equal(shell.normalizeShell({ navCollapsed: "yes" }).navCollapsed, false);
});

test("a serialized shell state round-trips and stays inside its byte cap", () => {
  const text = shell.serializeShell({ navCollapsed: true, density: "compact", paletteSeen: true });
  assert.deepEqual(shell.normalizeShell(JSON.parse(text)), { navCollapsed: true, density: "compact", paletteSeen: true });
  assert.ok(shell.byteLength(text) <= shell.MAX_SHELL_BYTES, "default state fits the cap");
  assert.ok(shell.byteLength(shell.serializeShell(shell.defaults())) < shell.MAX_SHELL_BYTES);
});
