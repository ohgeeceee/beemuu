"use strict";

/*
 * Shell model — v6.0.0 "Cockpit".
 *
 * The navigation groups, the command model behind the command palette, the
 * shortcut reference, and the shell preference shape. Pure data and pure
 * functions: no DOM, no storage access. `shell_boot.js` wires it to the page,
 * which keeps every rule here testable under node --test.
 *
 * The model is intentionally a description of the app the shell already has.
 * It never invents a view: `shell_boot.js` passes in the views it found in the
 * DOM, and commands for anything absent are never built.
 */

(function (root) {
  const SHELL_KEY = "beeemuu.shell.v1";
  const MAX_SHELL_BYTES = 512;
  const DENSITIES = ["comfortable", "compact"];

  /* DOM order is the rail order. Groups are listed in the order their first
   * view appears, and every view belongs to exactly one group. */
  const GROUPS = Object.freeze([
    { id: "diagnose", label: "Diagnose", hint: "Faults, guided tests, service functions" },
    { id: "data", label: "Data", hint: "Live values, logs, parameter discovery" },
    { id: "vehicle", label: "Vehicle", hint: "Identity, records, saved sessions" },
    { id: "extend", label: "Extend", hint: "Community plugins and data packs" },
  ]);

  const VIEWS = Object.freeze([
    { view: "vehicle", group: "diagnose", label: "Vehicle Test", hint: "Scan modules and read fault memory",
      keywords: ["scan", "fault", "faults", "dtc", "code", "codes", "ecu", "module", "modules", "read"] },
    { view: "diagnostics", group: "diagnose", label: "Diagnostics", hint: "Run one diagnostic job against one ECU",
      keywords: ["job", "analysis", "case", "guided", "test", "plan"] },
    { view: "service", group: "diagnose", label: "Service Functions", hint: "Battery registration, CBS reset, adaptations",
      keywords: ["service", "reset", "cbs", "battery", "registration", "dpf", "adaptation"] },
    { view: "live", group: "data", label: "Live Data", hint: "Real-time gauges from engine profiles",
      keywords: ["gauge", "gauges", "live", "realtime", "telemetry", "pid", "did", "stream"] },
    { view: "logging", group: "data", label: "Logging", hint: "Record, replay, compare and export sessions",
      keywords: ["log", "record", "replay", "session", "csv", "export", "capture"] },
    { view: "explorer", group: "data", label: "Parameter Explorer", hint: "Probe local IDs and DIDs for new parameters",
      keywords: ["explorer", "probe", "parameter", "local id", "did", "hunt", "discover"] },
    { view: "info", group: "vehicle", label: "Vehicle Info", hint: "VIN, mileage, Garage, cases, backup",
      keywords: ["vin", "mileage", "odometer", "garage", "record", "backup", "restore", "cases"] },
    { view: "snapshots", group: "vehicle", label: "Snapshots", hint: "Open, compare and share saved sessions",
      keywords: ["snapshot", "compare", "diff", "share", "file"] },
    { view: "plugins", group: "extend", label: "Plugins", hint: "Install, enable and inspect community packages",
      keywords: ["plugin", "plugins", "marketplace", "package", "install", "community"] },
  ]);

  const BY_VIEW = new Map(VIEWS.map(entry => [entry.view, entry]));
  const BY_GROUP = new Map(GROUPS.map(entry => [entry.id, entry]));

  function viewInfo(view) {
    return BY_VIEW.get(view) || null;
  }

  function groupForView(view) {
    const info = BY_VIEW.get(view);
    return info ? BY_GROUP.get(info.group) || null : null;
  }

  /* Navigation model for the rail: groups in order, each with the views that
   * belong to it, filtered to `views` when the caller passes the live list. */
  function navGroups(views) {
    const allow = views ? new Set(views) : null;
    return GROUPS.map(group => ({
      id: group.id,
      label: group.label,
      hint: group.hint,
      views: VIEWS.filter(entry => entry.group === group.id && (!allow || allow.has(entry.view)))
        .map(entry => ({ view: entry.view, label: entry.label, hint: entry.hint })),
    })).filter(group => group.views.length > 0);
  }

  /* Commands for the palette. `views` is what the DOM actually offers;
   * `actions` are {id,label,hint,keywords} entries the boot module builds from
   * controls it knows exist and are usable. */
  function buildCommands(options) {
    const opts = options || {};
    const commands = [];
    for (const view of opts.views || []) {
      const info = BY_VIEW.get(view);
      if (!info) continue;
      const group = BY_GROUP.get(info.group);
      commands.push({
        id: `view:${view}`,
        kind: "view",
        label: info.label,
        hint: info.hint || (group ? group.hint : ""),
        keywords: [view, group ? group.label : ""].concat(info.keywords || []),
        run: { type: "view", view },
      });
    }
    for (const action of opts.actions || []) {
      if (!action || !action.id) continue;
      commands.push({
        id: `action:${action.id}`,
        kind: "action",
        label: String(action.label || action.id),
        hint: String(action.hint || ""),
        keywords: [String(action.id)].concat(action.keywords || []),
        run: { type: "click", target: action.id },
      });
    }
    return commands;
  }

  /* Substring first, then word-start, then subsequence. Returns null when the
   * query cannot be found at all, so callers can filter without guessing. */
  function scoreText(text, query) {
    const haystack = String(text || "").toLowerCase();
    const needle = String(query || "").toLowerCase().trim();
    if (!needle) return 0;
    if (!haystack) return null;
    const direct = haystack.indexOf(needle);
    if (direct === 0) return 120;
    if (direct > 0) {
      const wordStart = haystack.slice(0, direct).endsWith(" ") || /[^a-z0-9]$/.test(haystack.slice(0, direct));
      return (wordStart ? 100 : 70) - Math.min(direct, 20);
    }
    let cursor = 0;
    let streak = 0;
    let bestStreak = 0;
    for (const character of needle) {
      const found = haystack.indexOf(character, cursor);
      if (found === -1) return null;
      streak = found === cursor ? streak + 1 : 1;
      bestStreak = Math.max(bestStreak, streak);
      cursor = found + 1;
    }
    return 20 + bestStreak;
  }

  function scoreCommand(command, query) {
    const fields = [[command.label, 1], [command.hint, 0.7]];
    for (const keyword of command.keywords || []) fields.push([keyword, 0.9]);
    let best = null;
    for (const [text, weight] of fields) {
      const score = scoreText(text, query);
      if (score === null) continue;
      const weighted = score * weight;
      if (best === null || weighted > best) best = weighted;
    }
    return best;
  }

  /* Ranked matches. Ties keep the input order, so views stay in rail order and
   * actions stay in the order the boot module listed them. */
  function search(commands, query, options) {
    const opts = options || {};
    const limit = Number.isFinite(opts.limit) ? opts.limit : 8;
    const trimmed = String(query || "").trim();
    const scored = [];
    (commands || []).forEach((command, index) => {
      const score = trimmed ? scoreCommand(command, trimmed) : 1;
      if (score === null) return;
      scored.push({ command, score, index });
    });
    scored.sort((left, right) => right.score - left.score || left.index - right.index);
    return scored.slice(0, Math.max(1, limit)).map(entry => entry.command);
  }

  const SHORTCUTS = Object.freeze([
    { keys: "Ctrl K", label: "Open the command palette" },
    { keys: "Ctrl B", label: "Collapse or expand the navigation rail" },
    { keys: "Ctrl 1…9", label: "Jump to a navigation item, left to right" },
    { keys: "Ctrl Shift D", label: "Switch comfortable / compact density" },
    { keys: "?", label: "Show this shortcut reference" },
    { keys: "Esc", label: "Close the palette or this reference" },
  ]);

  function shortcuts() {
    return SHORTCUTS.map(entry => ({ keys: entry.keys, label: entry.label }));
  }

  function defaults() {
    return { navCollapsed: false, density: "comfortable", paletteSeen: false };
  }

  /* Accept only the shape this version understands; anything else falls back to
   * defaults rather than half-applying. */
  function normalizeShell(raw) {
    const state = defaults();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return state;
    if (typeof raw.navCollapsed === "boolean") state.navCollapsed = raw.navCollapsed;
    if (DENSITIES.includes(raw.density)) state.density = raw.density;
    if (typeof raw.paletteSeen === "boolean") state.paletteSeen = raw.paletteSeen;
    return state;
  }

  function serializeShell(state) {
    return JSON.stringify(normalizeShell(state));
  }

  function byteLength(text) {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text).length;
    return unescape(encodeURIComponent(text)).length;
  }

  const api = {
    SHELL_KEY, MAX_SHELL_BYTES, DENSITIES, GROUPS, VIEWS, SHORTCUTS,
    navGroups, groupForView, viewInfo, buildCommands, search, scoreText, scoreCommand,
    shortcuts, defaults, normalizeShell, serializeShell, byteLength,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root && typeof window !== "undefined") root.BeemuuShellNav = api;
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : null));
