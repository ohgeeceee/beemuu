"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.resolve(__dirname, "..", "..");
const HTML = fs.readFileSync(path.join(ROOT, "src/index.html"), "utf8");
const load = (window, name) => window.eval(fs.readFileSync(path.join(ROOT, "src/js", name), "utf8"));

function boot(shellState) {
  const dom = new JSDOM(HTML, { runScripts: "outside-only", url: "http://localhost/" });
  const { window } = dom;
  window.TextEncoder = TextEncoder;
  if (shellState !== undefined) {
    window.localStorage.setItem("beeemuu.shell.v1", typeof shellState === "string" ? shellState : JSON.stringify(shellState));
  }
  load(window, "shell_nav.js");
  load(window, "shell_boot.js");
  return { dom, window, doc: window.document, shell: window.beeemuuShell };
}

const press = (window, init) => window.document.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, ...init }));
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test("the rail gains one group label per group, in order, before its first tab", () => {
  const { doc, dom } = boot();
  const labels = [...doc.querySelectorAll(".nav-group")];
  assert.deepEqual(labels.map(label => label.textContent), ["Diagnose", "Data", "Vehicle", "Extend"]);
  assert.deepEqual(labels.map(label => label.dataset.group), ["diagnose", "data", "vehicle", "extend"]);

  const rail = doc.querySelector(".tabbar");
  const order = [...rail.children].map(node => node.dataset.group || node.dataset.view);
  assert.deepEqual(order, [
    "diagnose", "vehicle", "diagnostics", "service",
    "data", "live", "logging", "explorer",
    "vehicle", "info", "snapshots",
    "extend", "plugins",
  ]);
  assert.equal(doc.querySelectorAll(".tab").length, 9, "no tab was added or removed");
  dom.window.close();
});

test("a group label hides when the current mode hides every tab in it", async () => {
  const { doc, dom } = boot();
  const diagnose = doc.querySelector('.nav-group[data-group="diagnose"]');
  const diagnoseTabs = ["vehicle", "diagnostics", "service"].map(view => doc.querySelector(`.tab[data-view="${view}"]`));

  for (const tab of diagnoseTabs.slice(1)) tab.classList.add("hidden");
  await settle();
  assert.equal(diagnose.classList.contains("hidden"), false, "one visible tab keeps the group label");

  for (const tab of diagnoseTabs) tab.classList.add("hidden");
  await settle();
  assert.equal(diagnose.classList.contains("hidden"), true, "a fully hidden group loses its label");

  diagnoseTabs[0].classList.remove("hidden");
  await settle();
  assert.equal(diagnose.classList.contains("hidden"), false, "unhiding a tab brings the label back");
  dom.window.close();
});

test("the rail toggle flips the saved state and survives a reboot", () => {
  const first = boot();
  assert.equal(first.doc.body.dataset.nav, "expanded");
  first.doc.getElementById("shell-rail-toggle").click();
  assert.equal(first.doc.body.dataset.nav, "collapsed");
  assert.equal(first.doc.getElementById("shell-rail-toggle").getAttribute("aria-expanded"), "false");
  const saved = first.window.localStorage.getItem("beeemuu.shell.v1");
  assert.deepEqual(JSON.parse(saved), { navCollapsed: true, density: "comfortable", paletteSeen: false });
  first.dom.window.close();

  const second = boot(saved);
  assert.equal(second.doc.body.dataset.nav, "collapsed", "collapsed rail is restored");
  second.doc.getElementById("shell-rail-toggle").click();
  assert.equal(second.doc.body.dataset.nav, "expanded");
  second.dom.window.close();
});

test("density toggles from the command bar and from Ctrl+Shift+D, and persists", () => {
  const { doc, window, dom } = boot();
  assert.equal(doc.body.dataset.density, "comfortable");
  doc.getElementById("shell-density").click();
  assert.equal(doc.body.dataset.density, "compact");
  assert.equal(doc.getElementById("shell-density").getAttribute("aria-pressed"), "true");
  assert.equal(doc.getElementById("shell-density").textContent, "◧ Compact");

  press(window, { key: "D", ctrlKey: true, shiftKey: true });
  assert.equal(doc.body.dataset.density, "comfortable");
  assert.equal(JSON.parse(window.localStorage.getItem("beeemuu.shell.v1")).density, "comfortable");
  dom.window.close();
});

test("Ctrl+K opens the palette, search ranks a view, and Enter runs it", () => {
  const { doc, window, dom } = boot();
  const clicks = [];
  doc.querySelectorAll(".tab").forEach(tab => tab.addEventListener("click", () => clicks.push(tab.dataset.view)));

  press(window, { key: "k", ctrlKey: true });
  assert.equal(doc.getElementById("shell-palette").classList.contains("hidden"), false, "palette opens");
  assert.equal(doc.activeElement, doc.getElementById("shell-palette-input"), "the search field takes focus");
  assert.equal(JSON.parse(window.localStorage.getItem("beeemuu.shell.v1")).paletteSeen, true, "palette use is remembered");

  const input = doc.getElementById("shell-palette-input");
  input.value = "faults";
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  const firstRow = doc.querySelector(".shell-result");
  assert.equal(firstRow.dataset.command, "view:vehicle", "keyword search finds Vehicle Test");
  assert.equal(firstRow.getAttribute("aria-selected"), "true");

  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  assert.equal(doc.getElementById("shell-palette").classList.contains("hidden"), true, "Enter closes the palette");
  assert.deepEqual(clicks, ["vehicle"], "Enter switched the view");
  dom.window.close();
});

