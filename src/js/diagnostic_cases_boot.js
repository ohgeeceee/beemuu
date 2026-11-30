"use strict";
(function () {
  const api = window.BeemuuDiagnosticCases;
  const list = document.getElementById("case-list");
  if (!api || !list) return;
  const select = document.getElementById("case-select");
  const notes = document.getElementById("case-notes");
  const status = document.getElementById("case-status");
  const saveNotes = document.getElementById("case-save-notes");
  const remove = document.getElementById("case-remove");
  const actions = [...document.querySelectorAll("[data-case-evidence]")];

  function say(text) { if (status) status.textContent = text; }
  function vehicleId() {
    return window.beeemuuGarageActiveId ? window.beeemuuGarageActiveId() : null;
  }
  function bridge() { return window.beeemuuV3 || null; }

  function faultCapture() {
    const app = bridge();
    if (!app || !app.faultMemoryRead?.()) throw new Error("Read fault memory for a selected module before saving it to the case.");
    const address = app.vehicleAddress?.();
    const module = (app.vehicleModules?.() || []).find(item => (item.address ?? item.addr) === address);
    if (!module) throw new Error("Select the module whose fault memory was read.");
    return {
      module: module.name || "Unknown module", address,
      dtcs: (app.dtcs?.() || []).map(dtc => ({
        code: dtc.code || "", text: dtc.text || "", status: dtc.status || "",
        freeze_frame: Array.isArray(dtc.freeze_frame) ? dtc.freeze_frame : [],
      })),
    };
  }

  function checkCapture() {
    const check = bridge()?.guidedCheck?.();
    if (!check?.plan) throw new Error("Open a guided test plan before saving it to the case.");
    return { plan: check.plan, answers: Array.isArray(check.answers) ? check.answers : [] };
  }

  function snapshotCapture() {
    const app = bridge();
    if (!app || (!app.isConnected?.() && !app.isReplay?.())) throw new Error("Connect to a vehicle or load a session snapshot first.");
    const channels = [];
    const series = app.logSeries?.();
    if (series && typeof series.forEach === "function") {
      series.forEach((channel, id) => {
        const data = typeof channel.getAllData === "function" ? channel.getAllData() : channel.data;
        channels.push({ id, label: channel.label || id, unit: channel.unit || "", samples: Array.isArray(data) ? data.length : 0 });
      });
    }
    return {
      source: app.isReplay?.() ? "loaded-snapshot" : "live-session",
      moduleCount: (app.vehicleModules?.() || []).filter(item => item.present !== false).length,
      visibleFaultCount: (app.dtcs?.() || []).length,
      channels,
      note: "Session summary only. Use the Snapshots tab for the complete exported evidence.",
    };
  }

  function evidenceText(entry) {
    const data = entry.data || {};
    if (entry.kind === "faults") {
      const codes = (data.dtcs || []).map(dtc => dtc.code).filter(Boolean);
      return `${data.module || "Unknown module"} · ${codes.length ? codes.join(", ") : "No DTCs reported"}`;
    }
    if (entry.kind === "check") return `${data.plan?.dtc || "Guided check"} · ${(data.answers || []).length} answer(s) saved`;
    return `${data.source === "loaded-snapshot" ? "Loaded snapshot" : "Live session"} · ${data.moduleCount || 0} module(s) · ${(data.channels || []).length} channel(s)`;
  }

  function renderEvidence(item) {
    list.replaceChildren();
    if (!item.evidence.length) {
      const empty = document.createElement("p"); empty.className = "muted";
      empty.textContent = "No case evidence yet. Save a fault read, guided check, or session summary above.";
      list.append(empty); return;
    }
    for (const entry of item.evidence.slice().reverse()) {
      const card = document.createElement("article"); card.className = "case-evidence-card";
      const heading = document.createElement("strong"); heading.textContent = evidenceText(entry);
      const time = document.createElement("p"); time.className = "muted";
      time.textContent = `${entry.kind} · saved ${new Date(entry.capturedAt).toLocaleString()}`;
      card.append(heading, time);
      if (entry.kind === "snapshot") {
        const hint = document.createElement("p"); hint.className = "muted"; hint.textContent = entry.data.note; card.append(hint);
      }
      if (entry.kind === "check") {
        const resume = document.createElement("button"); resume.type = "button"; resume.className = "btn btn-small";
        resume.textContent = "Reopen guided check";
        resume.addEventListener("click", () => {
          window.dispatchEvent(new CustomEvent("beemuu:restore-guided-check", { detail: {
            plan: entry.data.plan, answers: entry.data.answers || [],
          } }));
          say("Guided check restored. Continue in the Vehicle Test walkthrough panel; saved answers are historical until repeated.");
        });
        card.append(resume);
      }
      list.append(card);
    }
  }

  function render() {
    const state = api.read(localStorage);
    if (state.error) {
      select.replaceChildren(); select.disabled = true; notes.value = ""; notes.disabled = true;
      saveNotes.disabled = true; remove.disabled = true; actions.forEach(button => { button.disabled = true; });
      list.replaceChildren(); say(state.error); return;
    }
    const id = vehicleId();
    const cases = state.cases.filter(item => item.vehicleId === id).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    select.replaceChildren();
    const placeholder = document.createElement("option"); placeholder.value = "";
    placeholder.textContent = id ? (cases.length ? "Choose a case" : "No cases for this vehicle") : "Select a Garage vehicle first";
    select.append(placeholder);
    for (const item of cases) {
      const option = document.createElement("option"); option.value = item.id; option.textContent = item.title; select.append(option);
    }
    const item = api.active(state, id);
    select.value = item ? item.id : "";
    select.disabled = !id || !cases.length;
    notes.disabled = !item; saveNotes.disabled = !item; remove.disabled = !item;
    actions.forEach(button => { button.disabled = !item; });
    notes.value = item ? item.notes : "";
    if (!item) {
      list.replaceChildren();
      const empty = document.createElement("p"); empty.className = "muted";
      empty.textContent = id ? "Create a case to keep this vehicle's investigation together." : "Select or add a vehicle in My Garage, then create a diagnostic case.";
      list.append(empty);
    } else renderEvidence(item);
  }

  document.getElementById("case-create")?.addEventListener("click", () => {
    const input = document.getElementById("case-title");
    try {
      api.create(localStorage, vehicleId(), input.value);
      input.value = ""; render(); say("Diagnostic case created on this device.");
    } catch (error) { say(error.message || String(error)); }
  });
  select.addEventListener("change", () => {
    if (!select.value) return;
    try { api.select(localStorage, vehicleId(), select.value); render(); say("Diagnostic case reopened from local storage."); }
    catch (error) { say(error.message || String(error)); }
  });
  saveNotes.addEventListener("click", () => {
    const item = api.active(api.read(localStorage), vehicleId());
    if (!item) return;
    try { api.updateNotes(localStorage, item.id, notes.value); say("Case notes saved locally."); }
    catch (error) { say(error.message || String(error)); }
  });
  for (const button of actions) {
    button.addEventListener("click", () => {
      const item = api.active(api.read(localStorage), vehicleId());
      if (!item) return;
      try {
        const kind = button.dataset.caseEvidence;
        const data = kind === "faults" ? faultCapture() : kind === "check" ? checkCapture() : snapshotCapture();
        api.addEvidence(localStorage, item.id, kind, data);
        render(); say(`${button.textContent.trim()} saved to the case.`);
      } catch (error) { say(error.message || String(error)); }
    });
  }
  remove.addEventListener("click", async () => {
    const item = api.active(api.read(localStorage), vehicleId());
    if (!item) return;
    const confirmed = window.beeemuuDialog?.ask
      ? await window.beeemuuDialog.ask(`Delete “${item.title}” and its locally saved case evidence? Garage and exported snapshots are not changed.`)
      : window.confirm(`Delete “${item.title}” and its locally saved case evidence?`);
    if (!confirmed) return;
    try { api.remove(localStorage, item.id); render(); say("Diagnostic case removed. Garage and exported snapshots were not changed."); }
    catch (error) { say(error.message || String(error)); }
  });
  window.addEventListener("beemuu:garage-change", () => { render(); });
  try { render(); } catch (_) { say("Diagnostic-case storage is unavailable."); }
})();
