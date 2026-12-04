"use strict";

/*
 * Workspace backup panel — v5.6.0 update 7.
 *
 * Export writes one versioned JSON file through the same export_text command
 * every other export uses (with a Blob download fallback for browser dev).
 * Import never writes until the user has seen the per-record preview and
 * chosen which changed records, if any, to replace. The pre-restore snapshot
 * powers an explicit Undo after a restore.
 */
(function () {
  const api = window.BeemuuWorkspaceBackup;
  const panel = document.getElementById("backup-panel");
  if (!api || !panel) return;

  const exportButton = document.getElementById("backup-export");
  const includeSessions = document.getElementById("backup-include-sessions");
  const includePrefs = document.getElementById("backup-include-prefs");
  const chooseButton = document.getElementById("backup-choose");
  const fileInput = document.getElementById("backup-file");
  const status = document.getElementById("backup-status");
  const previewEl = document.getElementById("backup-preview");
  const applyButton = document.getElementById("backup-apply");
  const replaceButton = document.getElementById("backup-replace-all");
  const undoButton = document.getElementById("backup-undo");
  const restorePointNote = document.getElementById("backup-restore-point");

  let pending = null;

  function say(text, kind) {
    if (!status) return;
    status.textContent = text;
    status.dataset.kind = kind || "";
  }

  function desktop() {
    const core = window.__TAURI__ && window.__TAURI__.core;
    return core && typeof core.invoke === "function" ? core : null;
  }

  async function invoke(command, args) {
    const core = desktop();
    if (!core) throw new Error("Not running in the desktop shell.");
    return core.invoke(command, args);
  }

  function fileOptions() {
    return {
      readFile: async name => invoke("read_export_text", { filename: name }),
      writeFile: async (name, content) => invoke("export_text", { filename: name, content }),
    };
  }

  async function appVersion() {
    try {
      if (window.__TAURI__ && window.__TAURI__.app && typeof window.__TAURI__.app.getVersion === "function") {
        return await window.__TAURI__.app.getVersion();
      }
    } catch (_) { /* unknown version is not fatal */ }
    return "unknown";
  }

  function stamp() {
    return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  }

  function isConnected() {
    try { return !!(window.beeemuuV3 && window.beeemuuV3.isConnected && window.beeemuuV3.isConnected()); }
    catch (_) { return false; }
  }

  async function readLocalPrefs(backup) {
    if (!backup.files || !Object.keys(backup.files).length) return undefined;
    if (!desktop()) return undefined; // no reader: rows stay "not checked"
    const localFiles = {};
    for (const name of Object.keys(backup.files)) {
      try { localFiles[name] = await invoke("read_export_text", { filename: name }); }
      catch (_) { localFiles[name] = null; }
    }
    return localFiles;
  }

  async function exportBackup() {
    if (!exportButton) return;
    exportButton.disabled = true;
    say("Building a workspace backup…");
    try {
      const files = {};
      let prefsNote = "";
      if (includePrefs && includePrefs.checked) {
        try {
          const text = await invoke("read_export_text", { filename: "workspace.json" });
          if (typeof text === "string" && text.trim()) files["workspace.json"] = text;
          else prefsNote = " No workspace.json preferences file was found, so preferences were skipped.";
        } catch (_) {
          prefsNote = " workspace.json could not be read, so preferences were skipped.";
        }
      }
      const built = await api.build(window.localStorage, {
        includeSessions: !!(includeSessions && includeSessions.checked),
        files,
        appVersion: await appVersion(),
      });
      const json = JSON.stringify(built, null, 2);
      const filename = `beeemuu-workspace-${stamp()}.json`;
      const recordCount = Object.keys(built.records).length;
      const fileCount = Object.keys(built.files).length;
      const totalBytes = Object.values(built.records).reduce((sum, value) => sum + api.byteLength(value), 0)
        + Object.values(built.files).reduce((sum, value) => sum + api.byteLength(value), 0);
      let where = filename;
      try {
        const path = await invoke("export_text", { filename, content: json });
        if (typeof path === "string" && path) where = path;
      } catch (_) {
        const blob = new Blob([json], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(url);
      }
      say(`Exported ${recordCount} record(s)${fileCount ? ` and ${fileCount} preference file(s)` : ""} (${api.formatBytes(totalBytes)}) to ${where}.${prefsNote} The file is a plain JSON document; store it somewhere you trust.`, "ok");
    } catch (error) {
      say("Export failed: " + error.message, "err");
    } finally {
      exportButton.disabled = false;
    }
  }

  function clearPreview() {
    pending = null;
    if (previewEl) previewEl.replaceChildren();
    if (applyButton) { applyButton.hidden = true; applyButton.disabled = true; }
    if (replaceButton) replaceButton.hidden = true;
  }

  function statusLabel(statusName) {
    if (statusName === "new") return "New";
    if (statusName === "changed") return "Changed";
    if (statusName === "unknown") return "Not checked";
    return "Unchanged";
  }

  function rowFor(row) {
    const tr = document.createElement("tr");
    tr.className = "backup-row backup-" + row.status;

    const checkCell = document.createElement("td");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.dataset.key = row.key;
    checkbox.checked = row.defaultChecked;
    checkbox.disabled = row.status === "identical" || row.status === "unknown";
    checkbox.setAttribute("aria-label", `Restore ${row.label}`);
    checkbox.addEventListener("change", updateSelectedSummary);
    checkCell.append(checkbox);

    const labelCell = document.createElement("td");
    const label = document.createElement("strong");
    label.textContent = metaLabel(row);
    const group = document.createElement("span");
    group.className = "backup-group";
    group.textContent = row.group;
    labelCell.append(label, group);

    const summaryCell = document.createElement("td");
    summaryCell.textContent = row.summary;

    const sizeCell = document.createElement("td");
    sizeCell.className = "backup-size";
    sizeCell.textContent = api.formatBytes(row.backupBytes);

    const statusCell = document.createElement("td");
    const pill = document.createElement("span");
    pill.className = "backup-pill backup-" + row.status;
    pill.textContent = statusLabel(row.status);
    statusCell.append(pill);

    tr.append(checkCell, labelCell, summaryCell, sizeCell, statusCell);
    return tr;
  }

  function metaLabel(row) {
    return row.kind === "file" ? `${row.label} — saved on the device` : row.label;
  }

  function renderPreview(result) {
    if (!previewEl) return;
    previewEl.replaceChildren();
    const rows = pending.rows;
    const counts = rows.reduce((acc, row) => {
      acc[row.status] = (acc[row.status] || 0) + 1;
      return acc;
    }, { new: 0, changed: 0, identical: 0, unknown: 0 });
    const fileCount = rows.filter(row => row.kind === "file").length;

    const summary = document.createElement("p");
    summary.className = "backup-summary";
    const origin = pending.backup.createdAt ? new Date(pending.backup.createdAt).toLocaleString() : "unknown time";
    summary.textContent = `Backup from ${origin} · BeeEmUu v${pending.backup.appVersion} · ${rows.length - fileCount} record(s)${fileCount ? ` + ${fileCount} preference file(s)` : ""}: ${counts.new} new, ${counts.changed} changed, ${counts.identical} unchanged${counts.unknown ? `, ${counts.unknown} not checked` : ""} · ${result.verified ? "SHA-256 verified" : "integrity not verified"}.`;
    previewEl.append(summary);

    for (const warning of result.warnings || []) {
      const note = document.createElement("p");
      note.className = "backup-warning";
      note.textContent = warning;
      previewEl.append(note);
    }

    const table = document.createElement("table");
    table.className = "backup-table";
    const head = document.createElement("thead");
    const headRow = document.createElement("tr");
    for (const title of ["", "Record", "Contents", "Size", "Status"]) {
      const th = document.createElement("th");
      th.textContent = title;
      headRow.append(th);
    }
    head.append(headRow);
    const body = document.createElement("tbody");
    for (const row of rows) body.append(rowFor(row));
    table.append(head, body);
    previewEl.append(table);

    if (applyButton) applyButton.hidden = false;
    if (replaceButton) replaceButton.hidden = counts.changed === 0;
    updateSelectedSummary();
  }

  function selectedKeys() {
    if (!previewEl) return [];
    return [...previewEl.querySelectorAll('input[type="checkbox"][data-key]:checked')].map(box => box.dataset.key);
  }

  function updateSelectedSummary() {
    if (!applyButton) return;
    const count = selectedKeys().length;
    applyButton.disabled = count === 0;
    applyButton.textContent = count === 1 ? "Restore 1 selected item" : `Restore ${count} selected items`;
  }

  async function chooseBackup() {
    if (fileInput) fileInput.click();
  }

  async function loadFile(file) {
    say("Checking the selected backup…");
    try {
      const text = await file.text();
      const result = await api.inspect(text);
      if (!result.ok) {
        clearPreview();
        say(errorText(result), "err");
        return;
      }
      const localFiles = await readLocalPrefs(result.backup);
      pending = { backup: result.backup, rows: api.preview(window.localStorage, result.backup, { localFiles }) };
      say("Review the items below. Changed records keep their current local copy unless you tick them.");
      renderPreview(result);
    } catch (error) {
      clearPreview();
      say("The file could not be read: " + error.message, "err");
    }
  }

  function errorText(result) {
    return result && result.error ? result.error : "The selected file is not a usable backup.";
  }

  async function restoreSelected(forceReplaceAll) {
    if (!pending) return;
    if (isConnected()) {
      say("Disconnect from the vehicle before restoring workspace records. A recording or live session could be lost.", "err");
      return;
    }
    const chosen = forceReplaceAll ? pending.rows.map(row => row.key) : selectedKeys();
    if (!chosen.length) {
      say("Select at least one item to restore.", "err");
      return;
    }
    const changedCount = pending.rows.filter(row => row.status === "changed" && chosen.includes(row.key)).length;
    const newCount = pending.rows.filter(row => row.status === "new" && chosen.includes(row.key)).length;
    const fileCount = pending.rows.filter(row => row.kind === "file" && chosen.includes(row.key)).length;
    const prefsLine = fileCount ? ` ${fileCount} preference file(s) will also be written; restart the app to apply them.` : "";
    const prompt = forceReplaceAll
      ? `Replace local workspace records with the backup?\n\n${pending.rows.length} item(s) will be written, replacing ${changedCount} changed local item(s).${prefsLine}\n\nA pre-restore snapshot is saved first and can be undone from this panel.`
      : `Restore ${chosen.length} selected item(s)? ${newCount} will be added and ${changedCount} changed local item(s) will be replaced.${prefsLine}\n\nA pre-restore snapshot is saved first and can be undone from this panel.`;
    if (!window.confirm(prompt)) return;

    try {
      const result = await api.apply(window.localStorage, pending.backup, chosen, fileOptions());
      try { window.dispatchEvent(new CustomEvent("beemuu:workspace-restored", { detail: result })); } catch (_) { /* no listeners is fine */ }
      clearPreview();
      refreshRestorePoint();
      const restoredFiles = result.restoredFiles.length ? ` and ${result.restoredFiles.length} preference file(s)` : "";
      say(`Restored ${result.restored.length} record(s)${restoredFiles}. A pre-restore snapshot was saved; restart BeeEmUu to load the restored data, or use Undo last restore.`, "ok");
    } catch (error) {
      say(error.message, "err");
    }
  }

  function refreshRestorePoint() {
    if (!undoButton) return;
    const point = api.getRestorePoint(window.localStorage);
    if (!point) {
      undoButton.hidden = true;
      if (restorePointNote) restorePointNote.textContent = "";
      return;
    }
    undoButton.hidden = false;
    undoButton.textContent = `Undo last restore (${point.recordCount} record${point.recordCount === 1 ? "" : "s"}${point.fileCount ? `, ${point.fileCount} preference file${point.fileCount === 1 ? "" : "s"}` : ""})`;
    if (restorePointNote) {
      const when = point.createdAt ? new Date(point.createdAt).toLocaleString() : "an earlier session";
      restorePointNote.textContent = `A pre-restore snapshot from ${when} is available.`;
    }
  }

  async function undoRestore() {
    if (isConnected()) {
      say("Disconnect from the vehicle before undoing a restore.", "err");
      return;
    }
    const point = api.getRestorePoint(window.localStorage);
    if (!point) { refreshRestorePoint(); return; }
    if (!window.confirm(`Undo the last restore and put back the ${point.recordCount} record(s)${point.fileCount ? ` and ${point.fileCount} preference file(s)` : ""} saved before it?`)) return;
    try {
      const result = await api.restorePreRestore(window.localStorage, fileOptions());
      refreshRestorePoint();
      const files = result.restoredFiles.length ? ` and ${result.restoredFiles.length} preference file(s)` : "";
      say(`Undo complete: ${result.restoredRecords.length} record(s)${files} put back. Restart BeeEmUu to load the previous data.`, "ok");
    } catch (error) {
      say(error.message, "err");
    }
  }

  if (exportButton) exportButton.addEventListener("click", exportBackup);
  if (chooseButton) chooseButton.addEventListener("click", chooseBackup);
  if (fileInput) {
    fileInput.addEventListener("change", () => {
      const file = fileInput.files && fileInput.files[0];
      if (file) loadFile(file);
      fileInput.value = "";
    });
  }
  if (applyButton) applyButton.addEventListener("click", () => restoreSelected(false));
  if (replaceButton) replaceButton.addEventListener("click", () => restoreSelected(true));
  if (undoButton) undoButton.addEventListener("click", undoRestore);

  refreshRestorePoint();
})();
