"use strict";

/*
 * Cockpit shell wiring — v6.0.0.
 *
 * Owns the command bar, the navigation rail's group labels, the command
 * palette, the shortcut reference and the shell preference store. It reads the
 * model from `shell_nav.js` and never invents a view or an action: it only
 * offers what it found in the DOM, and it drives existing controls by clicking
 * them, so no panel code changes for the shell to work.
 *
 * The rail is the existing `.tab` strip. Restoring a saved tab, `applyMode()`
 * hiding tabs, and every `data-view` section keep working untouched.
 */
(function () {
  const model = window.BeemuuShellNav;
  const commandbar = document.querySelector(".shell-commandbar");
  if (!model || !commandbar) return;

  const rail = document.querySelector(".tabbar");
  const railToggle = document.getElementById("shell-rail-toggle");
  const paletteOpen = document.getElementById("shell-palette-open");
  const palette = document.getElementById("shell-palette");
  const paletteClose = document.getElementById("shell-palette-close");
  const paletteInput = document.getElementById("shell-palette-input");
  const paletteResults = document.getElementById("shell-palette-results");
  const shortcutsPanel = document.getElementById("shell-shortcuts");
  const shortcutsOpen = document.getElementById("shell-shortcuts-open");
  const shortcutsClose = document.getElementById("shell-shortcuts-close");
  const shortcutsList = document.getElementById("shell-shortcuts-list");
  const densityButton = document.getElementById("shell-density");

  /* Actions the palette may run. Each is a control that already exists and
   * already has a handler; the shell only reaches it. */
  const ACTIONS = [
    { id: "btn-connect", label: "Connect to the vehicle", hint: "or disconnect the current session", keywords: ["adapter", "session", "cable"] },
    { id: "backup-export", label: "Export a workspace backup", hint: "one versioned JSON file", keywords: ["save", "export", "backup"] },
    { id: "backup-choose", label: "Restore a workspace backup…", hint: "previewed before anything is written", keywords: ["import", "restore", "backup"] },
    { id: "btn-enet-discover", label: "Discover ENET / DoIP vehicles", hint: "UDP broadcast on port 13400", keywords: ["enet", "doip", "discover", "network"] },
    { id: "plugins-marketplace-refresh", label: "Refresh the plugin marketplace", hint: "re-read the community registry", keywords: ["plugins", "refresh", "registry"] },
    { id: "btn-info-share", label: "Open Share / Export actions", hint: "report, snapshot, print", keywords: ["share", "export", "report", "print"] },
    { id: "btn-about", label: "About BeeEmUu", hint: "version, license, updates", keywords: ["about", "version", "license", "update"] },
  ];

  let state = loadState();
  let groupLabels = new Map();
  let matches = [];
  let selected = 0;
  let returnFocus = null;

  /* ---------------- preference store ---------------- */

  function store() {
    try { return window.localStorage || null; } catch (_) { return null; }
  }

  function loadState() {
    const storage = store();
    if (!storage) return model.defaults();
    try { return model.normalizeShell(JSON.parse(storage.getItem(model.SHELL_KEY) || "null")); }
    catch (_) { return model.defaults(); }
  }

  function saveState() {
    const storage = store();
    if (!storage) return;
    const text = model.serializeShell(state);
    if (model.byteLength(text) > model.MAX_SHELL_BYTES) return;
    try { storage.setItem(model.SHELL_KEY, text); } catch (_) { /* quota: shell prefs are not worth failing over */ }
  }

  function applyState() {
    document.body.dataset.nav = state.navCollapsed ? "collapsed" : "expanded";
    document.body.dataset.density = state.density;
    if (railToggle) {
      railToggle.setAttribute("aria-expanded", state.navCollapsed ? "false" : "true");
      railToggle.textContent = state.navCollapsed ? "⟩ Navigation" : "⟨ Navigation";
    }
    if (densityButton) {
      const compact = state.density === "compact";
      densityButton.setAttribute("aria-pressed", compact ? "true" : "false");
      densityButton.textContent = compact ? "◧ Compact" : "◧ Comfortable";
    }
  }

  /* ---------------- rail ---------------- */

  function tabs() {
    return rail ? [...rail.querySelectorAll(".tab[data-view]")] : [];
  }

  function tabFor(view) {
    return tabs().find(tab => tab.dataset.view === view) || null;
  }

  function availableViews() {
    return tabs().filter(tab => !tab.classList.contains("hidden")).map(tab => tab.dataset.view);
  }

  /* Place one label per group, before that group's first tab, and hide a label
   * whose tabs are all hidden by the current mode. */
  function updateGroups() {
    if (!rail) return;
    const groups = model.navGroups();
    for (const group of groups) {
      const views = group.views.map(entry => entry.view);
      let label = groupLabels.get(group.id);
      if (!label) {
        label = document.createElement("div");
        label.className = "nav-group";
        label.dataset.group = group.id;
        label.textContent = group.label;
        label.title = group.hint;
        const anchor = views.map(tabFor).find(Boolean);
        if (!anchor) continue;
        rail.insertBefore(label, anchor);
        groupLabels.set(group.id, label);
      }
      const anyVisible = views.some(view => {
        const tab = tabFor(view);
        return tab && !tab.classList.contains("hidden");
      });
      label.classList.toggle("hidden", !anyVisible);
    }
  }

  function watchTabs() {
    if (!rail || typeof MutationObserver !== "function") return;
    let queued = false;
    const observer = new MutationObserver(() => {
      if (queued) return;
      queued = true;
      Promise.resolve().then(() => { queued = false; updateGroups(); });
    });
    observer.observe(rail, { subtree: true, attributes: true, attributeFilter: ["class"] });
    const mode = document.getElementById("app-mode");
    if (mode) mode.addEventListener("change", () => updateGroups());
  }

  /* ---------------- palette ---------------- */

  function commands() {
    return model.buildCommands({
      views: availableViews(),
      actions: ACTIONS.filter(action => {
        const element = document.getElementById(action.id);
        return element && !element.disabled;
      }),
    });
  }

  function renderResults(query) {
    matches = model.search(commands(), query, { limit: 9 });
    if (selected >= matches.length) selected = 0;
    if (!paletteResults) return;
    paletteResults.replaceChildren();
    if (!matches.length) {
      const empty = document.createElement("li");
      empty.className = "shell-empty";
      empty.textContent = "No view or action matches that.";
      paletteResults.append(empty);
      return;
    }
    matches.forEach((command, index) => {
      const item = document.createElement("li");
      item.className = "shell-result";
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", index === selected ? "true" : "false");
      item.dataset.command = command.id;

      const kind = document.createElement("span");
      kind.className = "shell-result-kind";
      kind.textContent = command.kind === "view" ? "View" : "Action";

      const label = document.createElement("span");
      label.className = "shell-result-label";
      label.textContent = command.label;

      const hint = document.createElement("span");
      hint.className = "shell-result-hint";
      hint.textContent = command.hint;

      item.append(kind, label, hint);
      item.addEventListener("click", () => run(command));
      paletteResults.append(item);
    });
  }

  function moveSelection(delta) {
    if (!matches.length) return;
    selected = (selected + delta + matches.length) % matches.length;
    renderResults(paletteInput ? paletteInput.value : "");
  }

  function run(command) {
    if (!command) return;
    closePalette();
    if (command.run.type === "view") {
      const tab = tabFor(command.run.view);
      if (tab) tab.click();
      return;
    }
    const element = document.getElementById(command.run.target);
    if (!element) return;
    const section = element.closest ? element.closest(".view") : null;
    const view = section && section.id ? section.id.replace(/^view-/, "") : null;
    const tab = view ? tabFor(view) : null;
    if (tab && !tab.classList.contains("active")) tab.click();
    element.click();
  }

  function openPalette() {
    if (!palette) return;
    returnFocus = document.activeElement;
    selected = 0;
    palette.classList.remove("hidden");
    if (paletteInput) { paletteInput.value = ""; paletteInput.focus(); }
    renderResults("");
    if (!state.paletteSeen) { state.paletteSeen = true; saveState(); }
  }

  function closePalette() {
    if (!palette || palette.classList.contains("hidden")) return;
    palette.classList.add("hidden");
    if (returnFocus && typeof returnFocus.focus === "function") returnFocus.focus();
    returnFocus = null;
  }

  /* ---------------- shortcut reference ---------------- */

  function renderShortcuts() {
    if (!shortcutsList) return;
    shortcutsList.replaceChildren();
    for (const entry of model.shortcuts()) {
      const row = document.createElement("li");
      row.className = "shell-shortcut";
      const keys = document.createElement("span");
      keys.className = "shell-shortcut-keys";
      keys.textContent = entry.keys;
      const label = document.createElement("span");
      label.className = "shell-shortcut-label";
      label.textContent = entry.label;
      row.append(keys, label);
      shortcutsList.append(row);
    }
  }

  function openShortcuts() {
    if (!shortcutsPanel) return;
    returnFocus = document.activeElement;
    renderShortcuts();
    shortcutsPanel.classList.remove("hidden");
    if (shortcutsClose) shortcutsClose.focus();
  }

  function closeShortcuts() {
    if (!shortcutsPanel || shortcutsPanel.classList.contains("hidden")) return;
    shortcutsPanel.classList.add("hidden");
    if (returnFocus && typeof returnFocus.focus === "function") returnFocus.focus();
    returnFocus = null;
  }

  function registerShortcutPanel() {
    if (!shortcutsPanel) return;
    renderShortcuts();
  }

  /* ---------------- interactions ---------------- */

  function toggleRail() {
    state.navCollapsed = !state.navCollapsed;
    applyState();
    saveState();
  }

  function toggleDensity() {
    state.density = state.density === "compact" ? "comfortable" : "compact";
    applyState();
    saveState();
  }

  function inField(target) {
    return !!(target && target.matches && target.matches("input, textarea, select, [contenteditable='true']"));
  }

  function onKeydown(event) {
    const mod = event.ctrlKey || event.metaKey;
    if (mod && (event.key === "k" || event.key === "K")) {
      event.preventDefault();
      if (palette && palette.classList.contains("hidden")) openPalette(); else closePalette();
      return;
    }
    if (event.key === "Escape") {
      closePalette();
      closeShortcuts();
      return;
    }
    if (inField(event.target)) return;
    if (mod && (event.key === "b" || event.key === "B")) {
      event.preventDefault();
      toggleRail();
      return;
    }
    if (mod && event.shiftKey && (event.key === "d" || event.key === "D")) {
      event.preventDefault();
      toggleDensity();
      return;
    }
    if (event.key === "?") {
      event.preventDefault();
      if (shortcutsPanel && shortcutsPanel.classList.contains("hidden")) openShortcuts(); else closeShortcuts();
      return;
    }
    if (mod && /^[1-9]$/.test(event.key)) {
      const visible = tabs().filter(tab => !tab.classList.contains("hidden"));
      const tab = visible[Number(event.key) - 1];
      if (tab) { event.preventDefault(); tab.click(); }
    }
  }

  function onPaletteKeydown(event) {
    if (event.key === "ArrowDown") { event.preventDefault(); moveSelection(1); return; }
    if (event.key === "ArrowUp") { event.preventDefault(); moveSelection(-1); return; }
    if (event.key === "Enter") { event.preventDefault(); run(matches[selected]); return; }
    if (event.key !== "Tab" || !palette) return;
    const focusable = [...palette.querySelectorAll("button, input, [tabindex]")];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  function wire() {
    if (railToggle) railToggle.addEventListener("click", toggleRail);
    if (densityButton) densityButton.addEventListener("click", toggleDensity);
    if (paletteOpen) paletteOpen.addEventListener("click", openPalette);
    if (paletteClose) paletteClose.addEventListener("click", closePalette);
    if (shortcutsOpen) shortcutsOpen.addEventListener("click", openShortcuts);
    if (shortcutsClose) shortcutsClose.addEventListener("click", closeShortcuts);
    if (paletteInput) {
      paletteInput.addEventListener("input", () => { selected = 0; renderResults(paletteInput.value); });
      paletteInput.addEventListener("keydown", onPaletteKeydown);
    }
    if (palette) palette.addEventListener("click", event => { if (event.target === palette) closePalette(); });
    if (shortcutsPanel) shortcutsPanel.addEventListener("click", event => { if (event.target === shortcutsPanel) closeShortcuts(); });
    document.addEventListener("keydown", onKeydown);
  }

  applyState();
  updateGroups();
  watchTabs();
  registerShortcutPanel();
  wire();

  window.beeemuuShell = {
    get state() { return { ...state }; },
    openPalette, closePalette, openShortcuts, closeShortcuts, toggleRail, toggleDensity,
    updateGroups, availableViews, commands, matches: () => matches.slice(),
    isPaletteOpen: () => !!(palette && !palette.classList.contains("hidden")),
    isShortcutsOpen: () => !!(shortcutsPanel && !shortcutsPanel.classList.contains("hidden")),
  };
})();
