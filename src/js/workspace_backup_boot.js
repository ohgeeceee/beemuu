"use strict";

/*
 * Workspace backup panel — v5.6.0 update 7, slice 1.
 *
 * Export writes one versioned JSON file through the same export_text command
 * every other export uses (with a Blob download fallback for browser dev).
 * Import never writes until the user has seen the per-record preview and
 * chosen which changed records, if any, to replace.
 */
(function () {
  const api = window.BeemuuWorkspaceBackup;
  const panel = document.getElementById("backup-panel");
  if (!api || !panel) return;

  const exportButton = document.getElementById("backup-export");
  const includeSessions = document.getElementById("backup-include-sessions");
  const chooseButton = document.getElementById("backup-choose");
  const fileInput = document.getElementById("backup-file");
  const status = document.getElementById("backup-status");
  const previewEl = document.getElementById("backup-preview");
  const applyButton = document.getElementById("backup-apply");
  const replaceButton = document.getElementById("backup-replace-all");

  let pending = null;

  function say(text, kind) {
    if (!status) return;
    status.textContent = text;
    status.dataset.kind = kind || "";
  }

  async function invoke(command, args) {
    const core = window.__TAURI__ && window.__TAURI__.core;
    if (!core || typeof core.invoke !== "function") throw new Error("Not running in the desktop shell.");
    return core.invoke(command, args);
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

  async function exportBackup() {
    if (!exportButton) return;
    exportButton.disabled = true;
    say("Building a workspace backup…");
    try {
      const built = await api.build(window.localStorage, {
        includeSessions: !!(includeSessions && includeSessions.checked),
        appVersion: await appVersion(),
      });
      const json = JSON.stringify(built, null, 2);
      const filename = `beeemuu-workspace-${stamp()}.json`;
      const recordCount = Object.keys(built.records).length;
      const totalBytes = Object.values(built.records).reduce((sum, value) => sum + api.byteLength(value), 0);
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
      say(`Exported ${recordCount} record(s) (${api.formatBytes(totalBytes)}) to ${where}. The file is a plain JSON document; store it somewhere you trust.`, "ok");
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
    checkbox.disabled = row.status === "identical";
    checkbox.setAttribute("aria-label", `Restore ${row.label}`);
    checkbox.addEventListener("change", updateApplyLabel);
    checkCell.append(checkbox);

    const labelCell = document.createElement("td");
    const label = document.createElement("strong");
    label.textContent = row.label;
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

  function renderPreview(result) {
    if (!previewEl) return;
    previewEl.replaceChildren();
    const rows = pending.rows;
    const counts = rows.reduce((acc, row) => { acc[row.status] += 1; return acc; }, { new: 0, changed: 0, identical: 0 });

    const summary = document.createElement("p");
    summary.className = "backup-summary";
    const origin = pending.backup.createdAt ? new Date(pending.backup.createdAt).toLocaleString() : "unknown time";
    summary.textContent = `Backup from ${origin} · BeeEmUu v${pending.backup.appVersion} · ${rows.length} record(s): ${counts.new} new, ${counts.changed} changed, ${counts.identical} unchanged · ${result.verified ? "SHA-256 verified" : "integrity not verified"}.`;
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
    updateApplyLabel();
  }

  function selectedKeys() {
    if (!previewEl) return [];
    return [...previewEl.querySelectorAll('input[type="checkbox"][data-key]:checked')].map(box => box.dataset.key);
  }

  function updateApplyLabel() {
    if (!applyButton) return;
    const count = selectedKeys().length;
    applyButton.disabled = count === 0;
    applyButton.textContent = count === 1 ? "Restore 1 selected record" : `Restore ${count} selected records`;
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
      pending = { backup: result.backup, rows: api.preview(window.localStorage, result.backup) };
      say("Review the records below. Changed records keep their current local copy unless you tick them.");
      renderPreview(result);
    } catch (error) {
      clearPreview();
      say("The file could not be read: " + error.message, "err");
    }
  }

  function errorText(result) {
    return result && result.error ? result.error : "The selected file is not a usable backup.";
  }

  function restoreSelected(forceReplaceAll) {
    if (!pending) return;
    if (isConnected()) {
      say("Disconnect from the vehicle before restoring workspace records. Recording or a live session could be lost.", "err");
      return;
    }
    let chosen;
    if (forceReplaceAll) {
      chosen = pending.rows.map(row => row.key);
    } else {
      chosen = selectedKeys();
    }
    if (!chosen.length) {
      say("Select at least one record to restore.", "err");
      return;
    }
    const changedCount = pending.rows.filter(row => row.status === "changed" && chosen.includes(row.key)).length;
    const newCount = pending.rows.filter(row => row.status === "new" && chosen.includes(row.key)).length;
    const prompt = forceReplaceAll
      ? `Replace local workspace records with the backup?\n\n${pending.rows.length} record(s) will be written, replacing ${changedCount} changed local record(s). A pre-restore snapshot is saved first.`
      : `Restore ${chosen.length} selected record(s)? ${newCount} will be added and ${changedCount} changed local record(s) will be replaced. A pre-restore snapshot is saved first.`;
    if (!window.confirm(prompt)) return;

    try {
      const result = api.apply(window.localStorage, pending.backup, chosen);
      try { window.dispatchEvent(new CustomEvent("beemuu:workspace-restored", { detail: result })); } catch (_) { /* no listeners is fine */ }
      clearPreview();
      say(`Restored ${result.restored.length} record(s). A pre-restore snapshot was saved under ${api.PRE_RESTORE_KEY}. Restart BeeEmUu to load the restored vehicle data.`, "ok");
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
})();