test("palette arrow keys move the selection and Esc closes without running anything", () => {
  const { doc, window, dom } = boot();
  const clicks = [];
  doc.querySelectorAll(".tab").forEach(tab => tab.addEventListener("click", () => clicks.push(tab.dataset.view)));

  window.beeemuuShell.openPalette();
  const rows = () => [...doc.querySelectorAll(".shell-result")];
  assert.equal(rows()[0].getAttribute("aria-selected"), "true");
  doc.getElementById("shell-palette-input").dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  assert.equal(rows()[1].getAttribute("aria-selected"), "true");
  assert.equal(rows()[0].getAttribute("aria-selected"), "false");

  press(window, { key: "Escape" });
  assert.equal(doc.getElementById("shell-palette").classList.contains("hidden"), true);
  assert.deepEqual(clicks, [], "Esc ran nothing");
  dom.window.close();
});

test("the palette offers existing controls as actions and drops disabled ones", () => {
  const { doc, window, dom } = boot();
  window.beeemuuShell.openPalette();
  const ids = window.beeemuuShell.commands().map(command => command.id);
  assert.ok(ids.includes("action:backup-export"), "the backup export control is offered");
  assert.ok(ids.includes("action:btn-about"), "the About control is offered");
  assert.ok(!ids.includes("action:not-a-control"), "unknown controls are never invented");

  doc.getElementById("backup-export").disabled = true;
  const after = window.beeemuuShell.commands().map(command => command.id);
  assert.ok(!after.includes("action:backup-export"), "a disabled control is not offered");
  dom.window.close();
});

test("running an action switches to its view before clicking the control", () => {
  const { doc, window, dom } = boot();
  const events = [];
  doc.querySelector('.tab[data-view="info"]').addEventListener("click", () => events.push("view:info"));
  doc.getElementById("backup-export").addEventListener("click", () => events.push("action:backup-export"));

  const command = window.beeemuuShell.commands().find(entry => entry.id === "action:backup-export");
  assert.ok(command, "the action exists");
  window.beeemuuShell.openPalette();
  doc.getElementById("shell-palette-input").value = "export a workspace backup";
  doc.getElementById("shell-palette-input").dispatchEvent(new window.Event("input", { bubbles: true }));
  doc.getElementById("shell-palette-input").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

  assert.deepEqual(events, ["view:info", "action:backup-export"]);
  dom.window.close();
});

test("the shortcut reference opens with ? and lists the shell keys", () => {
  const { doc, window, dom } = boot();
  press(window, { key: "?", shiftKey: true });
  assert.equal(doc.getElementById("shell-shortcuts").classList.contains("hidden"), false);
  const keys = [...doc.querySelectorAll(".shell-shortcut-keys")].map(node => node.textContent);
  assert.deepEqual(keys, ["Ctrl K", "Ctrl B", "Ctrl 1…9", "Ctrl Shift D", "?", "Esc"]);
  assert.ok(doc.querySelectorAll(".shell-shortcut-label").length === keys.length, "every key has a label");

  press(window, { key: "Escape" });
  assert.equal(doc.getElementById("shell-shortcuts").classList.contains("hidden"), true);
  dom.window.close();
});

test("Ctrl+number jumps to the nth visible view and ignores hidden tabs", () => {
  const { doc, window, dom } = boot();
  const clicks = [];
  doc.querySelectorAll(".tab").forEach(tab => tab.addEventListener("click", () => clicks.push(tab.dataset.view)));

  press(window, { key: "2", ctrlKey: true });
  assert.deepEqual(clicks, ["diagnostics"], "the second rail entry is Diagnostics");

  doc.querySelector('.tab[data-view="diagnostics"]').classList.add("hidden");
  clicks.length = 0;
  press(window, { key: "2", ctrlKey: true });
  assert.deepEqual(clicks, ["service"], "hidden views are skipped");
  dom.window.close();
});

test("a corrupt or partial shell store degrades to defaults instead of a broken shell", () => {
  const corrupt = boot("{not json");
  assert.equal(corrupt.doc.body.dataset.nav, "expanded");
  assert.equal(corrupt.doc.body.dataset.density, "comfortable");
  corrupt.dom.window.close();

  const partial = boot({ density: "ultra", navCollapsed: "yes" });
  assert.equal(partial.doc.body.dataset.nav, "expanded", "a bad boolean is ignored");
  assert.equal(partial.doc.body.dataset.density, "comfortable", "an unknown density is ignored");
  const state = partial.shell.state;
  assert.equal(state.navCollapsed, false);
  assert.equal(state.density, "comfortable");
  assert.equal(state.paletteSeen, false);
  partial.dom.window.close();
});
