/* BeeEmUu frontend — talks to the Rust backend via Tauri invoke. */

const invoke = window.__TAURI__.core.invoke;

const $ = (id) => document.getElementById(id);

let connected = false;
// The updater checks only while the vehicle transport is disconnected. A
// background release must never restart the app during a diagnostic session.
window.beeemuuIsConnected = () => connected;
let connectionBusy = false;
let connectionError = false;
let lastProbeReport = null;
let reconnectPollTimer = null;
let reconnectInFlight = false;
let reconnectCancelledEpoch = 0;
let wasReconnecting = false;
let liveReadEpoch = 0;
let liveReadBusy = false;
let modules = [];
let selectedAddress = null;
let faultMemoryRead = false;
const gauges = new Map(); // id -> Gauge
let pollTimer = null;
let sessionReplay = false; // true when viewing a loaded snapshot

// v0.14.2 slice 2 — Live Data panel UX polish. Peak tracking is a
// pure reducer (applyValuesToPeaks); this Map<string, number> is the
// per-session state the panel reads back. Reset on profile change.
let livePeakState = {};
let unlockStates = new Map(); // address -> bool
let secCountdown = null; // interval id for NRC 0x37 retry countdown
let lastDtcs = []; // cached DTCs for CSV export
let lastRecurringCallouts = []; // cached recurring-DTC callouts for service-bay view
let lastLiveValues = []; // latest successful live-data sweep; stale channels are filtered by the bridge
const profileThemes = {}; // profile id -> gauge colour overrides from [profile.theme]
let workspaceState = {}; // persisted UI prefs — single source of truth (js/workspace.js)
let workspaceSaveTimer = null; // debounce handle for workspace.json writes
// v0.15.0 slice 2c — K+DCAN data source handle. Initialized below at
// boot; pollOnce() feeds it each read_live_data sweep; live_gauges.js
// reads through it instead of the simulator mirror.
let kdcanDataSource = null;

// Update 2 slice 2 — profile gauge grid freshness. One tracker per page
// load; pollOnce() feeds it per-PID results, stopPolling() marks the loop
// stopped, and the profile-change / connect handlers reset it. Guarded so a
// missing live_freshness.js degrades to "no freshness line", never a crash.
const liveFreshness = window.beeemuuLiveFreshness
  ? window.beeemuuLiveFreshness.createTracker()
  : null;

/* ---------------- v3 analysis bridge ----------------
 * The v3 engines (misfire_patterns, adaptation_drift, tuning_fingerprint,
 * flash_audit, symptom_index, signal_library, parameter_hunt, cold_start) are
 * pure and know nothing about the DOM. They still need data that lives in this
 * file's closure, so rather than let them guess or duplicate the plumbing, one
 * read-only bridge is published here.
 *
 * Deliberately narrow: getters only, no setters, and every field is read at
 * call time. A panel cannot mutate app state through this, so a v3 feature
 * cannot accidentally corrupt a live diagnostic session. Anything that needs to
 * *feed* an engine goes through that engine's own module-level API instead. */
window.beeemuuV3 = {
  /* Live log series in the shape csv_log_export.js already produces:
   * Map<id, {label, unit, data:[{x, y}]}>. The misfire and cold-start engines
   * derive their events from exactly this, so nothing is converted here. */
  logSeries: () => logSeries,
  /* Cached DTCs from the last fault-memory read. */
  dtcs: () => lastDtcs,
  faultMemoryRead: () => faultMemoryRead,
  /* Modules from the last vehicle test. */
  vehicleModules: () => modules,
  vehicleAddress: () => selectedAddress,
  vehicleInfo: () => lastVehicleInfo,
  guidedCheck: () => walkPlan ? { plan: walkPlan, answers: walkAnswers.slice() } : null,
  liveValues: () => lastLiveValues.filter(value => !liveFreshness || liveFreshness.status(value.id) === "live").map(value => ({ ...value })),
  isConnected: () => connected,
  /* True while a loaded snapshot is being viewed rather than a live car.
   * Several panels must not present historical data as a current reading. */
  isReplay: () => sessionReplay,
  /* Change hooks, so main.js can tell a panel its data moved instead of the
   * panel polling. A throwing listener is isolated: one broken panel must not
   * take down a diagnostic session. */
  _listeners: [],
  onData(fn) {
    if (typeof fn === "function") this._listeners.push(fn);
  },
  _notify() {
    for (const fn of this._listeners) {
      try { fn(); } catch (_) { /* ignore */ }
    }
  },
};

/* The v4 panels read the same data through the same narrow surface. Publishing
 * it under a v4 name as well means a v4 panel never depends on the v3 UI
 * existing, and either name can be retired without touching the other. Same
 * object, so the listener list and the getters stay in one place. */
window.beeemuuV4 = window.beeemuuV3;

/* ---------------- status bar ---------------- */
function setStatus(text, isConnected = connected) {
  $("status-text").textContent = text;
  $("status-conn").className = "status-dot " + (isConnected ? "on" : "off");
}
function log(text) {
  $("status-log").textContent = text;
}

/* ---------------- theme toggle ---------------- */
/* DOM-only: flip body[data-theme] and the button glyph. Persistence is
 * workspace.json (v0.7.0) — gather + debounced save happens in
 * saveSettings(), so the toggle just calls it. The pre-v0.7.0
 * localStorage key ("beeemuu_dark") is migrated once at boot by
 * loadWorkspace(); the OS `prefers-color-scheme` preference remains the
 * default when no workspace file exists. */
function applyTheme(dark) {
  document.body.dataset.theme = dark ? "dark" : "light";
  $("btn-theme").textContent = dark ? "☀" : "🌙";
}
function toggleTheme() {
  applyTheme(document.body.dataset.theme !== "dark");
  saveSettings();
}

/* ---------------- persistent workspace ---------------- */
/* v0.7.0 — all UI prefs live in ~/beeemuu-exports/workspace.json (one
 * persistence system, same folder as the other exports). workspaceState
 * is the in-memory source of truth; the pure (de)serialisation rules
 * live in js/workspace.js so they stay Node-testable. saveSettings()
 * gathers the current DOM into workspaceState and debounces a file
 * write; it replaces the pre-v0.7.0 localStorage keys
 * ("beeemuu_settings", "beeemuu_mode", "beeemuu_dark"), which
 * loadWorkspace() migrates once at boot. Recorded log sessions
 * ("beeemuu-log-session-*") are captured data, not prefs, and stay in
 * localStorage. */
function saveSettings() {
  try {
    const ws = workspaceState;
    ws.theme = document.body.dataset.theme === "dark" ? "dark" : "light";
    ws.mode = $("app-mode").value;
    const tab = document.querySelector(".tab.active");
    if (tab) ws.activeTab = tab.dataset.view;
    ws.conn = {
      kind: $("conn-kind").value,
      port: $("conn-port").value,
      dcan: $("conn-dcan").value,
      addr: $("conn-addr").value,
      // "options open" = at least one cable panel is expanded. (The
      // pre-v0.7.0 code ANDed the two panels instead, which was never
      // true — only one kind's panel is visible at a time — so the flag
      // effectively always saved false.)
      optsOpen: !($("conn-kdcan-opts").classList.contains("hidden") && $("conn-enet-opts").classList.contains("hidden")),
    };
    ws.liveProfile = $("live-profile").value;
    ws.logProfile = $("log-profile").value;
    ws.trafficAuto = $("traffic-auto").checked;
    // v0.12.0 Fault Memory: opt-in to recording DTC reads to a local
    // JSONL log under ~/beeemuu-exports/. Default off; the user toggles
    // it on in the Settings panel. The recording hook in readFaults()
    // is a no-op when this is false.
    ws.recordDtcHistory = $("record-dtc-history") ? $("record-dtc-history").checked : false;
    // Log channel enabled map for the *current* log profile, read from
    // the checkbox DOM. Only written when checkbox rows exist —
    // otherwise every boot (no connection => no rows) would wipe the
    // saved map for this profile.
    const boxes = document.querySelectorAll("#log-params input[data-id]");
    if (boxes.length) {
      const map = {};
      boxes.forEach((b) => { map[b.dataset.id] = b.checked; });
      if (!ws.logChannels || typeof ws.logChannels !== "object") ws.logChannels = {};
      ws.logChannels[$("log-profile").value] = map;
    }
  } catch (_) {}
  clearTimeout(workspaceSaveTimer);
  workspaceSaveTimer = setTimeout(flushWorkspace, 500);
}

async function flushWorkspace() {
  try {
    await invoke("export_text", {
      filename: "workspace.json",
      content: window.Workspace.serializeWorkspace(workspaceState),
    });
  } catch (e) {
    log("Workspace save failed: " + e);
  }
}

/* Load workspace.json once at boot. Missing / unreadable / corrupt
 * file -> one-time migration from the legacy localStorage keys ->
 * defaults. The legacy keys are left in place afterwards (inert — never
 * read again while workspace.json exists); workspace.json is the system
 * of record from the first save on. */
async function loadWorkspace() {
  let state = null;
  try {
    const text = await invoke("read_export_text", { filename: "workspace.json" });
    state = window.Workspace.parseWorkspace(text);
  } catch (_) { /* missing file or read error — fall through to legacy */ }
  if (state) return state;
  let legacy = { dark: null, settings: null, mode: null };
  try {
    legacy = {
      dark: localStorage.getItem("beeemuu_dark"),
      settings: localStorage.getItem("beeemuu_settings"),
      mode: localStorage.getItem("beeemuu_mode"),
    };
  } catch (_) {}
  return window.Workspace.migrateLegacy(legacy);
}

/* Apply workspaceState to the DOM. Same restore order as the pre-v0.7.0
 * loadSettings(): connection fields first (the port list must refresh
 * before the saved port is re-selected), then profile selectors, then
 * the mode select — applyMode() and the active-tab restore run after
 * this in init(). */
async function loadSettings() {
  const s = workspaceState;
  try {
    if (s.conn && typeof s.conn === "object") {
      if (s.conn.kind) $("conn-kind").value = s.conn.kind;
      if (s.conn.dcan) $("conn-dcan").value = s.conn.dcan;
      if (s.conn.addr) $("conn-addr").value = s.conn.addr;
    }
    if (s.liveProfile) $("live-profile").value = s.liveProfile;
    if (s.logProfile) $("log-profile").value = s.logProfile;
    if (typeof s.trafficAuto === "boolean") $("traffic-auto").checked = s.trafficAuto;
    // v0.12.0 Fault Memory: restore the opt-in recording toggle.
    // Default off if missing — older workspace files (pre-v0.12.0)
    // won't carry this key, and we don't want to suddenly enable
    // recording for users upgrading.
    if ($("record-dtc-history")) {
      $("record-dtc-history").checked = s.recordDtcHistory === true;
    }
    const kind = $("conn-kind").value;
    // Restore the collapsed/expanded connection options state.
    const open = !!(s.conn && s.conn.optsOpen) && (kind === "kdcan" || kind === "enet");
    $("conn-kdcan-opts").classList.toggle("hidden", !(open && kind === "kdcan"));
    $("conn-enet-opts").classList.toggle("hidden", !(open && kind === "enet"));
    $("btn-conn-adv").setAttribute("aria-expanded", String(!!open));
    if (kind === "kdcan") {
      await refreshPorts();
      if (s.conn && s.conn.port) $("conn-port").value = s.conn.port;
    }
    if (s.mode) $("app-mode").value = s.mode;
  } catch (_) {}
}

/* Re-activate the saved tab after applyMode() has run — the mode
 * decides which tabs are visible, and a tab hidden by the current mode
 * must not be re-activated. */
function restoreActiveTab() {
  const name = workspaceState.activeTab;
  if (!name) return;
  const tab = document.querySelector(`.tab[data-view="${name}"]`);
  if (tab && !tab.classList.contains("hidden")) tab.click();
}

/* ---------------- v0.15.0 slice 2c — K+DCAN data source ---------------- */
// Initialize the K+DCAN data source so the Live Gauges panel can
// read real DID data from the K+DCAN cable. The wiring module
// (`live_data_source_wiring.js`) is passive — main.js drives the
// `read_live_data` invoke; this module just transforms each
// LiveSweepResult into bridge cache updates. The `setSource` call
// below swaps the Live Gauges controller's source from the sim-only
// default to the bridge-backed kdcan source.
try {
  const wiring = window.beeemuuKdcanDataSource;
  if (wiring && typeof wiring.initKdcanDataSource === "function") {
    kdcanDataSource = wiring.initKdcanDataSource({ invoke, log });
    const kdcanSrc = kdcanDataSource.getKdcanSource();
    const gaugesApi = window.beeemuuLiveGauges;
    if (kdcanSrc && gaugesApi && gaugesApi.controller && typeof gaugesApi.controller.setSource === "function") {
      gaugesApi.controller.setSource(kdcanSrc);
      log("K+DCAN data source wired to Live Gauges panel");
    }
  }
} catch (e) {
  log("K+DCAN data source init failed: " + e);
}

/* ---------------- tabs ---------------- */
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    if (tab.classList.contains("hidden")) return; // disabled by current mode
    document.querySelectorAll(".tab").forEach((t) => { t.classList.remove("active"); t.setAttribute("aria-selected", "false"); });
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    tab.classList.add("active");
    tab.setAttribute("aria-selected", "true");
    $("view-" + tab.dataset.view).classList.add("active");
    saveSettings(); // persist the active tab (v0.7.0 workspace)
  });
  // Keyboard arrow nav for tabs (v0.17.1 a11y)
  tab.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const tabs = Array.from(document.querySelectorAll(".tab:not(.hidden)"));
    const idx = tabs.indexOf(tab);
    if (idx < 0) return;
    const next = e.key === "ArrowRight" ? tabs[idx + 1] : tabs[idx - 1];
    if (next) {
      e.preventDefault();
      next.click();
      next.focus();
    }
  });
});

/* ---------------- basic / advanced / developer mode ---------------- */
const MODE_RANK = { basic: 1, advanced: 2, developer: 3 };

function applyMode(mode) {
  const rank = MODE_RANK[mode] || 1;
  document.querySelectorAll(".tab[data-mode]").forEach((tab) => {
    const show = MODE_RANK[tab.dataset.mode] <= rank;
    tab.classList.toggle("hidden", !show);
  });
  // If the active tab is now hidden, fall back to the first visible tab.
  const active = document.querySelector(".tab.active");
  if (!active || active.classList.contains("hidden")) {
    const first = document.querySelector(".tab:not(.hidden)");
    if (first) first.click();
  } else {
    // keep current view in sync (in case view was hidden then shown)
    $("view-" + active.dataset.view).classList.add("active");
  }
  saveSettings(); // persist the mode (v0.7.0 workspace; was beeemuu_mode)
}

function renderFirstScanGuide() {
  const body = $("first-scan-guide-body");
  const api = window.beeemuuFirstScanGuide;
  if (!body || !api || typeof api.buildFirstScanGuide !== "function") return;
  const selected = modules.find((module) => module.address === selectedAddress);
  const guide = api.buildFirstScanGuide({
    connectionError,
    connectionKind: $("conn-kind").value,
    connected,
    moduleCount: modules.filter((module) => module.present).length,
    selectedModuleName: selected && selected.name,
    faultMemoryRead,
    faultCount: lastDtcs.length,
    probeReport: lastProbeReport,
  });
  body.innerHTML = "";
  const intro = document.createElement("p");
  intro.className = "muted";
  intro.style.marginTop = "0";
  intro.textContent = guide.intro;
  body.appendChild(intro);
  const list = document.createElement("div");
  list.style.marginTop = "6px";
  for (const step of guide.steps) {
    const row = document.createElement("div");
    row.className = `scan-step${step.complete ? " complete" : ""}`;
    row.innerHTML = `<span class="step-icon">${step.complete ? "✅" : "→"}</span>` +
      `<div><strong>${escapeHtml(step.title)}</strong><div class="muted" style="font-size:12px">${escapeHtml(step.detail)}</div></div>`;
    list.appendChild(row);
  }
  body.appendChild(list);
}

function renderBeginnerFaultSummary() {
  const panel = $("beginner-fault-summary");
  const title = $("beginner-fault-summary-title");
  const body = $("beginner-fault-summary-body");
  const api = window.beeemuuBeginnerFaultSummary;
  if (!panel || !title || !body || !api || typeof api.buildBeginnerFaultSummary !== "function") return;
  const selected = modules.find((module) => module.address === selectedAddress);
  const summary = api.buildBeginnerFaultSummary({
    faultMemoryRead,
    faultCount: lastDtcs.length,
    moduleName: selected && selected.name,
  });
  panel.classList.toggle("hidden", !summary);
  if (!summary) return;
  title.textContent = summary.title;
  body.innerHTML = `<p style="margin:0">${escapeHtml(summary.detail)}</p>`;
  panel.className = `panel ${summary.tone === "ok" ? "ok-tone" : "attention-tone"}`;
}

$("app-mode").addEventListener("change", () => applyMode($("app-mode").value));

/* ---------------- connection options collapse ---------------- */
$("btn-conn-adv").addEventListener("click", () => {
  const kd = $("conn-kdcan-opts");
  const en = $("conn-enet-opts");
  const anyOpen = !kd.classList.contains("hidden") || !en.classList.contains("hidden");
  // Toggle: if anything is open, collapse all; otherwise reveal the options
  // relevant to the currently selected connection kind.
  const kind = $("conn-kind").value;
  if (anyOpen) {
    kd.classList.add("hidden");
    en.classList.add("hidden");
  } else {
    kd.classList.toggle("hidden", kind !== "kdcan");
    en.classList.toggle("hidden", kind !== "enet");
    if (kind === "kdcan") refreshPorts();
  }
  $("btn-conn-adv").setAttribute("aria-expanded", String(!anyOpen));
  saveSettings();
});

/* ---------------- vehicle info share / export menu ---------------- */
$("btn-info-share").addEventListener("click", (e) => {
  e.stopPropagation();
  const menu = $("info-share-menu");
  const open = menu.classList.toggle("hidden");
  $("btn-info-share").setAttribute("aria-expanded", String(!open));
});
document.addEventListener("click", (e) => {
  const menu = $("info-share-menu");
  if (!menu.classList.contains("hidden") && !e.target.closest(".share-export")) {
    menu.classList.add("hidden");
    $("btn-info-share").setAttribute("aria-expanded", "false");
  }
});
document.querySelectorAll("#info-share-menu .share-item").forEach((item) => {
  item.addEventListener("click", () => {
    const action = item.dataset.action;
    if (item.disabled) return;
    $("info-share-menu").classList.add("hidden");
    $("btn-info-share").setAttribute("aria-expanded", "false");
    if (action === "read") doReadVehicle();
    else if (action === "report") doExportReport();
    else if (action === "print-health") doPrintHealthReport();
    else if (action === "print-history") showServiceHistoryEditor();
    else if (action === "snapshot") doExportSnapshot();
    else if (action === "secure") doSecureShare();
    else if (action === "story") doGenerateStory();
  });
});

/* ---------------- connection ---------------- */
let loadedReplayConfig = null;

$("conn-kind").addEventListener("change", async () => {
  const kind = $("conn-kind").value;
  // Only surface the cable/port options if the connection panel is expanded
  // (⚙ Connection clicked). Otherwise keep them collapsed behind the button.
  const advOpen =
    !$("conn-kdcan-opts").classList.contains("hidden") ||
    !$("conn-enet-opts").classList.contains("hidden");
  $("conn-kdcan-opts").classList.toggle("hidden", !(advOpen && kind === "kdcan"));
  $("conn-enet-opts").classList.toggle("hidden", !(advOpen && kind === "enet"));
  if ($("conn-replay-opts")) {
    $("conn-replay-opts").classList.toggle("hidden", kind !== "replay");
  }
  if (advOpen && kind === "kdcan") await refreshPorts();
  saveSettings();
  renderFirstScanGuide();
});
$("conn-dcan").addEventListener("change", saveSettings);
$("conn-addr").addEventListener("input", saveSettings);

$("btn-theme").addEventListener("click", toggleTheme);

async function refreshPorts() {
  const ports = await invoke("list_ports");
  const sel = $("conn-port");
  sel.innerHTML = "";
  if (ports.length === 0) {
    sel.innerHTML = "<option value=''>No ports found</option>";
  } else {
    for (const p of ports) {
      const o = document.createElement("option");
      o.value = o.textContent = p;
      sel.appendChild(o);
    }
  }
}

function connConfig() {
  const kind = $("conn-kind").value;
  if (kind === "kdcan") {
    const dcanVal = $("conn-dcan").value;
    if (dcanVal === "auto") {
      return { kind: "kdcan_auto", port: $("conn-port").value };
    }
    return { kind: "kdcan", port: $("conn-port").value, dcan: dcanVal === "true" };
  }
  if (kind === "enet") {
    const addr = $("conn-addr").value.trim();
    // Empty field => discover the car first (DoIP broadcast, UDP 13400);
    // a typed address connects directly with zero behavior change.
    return { kind: "enet", addr, auto_discover: addr === "" };
  }
  if (kind === "replay") {
    return loadedReplayConfig || { kind: "replay", entries: [], can_frames: [] };
  }
  return { kind: "sim" };
}

$("btn-enet-discover").addEventListener("click", async () => {
  const btn = $("btn-enet-discover");
  const sel = $("enet-discovered");
  btn.disabled = true;
  setStatus("Discovering ENET targets (UDP 13400, ~3 s)…");
  try {
    const targets = await invoke("discover_enet_targets");
    if (!targets.length) {
      sel.classList.add("hidden");
      setStatus("No vehicle answered discovery. Check the cable, ignition and firewall, then use Discover again.");
      return;
    }
    // textContent/value only — discovered strings never touch innerHTML.
    sel.innerHTML = "";
    for (const t of targets) {
      const opt = document.createElement("option");
      opt.value = `${t.ip}:${t.port}`;
      opt.textContent = `${t.vin} — ${t.ip}:${t.port}`;
      sel.appendChild(opt);
    }
    sel.classList.remove("hidden");
    $("conn-addr").value = sel.value; // pre-fill with the first hit
    setStatus(`Discovered ${targets.length} ENET target${targets.length === 1 ? "" : "s"}.`);
  } catch (e) {
    setStatus("Discovery failed: " + e);
  } finally {
    btn.disabled = false;
  }
});

$("enet-discovered").addEventListener("change", () => {
  $("conn-addr").value = $("enet-discovered").value;
});

function renderProbeResult(report, errorMsg) {
  const el = $("probe-result");
  if (!el) return;
  el.innerHTML = "";
  if (!report && !errorMsg) {
    el.className = "conn-banner hidden";
    return;
  }
  const msg = document.createElement("span");
  if (errorMsg) {
    el.className = "conn-banner err";
    msg.textContent = "Adapter check failed: " + errorMsg;
  } else {
    el.className = report.ok ? "conn-banner ok" : "conn-banner warn";
    const parts = [
      `${report.adapter || "Adapter"}: ${report.ok ? "Ready" : "Attention needed"}`,
    ];
    if (report.port) parts.push(`port ${report.port}`);
    if (report.latency_timer_ms != null) parts.push(`latency ${report.latency_timer_ms} ms`);
    if (Array.isArray(report.discovery_responses) && report.discovery_responses.length > 0) {
      parts.push(`${report.discovery_responses.length} DoIP target(s)`);
    }
    if (Array.isArray(report.hints) && report.hints.length > 0) {
      parts.push(report.hints[0]);
    }
    msg.textContent = parts.join(" — ");
  }
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.className = "btn btn-small";
  dismiss.textContent = "Dismiss";
  dismiss.addEventListener("click", () => renderProbeResult(null));
  el.appendChild(msg);
  el.appendChild(dismiss);
}

async function runAdapterProbe() {
  const config = connConfig();
  const report = await invoke("probe_adapter_health", { config });
  lastProbeReport = report;
  renderProbeResult(report, null);
  renderFirstScanGuide();
  return report;
}

$("btn-check-adapter")?.addEventListener("click", async () => {
  const btn = $("btn-check-adapter");
  btn.disabled = true;
  const origText = btn.textContent;
  btn.textContent = "Checking…";
  try {
    await runAdapterProbe();
  } catch (e) {
    renderProbeResult(null, String(e));
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
});

function parseConnectionLifecycle(lifecycle) {
  if (lifecycle === "Disconnected") return { kind: "Disconnected", data: {} };
  if (lifecycle === "Connecting") return { kind: "Connecting", data: {} };
  if (lifecycle && typeof lifecycle === "object") {
    if ("Connected" in lifecycle) return { kind: "Connected", data: lifecycle.Connected || {} };
    if ("Reconnecting" in lifecycle) return { kind: "Reconnecting", data: lifecycle.Reconnecting || {} };
    if ("Faulted" in lifecycle) return { kind: "Faulted", data: lifecycle.Faulted || {} };
  }
  return { kind: "Disconnected", data: {} };
}

function markLiveGaugesReconnecting() {
  kdcanDataSource?.markStale?.();
  if (!liveFreshness) return;
  for (const id of gauges.keys()) {
    liveFreshness.noteError(id);
  }
  refreshFreshnessCells();
}

function renderReconnectBanner(lifecycle) {
  const el = $("reconnect-banner");
  if (!el) return;
  const { kind, data } = parseConnectionLifecycle(lifecycle);
  if (kind === "Reconnecting") {
    el.className = "conn-banner warn";
    const attempt = data.attempt ?? "?";
    const maxAttempts = data.max_attempts ?? "?";
    const detail = data.last_error ? ` (${data.last_error})` : "";
    const hint = data.hint ? ` — ${data.hint}` : "";
    el.textContent = `Connection lost. Reconnecting (attempt ${attempt}/${maxAttempts})${detail}${hint}`;
    return;
  }
  if (kind === "Faulted") {
    el.className = "conn-banner err";
    const reason = data.reason || "Reconnect failed";
    const hint = data.hint ? ` — ${data.hint}` : "";
    el.textContent = `Connection faulted: ${reason}${hint}`;
    return;
  }
  el.className = "conn-banner warn hidden";
  el.textContent = "";
}

function stopConnectionStatePolling() {
  if (reconnectPollTimer !== null) {
    clearInterval(reconnectPollTimer);
    reconnectPollTimer = null;
  }
}

function applyConnectionLifecycle(lifecycle, epoch) {
  if (epoch !== reconnectCancelledEpoch) return;
  const { kind, data } = parseConnectionLifecycle(lifecycle);
  renderReconnectBanner(lifecycle);

  if (kind === "Connected") {
    const transitioned = !connected || wasReconnecting;
    wasReconnecting = false;
    if (!connected) {
      connected = true;
      $("btn-connect").textContent = "Disconnect";
      $("btn-connect").classList.remove("btn-primary");
      $("conn-kind").disabled = true;
    }
    if (transitioned) {
      setStatus("Connected via " + (data.transport_name || "vehicle"));
    }
    return;
  }

  if (kind === "Reconnecting") {
    wasReconnecting = true;
    markLiveGaugesReconnecting();
    setStatus(`Reconnecting (${data.attempt ?? "?"}/${data.max_attempts ?? "?"})…`, false);
    if (!reconnectInFlight) {
      reconnectInFlight = true;
      invoke("attempt_reconnect")
        .then((nextLifecycle) => applyConnectionLifecycle(nextLifecycle, epoch))
        .catch(() => {})
        .finally(() => {
          if (epoch === reconnectCancelledEpoch) reconnectInFlight = false;
        });
    }
    return;
  }

  if (kind === "Faulted") {
    wasReconnecting = false;
    stopConnectionStatePolling();
    stopPolling();
    liveFreshness?.stop();
    refreshFreshnessCells();
    kdcanDataSource?.markStale?.();
    connected = false;
    $("btn-connect").textContent = "Connect";
    $("btn-connect").classList.add("btn-primary");
    $("conn-kind").disabled = false;
    setStatus("Connection faulted", false);
    return;
  }

  if (kind === "Disconnected") {
    wasReconnecting = false;
    stopConnectionStatePolling();
  }
}

async function pollConnectionState() {
  const epoch = reconnectCancelledEpoch;
  try {
    const lifecycle = await invoke("get_connection_state");
    applyConnectionLifecycle(lifecycle, epoch);
  } catch (_e) {
    // Ignore transient state poll errors.
  }
}

function startConnectionStatePolling() {
  stopConnectionStatePolling();
  reconnectPollTimer = setInterval(() => {
    pollConnectionState();
  }, 1500);
}

$("btn-connect").addEventListener("click", async () => {
  if (connectionBusy) return;
  connectionBusy = true;
  connectionError = false;
  reconnectCancelledEpoch++;
  reconnectInFlight = false;
  wasReconnecting = false;
  stopConnectionStatePolling();
  renderReconnectBanner("Disconnected");
  const connectButton = $("btn-connect");
  connectButton.disabled = true;
  $("conn-kind").disabled = true;
  liveReadEpoch++;
  kdcanDataSource?.reset();
  liveFreshness?.reset();
  lastLiveValues = [];
  window.beeemuuLiveGauges?.controller?.resetPeaks();
  try {
    if (connected) {
      stopPolling();
      liveFreshness?.stop();
      refreshFreshnessCells();
      stopWatch();
      clearSecCountdown();
      unlockStates.clear();
      let disconnectFailed = false;
      try {
        await invoke("disconnect");
      } catch (error) {
        disconnectFailed = true;
        log("Disconnect could not be confirmed: " + error + ". Check the cable before reconnecting.");
      }
      connected = false;
      sessionReplay = false;
      modules = [];
      selectedAddress = null;
      lastVehicleInfo = null;
      lastTraffic = [];
      lastLiveValues = [];
      faultMemoryRead = false;
      $("btn-connect").textContent = "Connect";
      $("btn-connect").classList.add("btn-primary");
      $("vehicle-banner").innerHTML = "<span class='vehicle-label'>No vehicle connected</span>";
      setStatus(disconnectFailed ? "Disconnected locally — cable closure unconfirmed" : "Disconnected");
      if ($("replay-controls")) $("replay-controls").classList.add("hidden");
      renderTree();
      refreshFrmCodingCard();
      renderFirstScanGuide();
      renderBeginnerFaultSummary();
      window.beeemuuV3._notify();
      return;
    }
    if (sessionReplay) {
      sessionReplay = false;
      modules = [];
      selectedAddress = null;
      lastVehicleInfo = null;
      lastTraffic = [];
      lastLiveValues = [];
      faultMemoryRead = false;
      window.beeemuuV3._notify();
      $("ecu-tree").innerHTML = "<li class='tree-empty'>Connect and run a vehicle test to identify control units.</li>";
      $("fault-rows").innerHTML = "<tr><td colspan='3' class='muted'>Select a control unit.</td></tr>";
      $("info-body").innerHTML = "<p class='muted'>Connect and click 'Read vehicle' to read VIN, decode it, and read mileage.</p>";
      $("traffic-rows").innerHTML = "<tr><td colspan='6' class='muted'>No traffic yet. Connect and interact with the car.</td></tr>";
      $("btn-connect").textContent = "Connect";
      $("btn-connect").classList.add("btn-primary");
      $("vehicle-banner").innerHTML = "<span class='vehicle-label'>No vehicle connected</span>";
      setStatus("Disconnected");
      refreshFrmCodingCard();
      renderFirstScanGuide();
      renderBeginnerFaultSummary();
      return;
    }
    try {
      setStatus("Connecting…", false);
      const config = connConfig();
      if ((config.kind === "kdcan" || config.kind === "kdcan_auto") && !config.port) {
        throw new Error("No cable port selected.");
      }
      if (config.kind === "replay" && (!Array.isArray(config.entries) || config.entries.length === 0)) {
        throw new Error("No replay file loaded.");
      }
      const info = await invoke("connect", { config });
      connected = true;
      lastProbeReport = null;
      renderProbeResult(null);
      renderReconnectBanner("Disconnected");
      if ($("replay-controls")) {
        $("replay-controls").classList.toggle("hidden", info.transport_name !== "replay");
        if (info.transport_name === "replay" && typeof refreshReplayInspector === "function") {
          refreshReplayInspector();
        }
      }
      $("btn-connect").textContent = "Disconnect";
      const vin = info.vin ? `VIN ${info.vin}` : "VIN unavailable";
      $("vehicle-banner").innerHTML =
        `<span class='vehicle-label'>${escapeHtml(info.transport_name)} &nbsp;·&nbsp; ${escapeHtml(vin)}</span>`;
      setStatus("Connected via " + info.transport_name);
      log("");
      // Auto-select suggested profile if available
      if (info.suggested_profile) {
        const liveSel = $("live-profile");
        const logSel = $("log-profile");
        // Only switch if the profile exists in the dropdown
        const exists = Array.from(liveSel.options).some((o) => o.value === info.suggested_profile);
        if (exists) {
          liveSel.value = info.suggested_profile;
          logSel.value = info.suggested_profile;
          // Trigger change to rebuild gauges / log params
          liveSel.dispatchEvent(new Event("change"));
          log("Auto-selected profile: " + info.suggested_profile);
        }
      }
      saveSettings();
      refreshFrmCodingCard();
      renderFirstScanGuide();
      renderBeginnerFaultSummary();
      startConnectionStatePolling();
    } catch (e) {
      setStatus("Disconnected");
      log("Connect failed: " + e);
      connectionError = true;
      try {
        await runAdapterProbe();
      } catch (_probeErr) {
        // Best-effort auto-probe; guide still renders connectionError recovery.
      }
      renderFirstScanGuide();
    }
  } finally {
    connectionBusy = false;
    connectButton.disabled = false;
    $("conn-kind").disabled = connected;
  }
});

/* ---------------- vehicle test / module tree ---------------- */
$("btn-scan").addEventListener("click", async () => {
  if (!connected) { log("Connect first."); return; }
  setStatus("Vehicle test running…");
  $("ecu-tree").innerHTML = "<li class='tree-empty'>Identifying control units…</li>";
  try {
    modules = await invoke("scan_modules");
    faultMemoryRead = false;
    lastDtcs = [];
    const status = await invoke("security_status");
    unlockStates = new Map(status.map((s) => [s.address, s.unlocked]));
    renderTree();
    fillExplorerEcus();
    fillSecurityEcus();
    window.beeemuuV3._notify();
    window.dispatchEvent(new CustomEvent("beemuu:vehicle-scan"));
    const found = modules.filter((m) => m.present).length;
    setStatus(`Vehicle test complete — ${found} control units found`);
    refreshFrmCodingCard();
    renderFirstScanGuide();
    renderBeginnerFaultSummary();
  } catch (e) {
    log("Scan failed: " + e);
    setStatus("Connected");
  }
});

function renderTree() {
  const ul = $("ecu-tree");
  ul.innerHTML = "";
  for (const m of modules) {
    const li = document.createElement("li");
    const div = document.createElement("div");
    div.className = "ecu-item" + (m.present ? "" : " absent") +
      (m.address === selectedAddress ? " selected" : "");
    const faults = m.fault_count ?? 0;
    const statusCls = !m.present ? "" : faults > 0 ? "faults" : "ok";
    const isUnlocked = unlockStates.get(m.address) ?? false;
    const secIcon = m.present
      ? `<span class="sec-icon ${isUnlocked ? "sec-icon-unlocked" : "sec-icon-locked"}" title="${isUnlocked ? "Unlocked" : "Locked"}">${isUnlocked ? "🔓" : "🔒"}</span>`
      : "";
    div.innerHTML =
      `<span class="ecu-status ${statusCls}"></span>` +
      `<span class="ecu-name">${escapeHtml(m.name)}</span>` +
      secIcon +
      `<span class="ecu-desc">${escapeHtml(m.description)}</span>` +
      (m.present && faults > 0 ? `<span class="ecu-badge">${faults}</span>` : "");
    if (m.present) {
      div.addEventListener("click", () => selectModule(m.address));
    }
    li.appendChild(div);
    ul.appendChild(li);
  }
  renderFirstScanGuide();
}

async function selectModule(address) {
  selectedAddress = address;
  faultMemoryRead = false;
  renderTree();
  renderBeginnerFaultSummary();
  window.beeemuuV3._notify();
  const m = modules.find((x) => x.address === address);
  $("detail-title").textContent = `Fault memory — ${m.name}`;
  const identEl = $("ecu-ident");
  identEl.textContent = m.ident || "";
  identEl.classList.toggle("hidden", !m.ident);
  $("btn-read-faults").disabled = false;
  $("btn-export-faults").disabled = false;
  $("btn-clear-faults").disabled = sessionReplay;
  $("freeze-panel").classList.add("hidden");
  showObdPidPanel();
  await readFaults();
  renderFirstScanGuide();
  renderBeginnerFaultSummary();
  await loadOracle(address);
}

async function readFaults() {
  if (selectedAddress == null) return;
  const tbody = $("fault-rows");
  tbody.innerHTML = "<tr><td colspan='3' class='muted'>Reading…</td></tr>";

  // Best-effort: append a "Source" link to a fault row's description
  // cell once the hosted API resolves a community URL for the code.
  // The row renders immediately; the link is filled in async.
  function enrichRowWithSource(tr, code) {
    if (!window.beeemuuDtcSourceLookup) return;
    window.beeemuuDtcSourceLookup.lookup(code).then((url) => {
      if (!url) return;
      const link = window.beeemuuDtcConfidence ? window.beeemuuDtcConfidence.sourceLinkHtml(url) : "";
      if (!link) return;
      const cell = tr.querySelector("td:nth-child(2)");
      if (cell && !cell.querySelector(".dtc-source")) cell.insertAdjacentHTML("beforeend", link);
    });
  }

  // Wiring Detective: if the code has a known circuit, append an expandable
  // card row under the fault row. Pure lookup; no-op when unknown.
  function appendWiringCard(tr, code) {
    if (!window.beeemuuWiringDetective) return;
    const html = window.beeemuuWiringDetective.cardHtml(code);
    if (!html) return;
    const cardRow = document.createElement("tr");
    cardRow.className = "wiring-row";
    const cell = document.createElement("td");
    cell.colSpan = 3;
    cell.innerHTML = html;
    cardRow.appendChild(cell);
    tr.after(cardRow);
  }

  // In session replay, faults are already in the module data.
  if (sessionReplay) {
    const m = modules.find((x) => x.address === selectedAddress);
    const dtcs = m?.dtcs || [];
    lastDtcs = dtcs;
    faultMemoryRead = true;
    window.beeemuuV3._notify();
    window.dispatchEvent(new CustomEvent("beemuu:fault-read", { detail: { address: selectedAddress, dtcs } }));
    if (dtcs.length === 0) {
      tbody.innerHTML = `<tr><td colspan='3' class='fault-ok'>No faults stored. <span class="muted">This module's fault memory is clear — a useful baseline. Try scanning other modules (DME, EGS, DSC) to confirm the vehicle's overall health.</span></td></tr>`;
      return;
    }
    tbody.innerHTML = "";
    for (const d of dtcs) {
      const tr = document.createElement("tr");
      tr.className = "fault-clickable";
      const badge = window.beeemuuDtcConfidence ? window.beeemuuDtcConfidence.badgeFor(d) : null;
      tr.innerHTML =
        `<td class="fault-code">${escapeHtml(d.code)}</td>` +
        `<td>${escapeHtml(d.text)}${badge ? ` <span class="${badge.className}" title="${badge.label} description">${badge.label}</span>` : ""}</td>` +
        `<td class="muted">${escapeHtml(d.status_text)}</td>`;
      tr.addEventListener("click", () => showFreezeFrame(d.code));
      enrichRowWithSource(tr, d.code);
      appendWiringCard(tr, d.code);
      tbody.appendChild(tr);
    }
    return;
  }

  try {
    const dtcs = await invoke("read_faults", { address: selectedAddress });
    lastDtcs = dtcs;
    faultMemoryRead = true;
    window.beeemuuV3._notify();
    window.dispatchEvent(new CustomEvent("beemuu:fault-read", { detail: { address: selectedAddress, dtcs } }));
    // v0.12.0 Fault Memory: record this read to the local history if the
    // user opted in. Best-effort — a recording failure (e.g. home dir not
    // writable, slice 2 PR #144 not yet merged) should not break the
    // DTC read UI. Empty-dtc reads are not recorded by design (the
    // timeline is "I saw these faults", not "I read this module").
    if (
      dtcs.length > 0 &&
      window.beeemuuDtcHistory &&
      typeof window.beeemuuDtcHistory.recordDtcRead === "function" &&
      $("record-dtc-history") &&
      $("record-dtc-history").checked
    ) {
      try {
        const vin = ($("info-vin") && $("info-vin").textContent) ? $("info-vin").textContent.trim() : null;
        const summary = await window.beeemuuDtcHistory.recordDtcRead(vin, selectedAddress, dtcs);
        log(`Recorded ${summary.appended} DTC${summary.appended === 1 ? "" : "s"} to ${summary.file_path}`);
      } catch (recErr) {
        log("DTC history record skipped: " + recErr);
      }
    }
    if (dtcs.length === 0) {
      tbody.innerHTML = `<tr><td colspan='3' class='fault-ok'>No faults stored. <span class="muted">This module's fault memory is clear — a useful baseline. Try scanning other modules (DME, EGS, DSC) to confirm the vehicle's overall health.</span></td></tr>`;
      return;
    }
    tbody.innerHTML = "";
    for (const d of dtcs) {
      const tr = document.createElement("tr");
      tr.className = "fault-clickable";
      const badge = window.beeemuuDtcConfidence ? window.beeemuuDtcConfidence.badgeFor(d) : null;
      tr.innerHTML =
        `<td class="fault-code">${escapeHtml(d.code)}</td>` +
        `<td>${escapeHtml(d.text)}${badge ? ` <span class="${badge.className}" title="${badge.label} description">${badge.label}</span>` : ""}</td>` +
        `<td class="muted">${escapeHtml(d.status_text)}</td>`;
      tr.addEventListener("click", () => showFreezeFrame(d.code));
      enrichRowWithSource(tr, d.code);
      appendWiringCard(tr, d.code);
      tbody.appendChild(tr);
    }
    // v0.12.0 Fault Memory (slice 5): if the local history has
    // past occurrences of any DTC the user just read, surface a
    // "seen before" banner under the table. Best-effort — a query
    // failure hides the banner silently rather than breaking the
    // DTC read flow.
    await renderHistoryCallout(dtcs);
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan='3' class='muted'>Read failed: ${escapeHtml(String(e))}</td></tr>`;
  }
}

// v0.12.0 Fault Memory (slice 5) — "seen before" callout.
//
// When the user reads faults, query the local DTC history and surface
// any past occurrences of the codes they just read. Pure frontend
// read; matches the plan's "headline UI moment of the cycle".
//
// Best-effort: any failure (no Tauri backend, no history file, query
// error) hides the callout silently rather than breaking the DTC read.
async function renderHistoryCallout(dtcs) {
  const banner = $("fault-history-callout");
  const list = $("fault-history-callout-list");
  if (!banner || !list) return;
  // Always start by hiding — only show when the helper says so.
  banner.classList.add("hidden");
  list.innerHTML = "";
  lastRecurringCallouts = [];
  if (!Array.isArray(dtcs) || dtcs.length === 0) return;
  if (!window.beeemuuDtcHistory || typeof window.beeemuuDtcHistory.queryDtcHistory !== "function") return;
  if (!window.beeemuuRecurringDtc || typeof window.beeemuuRecurringDtc.computeCallout !== "function") return;
  let summary;
  try {
    const vin = ($("info-vin") && $("info-vin").textContent) ? $("info-vin").textContent.trim() : null;
    summary = await window.beeemuuDtcHistory.queryDtcHistory(vin, null);
  } catch (_) {
    return; // best-effort: query failed → no banner
  }
  const rows = window.beeemuuRecurringDtc.computeCallout(dtcs, summary, Date.now());
  lastRecurringCallouts = Array.isArray(rows) ? rows : [];
  if (!rows || rows.length === 0) return;
  banner.classList.remove("hidden");
  list.innerHTML = "";
  for (const r of rows) {
    const li = document.createElement("li");
    li.className = "fault-history-callout-item";
    const mod = r.same_address ? "same module" : "different module";
    li.innerHTML =
      `<span class="fault-history-callout-code">${escapeHtml(r.code)}</span>` +
      ` appeared <b>${r.occurrences}</b> time${r.occurrences === 1 ? "" : "s"} ` +
      `in the past 14 days (last: ${escapeHtml(r.last_seen_human)}, ${escapeHtml(mod)})`;
    list.appendChild(li);
  }
}

async function showFreezeFrame(code) {
  const panel = $("freeze-panel");
  const body = $("freeze-body");
  $("freeze-code").textContent = code;
  body.innerHTML = "<span class='muted'>Reading…</span>";
  panel.classList.remove("hidden");
  try {
    let items;
    if (sessionReplay) {
      const m = modules.find((x) => x.address === selectedAddress);
      const dtc = m?.dtcs?.find((d) => d.code === code);
      items = dtc?.freeze_frame || [];
    } else {
      items = await invoke("read_freeze_frame", { address: selectedAddress, code });
    }
    body.innerHTML = "";
    if (items.length === 0) {
      body.innerHTML = "<span class='muted'>No freeze frame available.</span>";
    } else {
      for (const it of items) {
        const cell = document.createElement("div");
        cell.className = "freeze-item";
        cell.innerHTML = `<div class="fi-label">${escapeHtml(it.label)}</div><div class="fi-value">${escapeHtml(it.value)}</div>`;
        body.appendChild(cell);
      }
    }
  } catch (e) {
    body.innerHTML = `<span class='muted'>No freeze frame available (${escapeHtml(String(e))})</span>`;
  }
  // Also load second opinion + schematics for this DTC. These are
  // async and independent of each other; we run them both and the UI
  // surfaces each panel as data arrives.
  await Promise.all([
    loadOpinion(code),
    loadSchematics(code),
    loadTestPlan(code),
    loadServiceManual(code),
  ]);
}

function loadServiceManual(code) {
  const panel = $("service-manual-panel");
  const body = $("service-manual-body");
  if (!panel || !body) return;
  const api = window.beeemuuServiceManual;
  const url = api && api.manualUrl ? api.manualUrl(code) : null;
  if (!url) {
    panel.classList.add("hidden");
    return;
  }
  panel.classList.remove("hidden");
  const label = (window.beeemuuI18n && window.beeemuuI18n.t)
    ? window.beeemuuI18n.t("service_manual")
    : "Service manual";
  body.innerHTML = `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(label)} ${escapeHtml(code)}</a>`;
}

/* ---------- related schematics (CC0 wiring diagrams) ----------
 *
 * Renders the cross-link list for the active DTC into the
 * #schematics-panel. The panel is mounted in index.html below the
 * freeze-frame and second-opinion panels. The Tauri command
 * `fetch_dtc_schematics` calls the hosted backend over HTTPS; on
 * error (network or 4xx) the panel degrades gracefully with a
 * one-line message.
 */
async function loadSchematics(code) {
  const panel = $("schematics-panel");
  const body = $("schematics-body");
  const codeEl = $("schematics-code");
  if (!panel || !body) return;
  panel.classList.remove("hidden");
  codeEl.textContent = code || "";
  body.innerHTML = "<span class='muted'>Looking up related wiring diagrams…</span>";
  try {
    const result = await invoke("fetch_dtc_schematics", { code });
    renderSchematics(result);
  } catch (e) {
    body.innerHTML =
      `<span class='sch-error'>Schematics unavailable: ${escapeHtml(String(e))}</span>`;
  }
}

function renderSchematics(result) {
  const body = $("schematics-body");
  const code = (result?.code || "").toUpperCase();
  const items = result?.results || [];
  if (!items.length) {
    body.innerHTML =
      `<span class='sch-empty'>No CC0 schematics curated for ${escapeHtml(code)} yet.</span>`;
    return;
  }
  const cards = items.map((r) => {
    const title = r.schematic?.title || r.schematic_slug || "(unknown)";
    const meta = [
      r.schematic?.series,
      r.schematic?.system,
      yearRange(r.schematic),
    ].filter(Boolean).join(" · ");
    const license = r.schematic?.license || "CC0";
    // The relative URL the API hands back is relative to api.beemuu.com.
    // For the desktop app, we want to open it in the user's browser;
    // we don't try to render the SVG inline (out of scope for the
    // sidebar — that's the hosted schematics viewer's job).
    const rawUrl = r.schematic?.url || "";
    const absoluteUrl = rawUrl.startsWith("http")
      ? rawUrl
      : `https://api.beemuu.com${rawUrl}`;
    const note = r.note ? `<div class="sch-note">"${escapeHtml(r.note)}"</div>` : "";
    const dtcMissing = r.dtc === null;
    const linkClass = dtcMissing ? "sch-link disabled" : "sch-link";
    const linkAttrs = dtcMissing
      ? `aria-disabled="true" title="Referenced DTC not yet in catalog"`
      : `target="_blank" rel="noopener"`;
    const linkTitle = dtcMissing
      ? "Referenced DTC not yet in catalog"
      : `Open ${title} (${license})`;
    return `
      <li class="sch-card">
        <div class="sch-title">${escapeHtml(title)}</div>
        <a class="${escapeHtml(linkClass)}" ${linkAttrs} href="${escapeHtml(absoluteUrl)}" title="${escapeHtml(linkTitle)}">Open</a>
        <div class="sch-meta">${escapeHtml(meta)} · ${escapeHtml(license)}</div>
        ${note}
      </li>`;
  }).join("");
  body.innerHTML = `<ul class="sch-list">${cards}</ul>`;
}

function yearRange(s) {
  if (!s) return "";
  if (s.year_from && s.year_to) return `${s.year_from}–${s.year_to}`;
  if (s.year_from) return `${s.year_from}–`;
  if (s.year_to) return `–${s.year_to}`;
  return "";
}

async function loadOpinion(code) {
  const panel = $("opinion-panel");
  const body = $("opinion-body");
  panel.classList.remove("hidden");
  body.innerHTML = "<span class='muted'>Loading perspectives…</span>";
  try {
    const dtc = lastDtcs.find((d) => d.code === code);
    const dtcText = dtc?.text || "";
    const result = await invoke("get_opinions", { dtcCode: code, dtcText: dtcText });
    renderOpinion(result);
  } catch (e) {
    body.innerHTML = `<span class='muted'>No opinions available: ${escapeHtml(String(e))}</span>`;
  }
}

function renderOpinion(result) {
  const body = $("opinion-body");
  if (!result.perspectives || result.perspectives.length === 0) {
    body.innerHTML = `<span class='muted'>No community opinions yet for ${escapeHtml(result.dtc_code)}. Be the first to contribute one!</span>`;
    return;
  }
  let html = '<div class="opinion-tabs">';
  const perspectives = ["diy", "indie", "dealer"];
  for (const p of perspectives) {
    const has = result.perspectives.some((o) => o.perspective === p);
    if (has) {
      html += `<button class="opinion-tab ${p === 'diy' ? 'active' : ''}" data-pov="${p}">${p.toUpperCase()}</button>`;
    }
  }
  html += '</div>';
  html += '<div class="opinion-cards">';
  for (const o of result.perspectives) {
    const cost = o.cost_usd ? ` · ~$${escapeHtml(String(o.cost_usd))}` : '';
    const time = o.time_estimate ? ` · ${escapeHtml(o.time_estimate)}` : '';
    const diff = o.difficulty ? ` · ${escapeHtml(o.difficulty)}` : '';
    const source = o.source_url
      ? `<a href="${escapeHtml(o.source_url)}" target="_blank" class="op-source">${escapeHtml(o.source)}</a>`
      : `<span class="op-source">${escapeHtml(o.source)}</span>`;
    const pov = escapeHtml(o.perspective || "");
    html += `<div class="opinion-card op-card-${pov}">
      <div class="op-perspective op-perspective-${pov}">${escapeHtml((o.perspective || "").toUpperCase())}</div>
      <div class="op-action">${escapeHtml(o.action)}</div>
      <div class="op-meta">${cost}${time}${diff}</div>
      <div class="op-note">${escapeHtml(o.note)}</div>
      ${source}
    </div>`;
  }
  html += '</div>';
  body.innerHTML = html;
  body.querySelectorAll(".opinion-tab").forEach((t) =>
    t.addEventListener("click", () => switchOpinionTab(t)));
}

function switchOpinionTab(btn) {
  const pov = btn.dataset.pov;
  const body = $("opinion-body");
  body.querySelectorAll(".opinion-tab").forEach((t) => t.classList.remove("active"));
  btn.classList.add("active");
  body.querySelectorAll(".opinion-card").forEach((c) => {
    c.style.display = c.classList.contains(`op-card-${pov}`) ? "block" : "none";
  });
}

/* ---------- guided fault-finding walkthrough (v0.9.0 PR #4) ---------- *
 * Renders the branching test plan for the active DTC into the
 * #walkthrough-panel, mounted in index.html beside the opinion /
 * schematics panels. The plan graph comes from the read-only
 * `get_test_plan` Rust command (v0.9.0 PR #3); branch *traversal* is
 * pure UI state computed by `TestPlanWalk.walk` (src/js/testplan_walk.js),
 * unit-tested under `node --test`. The command is stateless — the UI
 * owns the answer sequence. Pattern mirrors loadOpinion/loadSchematics:
 * async, independent, surfaces as data arrives, degrades gracefully.
 */

// The live answer sequence taken by the user for the active DTC. Reset
// whenever a new DTC is opened. Empty = sitting at the entry step.
let walkAnswers = [];
let walkPlan = null;

window.addEventListener("beemuu:restore-guided-check", event => {
  const saved = event.detail;
  if (!saved || !saved.plan || typeof saved.plan.dtc !== "string" || !Array.isArray(saved.plan.steps)
      || !Array.isArray(saved.answers) || saved.answers.length > 100
      || !saved.answers.every(answer => typeof answer === "string")) {
    log("The saved guided check is invalid and cannot be reopened.");
    return;
  }
  walkPlan = saved.plan;
  walkAnswers = saved.answers.slice();
  $("walkthrough-panel").classList.remove("hidden");
  $("walkthrough-code").textContent = walkPlan.dtc;
  $("btn-walk-share").disabled = false;
  $("btn-walk-json").disabled = false;
  renderWalkStep();
  document.querySelector('[data-view="vehicle"]')?.click();
  $("walkthrough-panel").scrollIntoView({ block: "nearest" });
});

function walkSourceLabel(source) {
  // The per-step `source` cites an in-repo file (e.g.
  // community/opinions/2A82.toml). Render it as a quiet mono caption.
  return source ? escapeHtml(source) : "";
}

function renderWalkStep() {
  const body = $("walkthrough-body");
  if (!walkPlan) {
    body.innerHTML = "<span class='muted'>Click a DTC row to start a guided test plan, where one exists.</span>";
    return;
  }
  const r = TestPlanWalk.walk(walkPlan, walkAnswers);
  const step = r.current;

  let ffContext = "";
  if (!r.done && !r.invalid && step && step.id === TestPlanWalk.entryStep(walkPlan)) {
    const lookup = window.beeemuuWalkFreeze && window.beeemuuWalkFreeze.lookupFreezeFrame;
    const frames = lookup
      ? lookup({ dtcs: lastDtcs, modules, address: selectedAddress, code: walkPlan.dtc })
      : [];
    if (frames.length) {
      const parts = frames.map((f) => `${escapeHtml(f.label)} ${escapeHtml(f.value)}`).join(" · ");
      ffContext = `<div class="wt-ff">At fault time: ${parts}</div>`;
    }
  }

  if (r.invalid) {
    body.innerHTML =
      `<div class="wt-invalid">⚠ This plan step has no valid branch for that answer. The plan author needs to fix it — your spot is preserved.</div>` +
      (step ? renderStepCard(step, r, ffContext, true) : "");
    return;
  }

  if (r.done) {
    body.innerHTML =
      `<div class="wt-conclusion">✅ Conclusion: ${escapeHtml(step.conclusion || "")}</div>` +
      `<div class="wt-source">${walkSourceLabel(step.source)}</div>` +
      `<button class="wt-restart" id="wt-restart">↻ Start over</button>` +
      breadcrumbHtml(r);
    const restart = $("wt-restart");
    if (restart) restart.addEventListener("click", () => {
      walkAnswers = [];
      renderWalkStep();
    });
    return;
  }

  body.innerHTML = renderStepCard(step, r, ffContext, false) + breadcrumbHtml(r);
}

function renderStepCard(step, r, ffContext, frozen) {
  if (!step) return "";
  const m = step.measurement || null;
  let measureHtml = "";
  if (m) {
    if (m.kind === "did") {
      const did = m.did || "";
      const range = (m.expected_min != null && m.expected_max != null)
        ? ` (expect ${m.expected_min}–${m.expected_max})`
        : "";
      const label = m.label ? escapeHtml(m.label) : "live data";
      measureHtml =
        `<div class="wt-measure">📟 Measure: ${label} <code>${escapeHtml(did)}</code>${escapeHtml(range)}` +
        ` <button class="wt-deeplink" data-did="${escapeHtml(did)}">Open in Live Data</button></div>`;
    } else {
      const q = m.question ? escapeHtml(m.question) : "Observe:";
      measureHtml = `<div class="wt-measure">👀 ${q}</div>`;
    }
  }
  const instr = step.instruction ? escapeHtml(step.instruction) : "";
  const opts = TestPlanWalk.optionsFor(step);
  const buttons = opts
    .map((o) => `<button class="wt-answer" data-ans="${escapeHtml(o.answer)}">${escapeHtml(o.label)}</button>`)
    .join("");
  const source = walkSourceLabel(step.source);

  const html =
    `${ffContext}` +
    `<div class="wt-step">` +
    `<div class="wt-instr">${instr}</div>` +
    `${measureHtml}` +
    `<div class="wt-buttons">${buttons}</div>` +
    `<div class="wt-source">${source}</div>` +
    `</div>`;
  // Wire buttons after insertion.
  queueMicrotask(() => {
    document.querySelectorAll("#walkthrough-body .wt-answer").forEach((b) => {
      b.onclick = () => {
        walkAnswers.push(b.dataset.ans);
        renderWalkStep();
      };
    });
    const dl = document.querySelector("#walkthrough-body .wt-deeplink");
    if (dl) dl.onclick = () => openLiveDataForDid(dl.dataset.did);
  });
  return html;
}

function breadcrumbHtml(r) {
  const crumbs = r.path
    .filter((p) => p.answer)
    .map((p) => {
      const label = p.answer === "pass" ? "Pass" : p.answer === "fail" ? "Fail" : "→";
      return `<span class="wt-crumb">${escapeHtml(label)}</span>`;
    })
    .join("");
  return crumbs ? `<div class="wt-breadcrumb">Path: ${crumbs}</div>` : "";
}

// Best-effort deep link: jump to the Live Data tab and preselect the DID
// if the panel supports it. Degrades to a no-op if Live Data isn't wired
// for DID preselection in this build.
function openLiveDataForDid(did) {
  const tab = document.querySelector('[data-view="live"]') || document.querySelector("#tab-live");
  if (tab && tab.click) tab.click();
  // Surface the DID so the user can poll it manually; the live panel is
  // the read verb and stays the source of truth for measured values.
  log(`Open Live Data and poll ${did} to compare against the plan's expected range.`);
}

// v0.11.0 PR — Share walkthrough: snapshot the current walkthrough
// (plan + answers + log chart + freeze frame + meta) into a single
// self-contained HTML file the user can attach to a forum post. Pure
// frontend — no Rust round-trip beyond the existing `export_text` IPC.
// The bundle is stateless (a static render of the snapshot) so we don't
// need to inline the reducer source; the chart is pre-rendered to SVG
// at export time via the existing `window.beeemuuSvg.chartToSvg`.
$("btn-walk-share").addEventListener("click", async () => {
  if (!walkPlan) { log("No walkthrough loaded yet."); return; }
  if (!window.beeemuuWalkthroughBundle || !window.beeemuuWalkthroughBundle.buildBundleHtml) {
    log("Walkthrough bundle module not loaded.");
    return;
  }
  // Snapshot the log series into the chart data shape the bundle expects.
  // Use a single fake "Chart-like" object so we can reuse chartToSvg().
  const datasets = [...logSeries.entries()].map(([, s]) => ({
    label: s.label,
    borderColor: s.color,
    data: typeof s.getAllData === "function" ? s.getAllData() : [],
  })).filter((d) => d.data.length > 0);
  let logChartSvg = "";
  if (datasets.length && window.beeemuuSvg && typeof window.beeemuuSvg.chartToSvg === "function") {
    try {
      logChartSvg = window.beeemuuSvg.chartToSvg({ data: { datasets } }) || "";
    } catch (e) {
      log("Chart render for bundle failed: " + e);
    }
  }
  // Freeze-frame context for the current DTC, if the active DTC row carries it.
  let freezeFrame = [];
  try {
    const lookup = window.beeemuuWalkFreeze && window.beeemuuWalkFreeze.lookupFreezeFrame;
    freezeFrame = lookup
      ? lookup({ dtcs: lastDtcs, modules, address: selectedAddress, code: walkPlan.dtc })
      : [];
  } catch (_) { /* best-effort */ }
  const html = window.beeemuuWalkthroughBundle.buildBundleHtml({
    plan: walkPlan,
    walkAnswers: walkAnswers.slice(),
    logChartSvg,
    freezeFrame,
    logSnippet: window.beeemuuWalkthroughBundle.snippetFromLogSeries
      ? window.beeemuuWalkthroughBundle.snippetFromLogSeries(logSeries)
      : [],
    meta: {
      vehicleLabel: $("info-vin") ? $("info-vin").textContent || "" : "",
      profileName: $("log-profile") ? $("log-profile").value || "" : "",
      appVersion: "2.2.0",
      exportedAtIso: new Date().toISOString(),
    },
  });
  if (!html) { log("Failed to build walkthrough bundle."); return; }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const safeDtc = (walkPlan.dtc || "unknown").replace(/[^A-Za-z0-9_-]/g, "_");
  try {
    const path = await invoke("export_text", {
      filename: `beeemuu-walkthrough-${safeDtc}-${stamp}.html`,
      content: html,
    });
    log("Walkthrough saved: " + path);
  } catch (e) {
    log("Walkthrough export failed: " + e);
  }
});

// v0.17.2 slice — JSON snapshot export. Mirrors the HTML share handler
// above but emits the machine-readable snapshot (buildSnapshotJson) so a
// user can hand a walkthrough to the Snapshot Compare tool or a script.
$("btn-walk-json").addEventListener("click", async () => {
  if (!walkPlan) { log("No walkthrough loaded yet."); return; }
  if (!window.beeemuuWalkthroughBundle || !window.beeemuuWalkthroughBundle.buildSnapshotJson) {
    log("Walkthrough bundle module not loaded.");
    return;
  }
  let freezeFrame = [];
  try {
    const lookup = window.beeemuuWalkFreeze && window.beeemuuWalkFreeze.lookupFreezeFrame;
    freezeFrame = lookup
      ? lookup({ dtcs: lastDtcs, modules, address: selectedAddress, code: walkPlan.dtc })
      : [];
  } catch (_) { /* best-effort */ }
  const json = window.beeemuuWalkthroughBundle.buildSnapshotJson({
    plan: walkPlan,
    walkAnswers: walkAnswers.slice(),
    freezeFrame,
    logSnippet: window.beeemuuWalkthroughBundle.snippetFromLogSeries
      ? window.beeemuuWalkthroughBundle.snippetFromLogSeries(logSeries)
      : [],
    meta: {
      vehicleLabel: $("info-vin") ? $("info-vin").textContent || "" : "",
      profileName: $("log-profile") ? $("log-profile").value || "" : "",
      appVersion: "2.2.0",
      exportedAtIso: new Date().toISOString(),
    },
  });
  if (!json) { log("Failed to build walkthrough JSON snapshot."); return; }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const safeDtc = (walkPlan.dtc || "unknown").replace(/[^A-Za-z0-9_-]/g, "_");
  try {
    const path = await invoke("export_text", {
      filename: `beeemuu-walkthrough-${safeDtc}-${stamp}.json`,
      content: json,
    });
    log("Walkthrough JSON saved: " + path);
  } catch (e) {
    log("Walkthrough JSON export failed: " + e);
  }
});

async function loadTestPlan(code) {
  const panel = $("walkthrough-panel");
  const body = $("walkthrough-body");
  const codeEl = $("walkthrough-code");
  const verifiedEl = $("walkthrough-verified");
  if (!panel || !body) return;
  panel.classList.remove("hidden");
  codeEl.textContent = code || "";
  walkPlan = null;
  walkAnswers = [];
  body.innerHTML = "<span class='muted'>Looking up a guided test plan…</span>";
  try {
    const plan = await invoke("get_test_plan", { dtcCode: code });
    // Plan-level verification badge. Render only once the plan is
    // resolved: `meta.verified` ("needs verification" default, "verified"
    // after a real-car harness walk) drives the label + the click target
    // (the harness doc that explains how to upgrade it). Absent marker =>
    // no badge (legacy plans).
    if (verifiedEl) {
      renderPlanVerifiedBadge(verifiedEl, plan ? plan.verified : undefined);
    }
    if (!plan || !plan.steps || plan.steps.length === 0) {
      body.innerHTML = "<span class='muted'>No guided test plan curated for this DTC yet. Contribute one via docs/testplans.md.</span>";
      const share = $("btn-walk-share");
      if (share) share.disabled = true;
      const jsonBtn = $("btn-walk-json");
      if (jsonBtn) jsonBtn.disabled = true;
      return;
    }
    walkPlan = plan;
    const share = $("btn-walk-share");
    if (share) share.disabled = false;
    const jsonBtn = $("btn-walk-json");
    if (jsonBtn) jsonBtn.disabled = false;
    renderWalkStep();
  } catch (e) {
    body.innerHTML = `<span class='muted'>No guided test plan available: ${escapeHtml(String(e))}</span>`;
  }
}

// Render the plan verification badge into `el` from the TOML meta.verified
// string. The NEEDS VERIFICATION badge links to the real-car harness doc
// (the procedure to upgrade it); a verified plan shows a static green tag.
function renderPlanVerifiedBadge(el, verified) {
  const v = plan_verified_state(verified);
  if (!v) {
    el.className = "walkthrough-verified hidden";
    el.removeAttribute("title");
    el.onclick = null;
    return;
  }
  el.textContent = v.label;
  el.className = `walkthrough-verified ${v.cls}`;
  if (v.href) {
    el.title = v.title;
    el.style.cursor = "pointer";
    el.onclick = () => window.open(v.href, "_blank", "noopener");
  } else {
    el.removeAttribute("title");
    el.style.cursor = "default";
    el.onclick = null;
  }
}

// Map the plan's meta.verified string to badge label + class (+ optional
// harness link). NEEDS VERIFICATION links to the real-car validation
// harness doc (the procedure to upgrade the plan); VERIFIED is static.
// Returns null when the marker is absent, so legacy/unknown plans show
// nothing.
function plan_verified_state(verified) {
  if (verified === "verified") {
    return { label: "✓ Verified", cls: "is-verified" };
  }
  if (verified === "needs verification") {
    return {
      label: "NEEDS VERIFICATION",
      cls: "is-unverified",
      href: "https://github.com/ohgeeceee/beeemuu/blob/main/docs/validation/testplans.md",
      title: "Plan not yet confirmed on a real car — open the validation harness to upgrade it",
    };
  }
  return null;
}

/* ---------- secure snapshot share ---------- */

async function doSecureShare() {
  if (!connected && !sessionReplay) { log("Connect first or load a session."); return; }
  try {
    setStatus("Preparing secure share…");
    const json = await invoke("export_session");
    const snapshot = JSON.parse(json);
    const anon = await invoke("anonymize_snapshot", { snapshot });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const path = await invoke("export_text", {
      filename: `beeemuu-secure-${stamp}.json`,
      content: anon
    });
    log("Secure snapshot saved: " + path);
    setStatus(sessionReplay ? "Session replay (offline)" : "Connected");
  } catch (e) {
    log("Secure share failed: " + e);
    setStatus(sessionReplay ? "Session replay (offline)" : "Connected");
  }
}

$("btn-read-faults").addEventListener("click", async () => {
  await readFaults();
  renderFirstScanGuide();
  renderBeginnerFaultSummary();
});

/* ---------------- OBD-II PID scan ---------------- */
// Show the OBD-II panel only when a present ECU is selected. Hidden
// alongside the rest of the detail panels when nothing is selected.
function showObdPidPanel() {
  const panel = $("obd-pid-panel");
  if (!panel) return;
  const present = modules.find((m) => m.address === selectedAddress)?.present;
  panel.classList.toggle("hidden", !present);
}

$("btn-obd-pid-scan").addEventListener("click", async () => {
  if (selectedAddress == null) { log("Select a control unit first."); return; }
  if (!connected) { log("Connect first."); return; }
  showObdPidPanel();
  const body = $("obd-pid-body");
  body.innerHTML = `<span class="muted">Scanning OBD-II PIDs on 0x${selectedAddress.toString(16).toUpperCase().padStart(2, "0")}…</span>`;
  try {
    const pids = await invoke("list_supported_pids", { address: selectedAddress });
    if (!pids || pids.length === 0) {
      body.innerHTML = `<span class="muted">No OBD-II PIDs responded. The ECU may not implement mode 01 (BMW-specific DME modules often don't), or the adapter is not in OBD-II mode.</span>`;
      return;
    }
    const cells = pids
      .map((p) => `<span class="obd-pid-cell" title="PID 0x${p.toString(16).toUpperCase().padStart(2, "0")}">0x${p.toString(16).toUpperCase().padStart(2, "0")}</span>`)
      .join("");
    body.innerHTML = `<span>${pids.length} PID${pids.length === 1 ? "" : "s"} responded:</span><div class="obd-pid-grid">${cells}</div>`;
    log(`OBD-II scan complete: ${pids.length} PID(s) supported on 0x${selectedAddress.toString(16).toUpperCase().padStart(2, "0")}`);
  } catch (e) {
    body.innerHTML = `<span class="muted">Scan failed: ${escapeHtml(String(e))}</span>`;
    log("OBD-II scan failed: " + e);
  }
});

$("btn-clear-faults").addEventListener("click", async () => {
  if (selectedAddress == null) return;
  if (sessionReplay) { log("Cannot clear faults in session replay."); return; }
  const m = modules.find((x) => x.address === selectedAddress);
  if (!await window.beeemuuDialog.ask(`Clear the fault memory of ${m.name}? Stored freeze-frame data will be lost.`)) return;
  try {
    await invoke("clear_faults", { address: selectedAddress });
    log(`${m.name}: fault memory cleared`);
    m.fault_count = 0;
    renderTree();
    await readFaults();
  } catch (e) {
    log("Clear failed: " + e);
  }
});

$("btn-export-faults").addEventListener("click", async () => {
  if (selectedAddress == null || !lastDtcs.length) { log("No faults to export."); return; }
  const m = modules.find((x) => x.address === selectedAddress);
  let csv = "Code,Description,Status,StatusHex\n";
  for (const d of lastDtcs) {
    csv += `${d.code},"${d.text}","${d.status_text}",0x${d.status.toString(16).toUpperCase().padStart(2, "0")}\n`;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  try {
    const path = await invoke("export_text", { filename: `beeemuu-dtcs-${m.name}-${stamp}.csv`, content: csv });
    log("Saved: " + path);
  } catch (e) {
    log("Export failed: " + e);
  }
});

/* ---------------- community oracle ---------------- */
async function loadOracle(address) {
  const panel = $("oracle-panel");
  const body = $("oracle-body");
  const m = modules.find((x) => x.address === address);
  if (!m || !(m.fault_count > 0)) {
    panel.classList.add("hidden");
    return;
  }
  panel.classList.remove("hidden");
  body.innerHTML = "<span class='muted'>Querying community knowledge base…</span>";
  try {
    const result = await invoke("query_oracle", { address });
    renderOracle(result);
  } catch (e) {
    body.innerHTML = `<span class='muted'>Oracle offline: ${escapeHtml(String(e))}</span>`;
  }
}

function renderOracle(result) {
  const body = $("oracle-body");
  if (result.match_count === 0) {
    body.innerHTML = `<span class='muted'>No community patterns yet for this DTC set. If you fix it, contribute your outcome!</span>`;
    return;
  }
  let html = `<div class="oracle-stats">${result.match_count} similar case${result.match_count !== 1 ? 's' : ''}`;
  if (result.exact_matches > 0) {
    html += ` · ${result.exact_matches} exact match${result.exact_matches !== 1 ? 'es' : ''}`;
  }
  html += '</div>';
  html += '<div class="oracle-outcomes">';
  for (const o of result.outcomes) {
    const cost = o.cost_estimate_usd ? ` · ~$${escapeHtml(String(o.cost_estimate_usd))}` : '';
    const parts = o.part_numbers && o.part_numbers.length ? `<div class="fix-parts">Parts: ${o.part_numbers.map((p) => escapeHtml(String(p))).join(', ')}</div>` : '';
    html += `<div class="oracle-fix">
      <div class="fix-cat">${escapeHtml(o.fix_category)}</div>
      <div class="fix-meta">Confidence: ${escapeHtml(String(o.confidence))}%${cost}</div>
      ${parts}
      <div class="fix-note">${escapeHtml(o.note)}</div>
    </div>`;
  }
  html += '</div>';
  if (result.forum_threads && result.forum_threads.length) {
    html += '<div class="oracle-forums"><strong>Sources:</strong> ';
    html += result.forum_threads.map(f => `<a class="oracle-forum-link" href="${escapeHtml(f.url)}" target="_blank">${escapeHtml(f.title)}</a>`).join(' · ');
    html += '</div>';
  }
  body.innerHTML = html;
}

/* ---------------- live data ---------------- */
function ensureGauge(v) {
  if (gauges.has(v.id)) return gauges.get(v.id);
  const cell = document.createElement("div");
  cell.className = "gauge-cell";
  cell.dataset.pidId = v.id;
  const canvas = document.createElement("canvas");
  const label = document.createElement("div");
  label.className = "gauge-label";
  label.textContent = v.label;
  // v0.14.2 slice 2 — range bar + peak label under the gauge label.
  // The fill width is set in pollOnce() from (value-min)/(max-min)
  // so the user can read "88 °C on a 90 °C hot scale" at a glance.
  const range = document.createElement("div");
  range.className = "gauge-range";
  const rangeFill = document.createElement("div");
  rangeFill.className = "gauge-range-fill";
  range.appendChild(rangeFill);
  const peak = document.createElement("div");
  peak.className = "gauge-peak";
  peak.dataset.peak = v.id;
  peak.textContent = "peak: —";
  // Update 2 slice 2 — freshness line. Empty while the channel is live;
  // says stale / waiting / polling stopped otherwise, mirroring the DID-
  // backed Live Gauges panel (docs/connection-recovery.md).
  const fresh = document.createElement("div");
  fresh.className = "gauge-fresh";
  fresh.dataset.fresh = v.id;
  cell.appendChild(canvas);
  cell.appendChild(label);
  cell.appendChild(range);
  cell.appendChild(peak);
  cell.appendChild(fresh);
  $("gauge-grid").appendChild(cell);
  // Per-profile [profile.theme] colour scheme (stashed by loadProfiles);
  // undefined => the Gauge renders its built-in cockpit palette.
  const g = new Gauge(canvas, { ...v, colors: profileThemes[$("live-profile").value] });
  gauges.set(v.id, g);
  // v0.5.0 PR #3 — set the initial severity class on the gauge
  // cell based on the current v.text. The Gauge's draw() method
  // will keep this in sync as the text changes (see gauges.js).
  const sev = window.LiveFormat.severityClass(v.text);
  if (sev) {
    cell.classList.add(sev);
    label.classList.add(sev);
  }
  return g;
}

/* Map a profile's `[profile.theme]` TOML map (snake_case keys, as TOML
 * authors write them) onto the Gauge's camelCase colour keys. Unknown
 * TOML keys drop here; colour-string validation happens in the Gauge
 * itself (resolveThemeColors). Returns undefined when nothing usable. */
function mapProfileTheme(t) {
  if (!t || typeof t !== "object") return undefined;
  const KEYS = {
    dial: "dial", dial_edge: "dialEdge", track: "track", arc: "arc",
    arc_hot: "arcHot", tick: "tick", needle: "needle",
    readout: "readout", unit: "unit",
  };
  const out = {};
  for (const [tomlKey, jsKey] of Object.entries(KEYS)) {
    if (typeof t[tomlKey] === "string") out[jsKey] = t[tomlKey];
  }
  return Object.keys(out).length ? out : undefined;
}

async function loadProfiles() {
  const profiles = await invoke("list_profiles");
  const sel = $("live-profile");
  sel.innerHTML = "";
  for (const p of profiles) {
    const theme = mapProfileTheme(p.theme);
    if (theme) profileThemes[p.id] = theme; else delete profileThemes[p.id];
    const o = document.createElement("option");
    o.value = p.id;
    o.textContent = p.label;
    sel.appendChild(o);
  }
}

$("live-profile").addEventListener("change", () => {
  liveReadEpoch++;
  kdcanDataSource?.reset();
  liveFreshness?.reset();
  lastLiveValues = [];
  window.beeemuuLiveGauges?.controller?.resetPeaks();
  // different profile = different parameter set: rebuild gauges
  gauges.clear();
  $("gauge-grid").innerHTML = "";
  // v0.14.2 slice 2 — peak state is per-profile. A new profile may
  // have a different parameter set, so a stale peak for an id the
  // new profile doesn't have would never be cleared by pollOnce
  // (no sweep). Reset the peak state here.
  livePeakState = {};
  renderPeakTable();
  updateSnapshotButton();
  saveSettings();
});

// v0.14.2 slice 2 — the polling rate is read from the live-poll-rate
// <select> via beeemuuLiveDataPanel.resolvePollRateMs, which falls back
// to 250 ms for any unknown / out-of-range value. Read once on each
// startPolling so changing the dropdown restarts the interval.
function currentPollRateMs() {
  const sel = $("live-poll-rate");
  return window.beeemuuLiveDataPanel.resolvePollRateMs(sel ? sel.value : 250);
}

// Render the per-gauge range bar fill from the gauge's stored
// (min, max) and the current numeric value. Skipped for enum /
// text-mode gauges — they have no numeric range to draw against.
function updateRangeBar(cell, g, v) {
  const fill = cell.querySelector(".gauge-range-fill");
  if (!fill) return;
  if (v.text !== undefined && v.text !== null) {
    fill.style.width = "0%";
    return;
  }
  const n = Number(v.value);
  const span = g.max - g.min;
  if (!Number.isFinite(n) || !Number.isFinite(span) || span <= 0) {
    fill.style.width = "0%";
    return;
  }
  const frac = Math.max(0, Math.min(1, (n - g.min) / span));
  fill.style.width = (frac * 100).toFixed(1) + "%";
}

// Render the per-session peak table under the gauge grid. Reads from
// livePeakState and the gauges Map for label + unit. Hidden when no
// peaks have been recorded yet.
function renderPeakTable() {
  const body = $("live-peaks-body");
  const wrap = $("live-peaks");
  if (!body || !wrap) return;
  const ids = Object.keys(livePeakState).sort();
  if (ids.length === 0) {
    wrap.hidden = true;
    body.innerHTML = "";
    return;
  }
  wrap.hidden = false;
  body.innerHTML = ids
    .map((id) => {
      const g = gauges.get(id);
      const label = g ? g.label : id;
      const unit = g ? g.unit || "" : "";
      const text = window.beeemuuLiveDataPanel.formatPeakForLabel(
        livePeakState[id],
        unit
      );
      return (
        "<tr><td>" + label + "</td>" +
        "<td>" + text + (unit ? " " + unit : "") + "</td></tr>"
      );
    })
    .join("");
}

// Update 2 slice 2 — push the freshness tracker's decision into each gauge
// cell: the .stale class greys the dial, and the freshness line says why.
// Called once per sweep from pollOnce and once from stopPolling; between
// sweeps nothing moves, which is exactly when the line matters most.
// textContent only — the tracker's label text never touches innerHTML.
function refreshFreshnessCells() {
  if (!liveFreshness) return;
  for (const id of gauges.keys()) {
    const cell = document.querySelector(
      '.gauge-cell[data-pid-id="' + id + '"]'
    );
    if (!cell) continue;
    const { status, text } = liveFreshness.label(id);
    cell.classList.toggle("stale", status !== "live");
    const el = cell.querySelector("[data-fresh]");
    if (el) el.textContent = text;
  }
}

// Enable / disable the snapshot button based on whether the live panel
// has any data to save. The button is disabled until at least one
// successful poll has populated a gauge.
function updateSnapshotButton() {
  const btn = $("btn-live-snapshot");
  if (!btn) return;
  btn.disabled = gauges.size === 0;
}

/* v3 Cold Start Auto-Logger — feed one live-data sweep to the armed monitor.
 *
 * The monitor is deliberately fed here rather than from a timer of its own: it
 * needs to see the same coolant and engine state the rest of the app sees, and
 * a second sampling loop would be a second thing that can disagree with the
 * first. No-op when the panel has not been mounted or the user has not armed
 * it, which is the overwhelmingly common case. */
function feedColdStartMonitor(values) {
  const panel = window.beeemuuV3ColdPanel;
  if (!panel || typeof panel.observe !== "function") return;
  if (!panel.monitor || !panel.monitor()) return;

  let coolant = null;
  let rpm = null;
  for (const v of values || []) {
    if (!v) continue;
    if (v.id === "coolant" && Number.isFinite(v.value)) coolant = v.value;
    else if (v.id === "rpm" && Number.isFinite(v.value)) rpm = v.value;
  }
  // Engine state is inferred from RPM: the sweep only runs while a session is
  // live, and a cranking or idling engine has a non-zero speed. No RPM and no
  // coolant means we cannot tell whether the engine is even turning, and the
  // monitor declines to act on a missing timestamp anyway.
  panel.observe({
    t: Date.now(),
    running: rpm != null && rpm > 0,
    coolant,
  });
}

async function pollOnce() {
  if (liveReadBusy || !connected) return;
  const epoch = liveReadEpoch;
  liveReadBusy = true;
  let result = { values: [], errors: [] };
  try {
    // v0.14.3 slice 3b — `read_live_data` now returns
    // `LiveSweepResult { values, errors }` (PR #187). `values` carries
    // the successfully-read PIDs; `errors` carries one entry per PID
    // the protocol layer rejected (structured `sid`/`nrc` from
    // `protocol::nrc_from_error`, plus the verbatim error string).
    // Per-PID UI (dim + remove-from-profile) lives in the loop below.
    result = connected
      ? await invoke("read_live_data", { profile: $("live-profile").value })
      : result;
    if (epoch !== liveReadEpoch || !connected) return;
    // v0.15.0 slice 2c — feed the same sweep into the K+DCAN
    // bridge so the Live Gauges panel can render real values
    // (RPM, coolant, oil temp, etc.) from the K+DCAN cable.
    // No-op when `kdcanDataSource` is null (init not run yet) or
    // when the panel hasn't been started (applySweepFromTauri
    // guards on `running`).
    if (kdcanDataSource) {
      kdcanDataSource.applySweep(result.values || [], result.errors || []);
    }
    // v3 Cold Start Auto-Logger: feed each sweep to the monitor if the user
    // armed it. The monitor needs coolant and engine-running state, both of
    // which the sweep already carries, so this costs nothing extra.
    feedColdStartMonitor(result.values || []);
  } catch (e) {
    if (epoch !== liveReadEpoch) return;
    lastLiveValues = [];
    kdcanDataSource?.markStale?.();
    // Systemic failure (no transport, unknown profile, poisoned state
    // lock) — `read_live_data` returns `Err(_)` for these. Same
    // v0.14.2 slice 2 surface: parse the error string, log the
    // canonical "unsupported" case, otherwise log raw.
    const nrc = window.beeemuuLiveDataPanel.parseNrcError(String(e));
    if (nrc && window.beeemuuLiveDataPanel.isUnsupportedNrc(nrc)) {
      log("Live data: unsupported PID — NRC 0x" + nrc.nrc.toString(16).toUpperCase() + " (sid 0x" + (nrc.sid !== null ? nrc.sid.toString(16).toUpperCase() : "??") + ").");
    } else {
      log("Live data: " + e);
    }
    stopPolling();
    setStatus("Live data stopped. Check the cable and ignition; disconnect and reconnect if needed.");
    pollConnectionState();
    return;
  } finally {
    liveReadBusy = false;
  }
  for (const v of result.values) {
    // Enum params (gear, engine state, etc.) have v.text set and
    // v.value = 0.0; numeric params have v.text undefined. The
    // Gauge renders text when given a label override.
    const g = ensureGauge(v);
    g.set(v.value, v.text);
    liveFreshness?.noteValue(v.id);
    // Peak tracking — applyValuesToPeaks is a pure reducer over the
    // values array; it skips enum / non-finite values internally.
    livePeakState = window.beeemuuLiveDataPanel.applyValuesToPeaks(
      livePeakState,
      result.values
    );
    const cell = document.querySelector(
      '.gauge-cell[data-pid-id="' + v.id + '"]'
    );
    if (cell) {
      updateRangeBar(cell, g, v);
      const peakEl = cell.querySelector("[data-peak]");
      if (peakEl) {
        const peak = livePeakState[v.id];
        peakEl.textContent =
          "peak: " +
          window.beeemuuLiveDataPanel.formatPeakForLabel(peak, g.unit);
      }
      // v0.14.3 slice 3b — successful read clears any prior dim state
      // (the PID may have been unsupported in a previous sweep and
      // is now answering — e.g. after a re-key cycle).
      cell.classList.remove("dimmed");
      const btn = cell.querySelector("[data-pid-remove]");
      if (btn) btn.remove();
    }
  }
  // v0.14.3 slice 3b — per-PID NRC surface. For each per-PID error
  // returned by `read_live_data`:
  //   - log the canonical "unsupported" case via the structured
  //     sid/nrc fast path;
  //   - find the corresponding gauge cell, dim it, and append a
  //     one-click "remove from profile" button that calls the async
  //     `remove_profile_pid` Tauri command (PR #187).
  // Transient / unknown buckets are logged but get no UI affordance —
  // the next sweep will retry.
  let unsupportedCount = 0;
  for (const err of result.errors) {
    // Update 2 slice 2 — an explicit per-PID error marks the channel stale
    // immediately (same semantics as the DID-backed Live Gauges source).
    liveFreshness?.noteError(err.id);
    const cls = window.beeemuuLiveDataPanel.classifyNrc(err);
    if (cls === "unsupported") {
      unsupportedCount++;
      log(
        "Live data: " + err.label + " (id=" + err.id + ") — unsupported on this ECU " +
        "(NRC 0x" + String(err.nrc).toUpperCase() + ", sid 0x" +
        String(err.sid).toUpperCase() + ")."
      );
    } else if (cls === "transient") {
      log(
        "Live data: " + err.label + " (id=" + err.id + ") — transient error " +
        "(NRC 0x" + String(err.nrc).toUpperCase() + "). Will retry."
      );
      continue;
    } else {
      log("Live data: " + err.label + " (id=" + err.id + ") — " + err.error);
      continue;
    }
    const cell = document.querySelector(
      '.gauge-cell[data-pid-id="' + err.id + '"]'
    );
    if (!cell) continue;
    cell.classList.add("dimmed");
    // Avoid stacking buttons on repeated sweeps — idempotent render.
    if (!cell.querySelector("[data-pid-remove]")) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-tiny pid-remove";
      btn.dataset.pidRemove = err.id;
      btn.textContent = "Remove from profile";
      btn.title = "Removes this PID from the active profile TOML so it no longer appears in the sweep.";
      btn.addEventListener("click", () => removePidFromProfile(err.id, err.label));
      cell.appendChild(btn);
    }
  }
  lastLiveValues = (result.values || []).map(value => ({ ...value }));
  // v0.14.3 slice 3b — update the panel-head count badge. Hidden
  // when zero so it doesn't take up layout space on a clean sweep.
  const badge = $("live-unsupported-count");
  if (badge) {
    if (unsupportedCount > 0) {
      badge.textContent = unsupportedCount + " unsupported on this ECU";
      badge.hidden = false;
    } else {
      badge.textContent = "";
      badge.hidden = true;
    }
  }
  renderPeakTable();
  updateSnapshotButton();
  refreshFreshnessCells();
}

// v0.14.3 slice 3b — one-click remove-from-profile handler. Gated
// behind the same `tauri-plugin-dialog` confirmation the v0.14.1
// fix-issue-#161 work uses (dialog.js). On success, removes the
// gauge cell from the DOM (the PID is gone from the in-memory
// profile + the on-disk TOML, so the next sweep won't return it).
async function removePidFromProfile(pidId, pidLabel) {
  const profileId = $("live-profile").value;
  if (!await window.beeemuuDialog.ask(
    `Remove "${pidLabel}" (id=${pidId}) from profile "${profileId}"? ` +
    `The next sweep won't request it. (You'll need to edit the TOML by hand to undo.)`
  )) return;
  try {
    const path = await invoke("remove_profile_pid", { profileId, paramId: pidId });
    log(`Removed ${pidLabel} (id=${pidId}) from profile ${profileId} (wrote ${path}).`);
    const cell = document.querySelector(
      '.gauge-cell[data-pid-id="' + pidId + '"]'
    );
    if (cell) cell.remove();
  } catch (e) {
    log("Failed to remove " + pidLabel + ": " + e);
  }
}

function startPolling() {
  if (pollTimer) return;
  const ms = currentPollRateMs();
  pollTimer = setInterval(pollOnce, ms);
  pollOnce();
}
function stopPolling() {
  liveReadEpoch++;
  clearInterval(pollTimer);
  pollTimer = null;
  $("live-poll").checked = false;
  // Update 2 slice 2 — the numbers on screen are history now, not live
  // data. Mark every gauge stopped so nothing reads as current.
  liveFreshness?.stop();
  refreshFreshnessCells();
}

$("live-poll").addEventListener("change", (e) => {
  if (e.target.checked) {
    if (!connected) { log("Connect first."); stopPolling(); return; }
    startPolling();
  } else {
    stopPolling();
  }
});

// v0.14.2 slice 2 — changing the polling rate restarts the interval so the
// new rate takes effect immediately. startPolling is idempotent (it
// no-ops when pollTimer is already set), so we always stopPolling()
// first when the user changes rate mid-session.
$("live-poll-rate").addEventListener("change", () => {
  if (pollTimer) {
    stopPolling();
    startPolling();
  }
  saveSettings();
});

// v0.14.2 slice 2 — Save snapshot. Builds a one-row CSV via
// beeemuuLiveDataPanel.buildSnapshotCsv (matching the v0.11.0
// log-export header shape) and writes it via the same export_text
// Tauri command the DTC + log exporters use. The filename pattern
// (beeemuu-live-snapshot-<iso>.csv) matches the v0.11.0 naming
// convention so a user can see "live snapshot" files alongside
// their log exports in <HOME>/beeemuu/.
$("btn-live-snapshot").addEventListener("click", async () => {
  if (gauges.size === 0) { log("Live data: nothing to snapshot yet."); return; }
  const values = [];
  for (const [id, g] of gauges) {
    const text = g.textOverride;
    values.push({
      id,
      label: g.label,
      unit: g.unit || "",
      value: g.value,
      text: text === null || text === undefined ? null : text,
    });
  }
  const profile = $("live-profile");
  const profileLabel = profile ? profile.options[profile.selectedIndex]?.text || profile.value : "";
  const csv = window.beeemuuLiveDataPanel.buildSnapshotCsv(values, profileLabel);
  const filename = window.beeemuuLiveDataPanel.snapshotCsvFilename();
  try {
    const path = await invoke("export_text", { filename, content: csv });
    log("Live snapshot saved: " + path);
  } catch (e) {
    log("Live snapshot failed: " + e);
  }
});

// v0.14.2 slice 2 — Reset peaks. Clears the per-session peak state
// and refreshes the table. The peak labels on each gauge cell are
// updated on the next pollOnce() (the next sweep sets them from the
// new state).
$("btn-live-peaks-reset").addEventListener("click", () => {
  livePeakState = {};
  for (const cell of document.querySelectorAll("[data-peak]")) {
    cell.textContent = "peak: —";
  }
  renderPeakTable();
});

/* needle easing loop */
(function animate() {
  for (const g of gauges.values()) g.tick();
  requestAnimationFrame(animate);
})();

/* ---------------- FRM coding dump (read-only) ---------------- */
// Fallback copy of frm_coding_dump.js. Classic <script> tags share one
// `const` scope; an earlier `const api` used to abort that file on load.
function createFrmCodingDumpFallback() {
  const FRM_ADDRESS = 0x72;
  const FRM_NAME = "FRM";
  const MIRROR_FOLD_STATE = "Unknown";
  const LOCAL_PROBE = { mode: "local", start: 0, end: 0xff };
  const DID_PROBE = { mode: "did", start: 0, end: 0xff };
  const hexId = (mode, id) =>
    "0x" + Number(id).toString(16).toUpperCase().padStart(mode === "did" ? 4 : 2, "0");
  const sanitizeVin = (vin) => {
    if (typeof vin !== "string") return "unknown";
    const cleaned = vin.trim().replace(/[^A-Za-z0-9]/g, "");
    return cleaned.length ? cleaned : "unknown";
  };
  const exportStamp = (now) => {
    const d = now instanceof Date ? now : new Date();
    return d.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  };
  const formatProbeSection = (mode, results) => {
    const rows = Array.isArray(results) ? results : [];
    const label = mode === "did" ? "did (UDS 22)" : "local (KWP 21)";
    const lines = [`# ${label} — ${rows.length} answered`];
    for (const r of rows) {
      const hex = r && r.hex != null ? String(r.hex) : "";
      lines.push(`${hexId(mode, r.id)}  ${hex}`.trimEnd());
    }
    return lines.join("\n");
  };
  return {
    FRM_ADDRESS,
    FRM_NAME,
    MIRROR_FOLD_STATE,
    LOCAL_PROBE,
    DID_PROBE,
    findFrm: (list) =>
      Array.isArray(list) ? list.find((m) => m && m.address === FRM_ADDRESS) || null : null,
    identLabel: (frm, opts) => {
      if (!(opts && opts.connected)) return "Not connected";
      if (frm && frm.present && frm.ident) return String(frm.ident);
      if (frm && frm.present) return "FRM present (no ident string)";
      return "FRM not scanned — Export will identify 0x72";
    },
    sanitizeVin,
    exportStamp,
    dumpFilename: (opts) =>
      `beeemuu-frm-coding-${sanitizeVin(opts && opts.vin)}-${exportStamp(opts && opts.now)}.txt`,
    formatIdentId: hexId,
    formatProbeSection,
    buildDumpText: (opts) => {
      const o = opts || {};
      return [
        [
          "# BeeEmUu FRM coding dump (read-only)",
          "# Research capture only. Does not decode Spiegel_Komfort_einklapp.",
          `# Mirror-fold state: ${MIRROR_FOLD_STATE}`,
          "# See docs/validation/coding-mirror-fold.md",
          "#",
          `# exported_at: ${o.exportedAt || ""}`,
          `# vin: ${o.vin || "unavailable"}`,
          `# target: 0x${FRM_ADDRESS.toString(16).toUpperCase()} ${FRM_NAME}`,
          `# ident: ${o.ident || "(none)"}`,
          "#",
        ].join("\n"),
        formatProbeSection("local", o.localResults),
        "#",
        formatProbeSection("did", o.didResults),
        "",
      ].join("\n");
    },
  };
}

function frmCodingApi() {
  if (window.beeemuuFrmCodingDump) return window.beeemuuFrmCodingDump;
  window.beeemuuFrmCodingDump = createFrmCodingDumpFallback();
  return window.beeemuuFrmCodingDump;
}

async function refreshFrmCodingCard() {
  const api = frmCodingApi();
  const identEl = $("frm-coding-ident");
  const stateEl = $("frm-coding-state");
  if (!identEl || !api) return;
  if (stateEl) stateEl.textContent = api.MIRROR_FOLD_STATE;
  identEl.textContent = api.identLabel(api.findFrm(modules), { connected });
}

async function exportFrmCodingDump() {
  const api = frmCodingApi();
  if (!api) { log("FRM dump helper not loaded."); return; }
  if (!connected) { log("Connect first."); return; }
  const btn = $("btn-frm-coding-export");
  if (btn) btn.disabled = true;
  try {
    let frm = api.findFrm(modules);
    if (!frm || !frm.present || !frm.ident) {
      log("Identifying FRM (0x72) via vehicle test…");
      setStatus("FRM identify…");
      modules = await invoke("scan_modules");
      fillExplorerEcus();
      fillSecurityEcus();
      renderTree();
      refreshFrmCodingCard();
      frm = api.findFrm(modules);
    }
    if (!frm || !frm.present) {
      log("FRM (0x72) did not answer identify (1A 80).");
      setStatus("Connected");
      return;
    }
    log("Probing FRM local IDs (0x00–0xFF)…");
    setStatus("FRM local-ID probe…");
    const localResults = await invoke("probe_range", {
      address: api.FRM_ADDRESS,
      mode: api.LOCAL_PROBE.mode,
      start: api.LOCAL_PROBE.start,
      end: api.LOCAL_PROBE.end,
    });
    log("Probing FRM DIDs (0x0000–0x00FF)…");
    setStatus("FRM DID probe…");
    const didResults = await invoke("probe_range", {
      address: api.FRM_ADDRESS,
      mode: api.DID_PROBE.mode,
      start: api.DID_PROBE.start,
      end: api.DID_PROBE.end,
    });
    let vin = lastVehicleInfo && lastVehicleInfo.vin;
    if (!vin) {
      try {
        const info = await invoke("read_vehicle_info");
        lastVehicleInfo = info;
        vin = info.vin;
      } catch (_) { /* filename falls back to unknown */ }
    }
    const now = new Date();
    const content = api.buildDumpText({
      ident: frm.ident,
      vin: vin || null,
      localResults,
      didResults,
      exportedAt: now.toISOString(),
    });
    const filename = api.dumpFilename({ vin, now });
    const path = await invoke("export_text", { filename, content });
    log("FRM coding dump saved: " + path);
    setStatus("Connected");
    refreshFrmCodingCard();
  } catch (e) {
    log("FRM coding dump failed: " + e);
    setStatus("Connected");
  } finally {
    if (btn) btn.disabled = false;
  }
}

const frmExportBtn = $("btn-frm-coding-export");
if (frmExportBtn) {
  frmExportBtn.addEventListener("click", exportFrmCodingDump);
}

/* ---------------- service functions ---------------- */
async function loadServiceFunctions() {
  const list = await invoke("list_service_functions");
  const el = $("service-list");
  el.innerHTML = "";
  // v0.4.0: each ServiceFunction carries a list of routines
  // (one per module address). Render one row per (service,
  // routine) pair so a single service that exists on multiple
  // modules shows one button per module. moduleIndex goes to
  // the backend so it can pick the right target + routine.
  for (const sf of list) {
    for (let i = 0; i < sf.routines.length; i++) {
      const r = sf.routines[i];
      const item = document.createElement("div");
      item.className = "service-item";
      const labelWithModule = sf.routines.length > 1
        ? `${sf.label} (${r.moduleLabel})`
        : sf.label;
      // v0.8.0: `verified === false` means the routine ID has never been
      // validated on a real chassis (simulator-grade). Render the
      // [UNVERIFIED] marker; the confirmation below gains a second line.
      const unverified = sf.verified === false;
      item.innerHTML =
        `<div class="service-info">` +
        `<div class="service-label">${labelWithModule}</div>` +
        `<div class="service-desc">${sf.description}</div>` +
        `</div>` +
        (unverified ? `<span class="unverified-tag" title="Routine ID not chassis-validated — see docs/validation/service-functions.md">UNVERIFIED</span>` : ``) +
        `<span class="risk-tag risk-${sf.risk}">${sf.risk === "high" ? "ACTUATES HARDWARE" : "RESET"}</span>`;
      const btn = document.createElement("button");
      btn.className = "btn";
      btn.textContent = "Run";
      btn.addEventListener("click", async () => {
        if (!connected) { log("Connect first."); return; }
        const warning = sf.risk === "high"
          ? `"${labelWithModule}" actuates vehicle hardware.\n\n${sf.description}\n\nProceed?`
          : `Run "${labelWithModule}"?`;
        // Write-path discipline (CONTRIBUTING.md): an unverified write
        // can change ECU state, so the existing risk confirmation gains
        // a "routine ID not chassis-validated" preamble.
        const gating = unverified
          ? `UNVERIFIED routine: the routine ID behind "${labelWithModule}" has NOT been validated on a real chassis — it is a simulator placeholder. On a real car it may invoke a different function, or none.\n\nValidation harness: docs/validation/service-functions.md\n\n`
          : ``;
        if (!await window.beeemuuDialog.ask(gating + warning)) return;
        btn.disabled = true;
        try {
          const msg = await invoke("run_service_function", {
            id: sf.id,
            moduleIndex: i,
          });
          log(msg);
        } catch (e) {
          log("Service function failed: " + e);
        } finally {
          btn.disabled = false;
        }
      });
      item.appendChild(btn);
      el.appendChild(item);
    }
  }
}

/* ---------------- parameter explorer ---------------- */
let watchTimer = null;
let watchTarget = null; // { address, mode, id }

function fillExplorerEcus() {
  const sel = $("exp-address");
  sel.innerHTML = "";
  const list = modules.filter((m) => m.present);
  const src = list.length
    ? list
    : [{ address: 0x12, name: "DME", description: "Engine control" }];
  for (const m of src) {
    const o = document.createElement("option");
    o.value = m.address;
    o.textContent = `${m.name} (0x${m.address.toString(16).toUpperCase().padStart(2, "0")})`;
    sel.appendChild(o);
  }
}

$("btn-probe").addEventListener("click", async () => {
  if (!connected) { log("Connect first."); return; }
  const start = parseInt($("exp-start").value, 16);
  const end = parseInt($("exp-end").value, 16);
  if (isNaN(start) || isNaN(end)) { log("Enter a hex range, e.g. 00 to FF."); return; }
  const mode = $("exp-mode").value;
  const address = parseInt($("exp-address").value, 10);
  const ul = $("exp-results");
  ul.innerHTML = "<li class='tree-empty'>Scanning… (each dead ident waits for a timeout, be patient)</li>";
  setStatus("Probing identifiers…");
  try {
    const results = await invoke("probe_range", { address, mode, start, end });
    ul.innerHTML = results.length ? "" : "<li class='tree-empty'>Nothing answered in this range.</li>";
    for (const r of results) {
      const li = document.createElement("li");
      const div = document.createElement("div");
      div.className = "exp-result-item";
      const idHex = r.id.toString(16).toUpperCase().padStart(mode === "did" ? 4 : 2, "0");
      div.innerHTML =
        `<span class="exp-result-id">${idHex}</span>` +
        `<span class="exp-result-hex">${r.hex}</span>`;
      div.addEventListener("click", () => startWatch(address, mode, r.id, div));
      li.appendChild(div);
      ul.appendChild(li);
    }
    setStatus(`Probe complete — ${results.length} identifiers answered`);
  } catch (e) {
    ul.innerHTML = `<li class='tree-empty'>Probe failed: ${escapeHtml(String(e))}</li>`;
    setStatus("Connected");
  }
});

async function startWatch(address, mode, id, itemEl) {
  document.querySelectorAll(".exp-result-item").forEach((el) => el.classList.remove("selected"));
  itemEl.classList.add("selected");
  watchTarget = { address, mode, id };
  const idHex = id.toString(16).toUpperCase().padStart(mode === "did" ? 4 : 2, "0");
  $("exp-watch-title").textContent = `Watch — ${mode} ${idHex}`;
  $("exp-watch-poll").checked = true;
  $("exp-add-panel").classList.remove("hidden");
  $("exp-add-status").textContent = "";
  await fillAddProfileDropdown();
  $("exp-add-label").value = "";
  $("exp-add-unit").value = "";
  $("exp-add-min").value = 0;
  $("exp-add-max").value = 255;
  try {
    await invoke("watch_start", { address, mode, id });
  } catch (e) {
    log("Watch start: " + e);
    $("exp-add-panel").classList.add("hidden");
    return;
  }
  if (!watchTimer) watchTimer = setInterval(watchOnce, 300);
  watchOnce();
}

async function fillAddProfileDropdown() {
  const profiles = await invoke("list_profiles");
  const sel = $("exp-add-profile");
  sel.innerHTML = "";
  for (const p of profiles) {
    const o = document.createElement("option");
    o.value = p.id;
    o.textContent = p.label;
    sel.appendChild(o);
  }
}

$("btn-add-to-profile").addEventListener("click", async () => {
  if (!watchTarget) return;
  const spec = {
    label: $("exp-add-label").value.trim(),
    unit: $("exp-add-unit").value.trim(),
    address: watchTarget.address,
    mode: watchTarget.mode,
    id: watchTarget.id,
    decode: $("exp-add-decode").value,
    min: parseFloat($("exp-add-min").value) || 0,
    max: parseFloat($("exp-add-max").value) || 255,
  };
  if (!spec.label) { $("exp-add-status").textContent = "Enter a label."; return; }
  try {
    await invoke("add_to_profile", { profileId: $("exp-add-profile").value, spec });
    $("exp-add-status").textContent = "Added.";
    // Refresh profile selectors so the new param is available.
    await Promise.all([loadProfiles(), loadLogProfiles(), fillShareProfiles()]);
  } catch (e) {
    $("exp-add-status").textContent = "Error: " + e;
  }
});

async function watchOnce() {
  if (!watchTarget) return;
  try {
    const snap = await invoke("watch_tick");
    renderWatch(snap);
  } catch (e) {
    log("Watch: " + e);
    stopWatch();
  }
}

// Render the byte-diff heatmap. Volatility drives the accent bar + color:
// bytes that change often (live signals) glow; static bytes stay grey.
function renderWatch(snap) {
  const el = $("exp-watch-bytes");
  el.innerHTML = "";
  $("exp-watch-title").dataset.samples = snap.samples;
  const head = document.createElement("div");
  head.className = "watch-summary";
  head.textContent = `${snap.samples} samples · ${snap.bytes.length} bytes · sorted by position`;
  el.appendChild(head);
  const grid = document.createElement("div");
  grid.className = "watch-grid";
  for (const b of snap.bytes) {
    const pct = Math.round(b.volatility * 100);
    const hot = b.volatility > 0.02;
    const cell = document.createElement("div");
    cell.className = "watch-byte" + (hot ? " hot" : "");
    // accent bar height reflects volatility; hue shifts grey→orange
    const barColor = hot ? `hsl(${28 - b.volatility * 10}, 90%, 55%)` : "#c3ccd6";
    cell.innerHTML =
      `<div class="wb-hex">${b.last.toString(16).toUpperCase().padStart(2, "0")}</div>` +
      `<div class="wb-dec">${b.last}</div>` +
      `<div class="wb-bar"><span style="height:${Math.max(3, pct)}%;background:${barColor}"></span></div>` +
      `<div class="wb-meta">${pct}% · Δ${b.mean_delta.toFixed(1)}</div>` +
      `<div class="wb-meta">${b.min}–${b.max}</div>` +
      `<div class="wb-idx">[${b.offset}]</div>`;
    grid.appendChild(cell);
  }
  el.appendChild(grid);
}

function stopWatch() {
  clearInterval(watchTimer);
  watchTimer = null;
  $("exp-watch-poll").checked = false;
  $("exp-add-panel").classList.add("hidden");
  invoke("watch_stop").catch(() => {});
}

$("exp-watch-poll").addEventListener("change", (e) => {
  if (e.target.checked) {
    if (!watchTarget) { e.target.checked = false; return; }
    if (!watchTimer) watchTimer = setInterval(watchOnce, 300);
  } else {
    stopWatch();
  }
});

/* ---------------- freeze-frame schema builder ---------------- */
let schemaFields = [];
let schemaAddress = 0x12;
let lastSchemaHex = null;

function openSchemaBuilder() {
  $("schema-builder").classList.remove("hidden");
  const addr = watchTarget ? watchTarget.address : parseInt($("exp-address").value, 10);
  schemaAddress = addr;
  $("schema-address").value = addr.toString(16).toUpperCase().padStart(2, "0");
  loadSchemaFromBackend();
}

function closeSchemaBuilder() {
  $("schema-builder").classList.add("hidden");
}

async function loadSchemaFromBackend() {
  try {
    const defs = await invoke("get_freeze_schema", { address: schemaAddress });
    if (defs && defs.length) {
      schemaFields = defs;
    } else {
      schemaFields = [];
    }
    renderSchemaFields();
  } catch (e) {
    log("Schema load: " + e);
  }
}

function renderSchemaFields() {
  const container = $("schema-fields");
  container.innerHTML = "";
  for (let i = 0; i < schemaFields.length; i++) {
    const f = schemaFields[i];
    const row = document.createElement("div");
    row.className = "schema-field-row";
    row.innerHTML =
      `<input class="sf-label" type="text" value="${escapeHtml(f.label)}" placeholder="label" />` +
      `<input class="sf-unit" type="text" value="${escapeHtml(f.unit)}" placeholder="unit" />` +
      `<input class="sf-offset" type="number" value="${f.offset}" min="0" placeholder="offset" />` +
      `<select class="sf-width">` +
      `<option value="u8" ${f.width === "u8" ? "selected" : ""}>u8</option>` +
      `<option value="i8" ${f.width === "i8" ? "selected" : ""}>i8</option>` +
      `<option value="u16" ${f.width === "u16" ? "selected" : ""}>u16</option>` +
      `<option value="i16" ${f.width === "i16" ? "selected" : ""}>i16</option>` +
      `<option value="u24" ${f.width === "u24" ? "selected" : ""}>u24</option>` +
      `</select>` +
      `<input type="number" step="any" value="${f.scale}" placeholder="scale" />` +
      `<input type="number" step="any" value="${f.bias}" placeholder="bias" />` +
      `<input class="sf-decimals" type="number" value="${f.decimals}" min="0" max="6" placeholder="dec" />` +
      `<button class="btn btn-small btn-danger" data-idx="${i}">×</button>`;
    row.querySelector("button").addEventListener("click", () => {
      schemaFields.splice(i, 1);
      renderSchemaFields();
    });
    container.appendChild(row);
  }
}

function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function addSchemaField() {
  schemaFields.push({
    label: "New field",
    unit: "",
    offset: 0,
    width: "u8",
    scale: 1.0,
    bias: 0.0,
    decimals: 0,
  });
  renderSchemaFields();
}

function collectSchemaFields() {
  const rows = document.querySelectorAll(".schema-field-row");
  const fields = [];
  for (const row of rows) {
    const inputs = row.querySelectorAll("input, select");
    fields.push({
      label: inputs[0].value,
      unit: inputs[1].value,
      offset: parseInt(inputs[2].value, 10) || 0,
      width: inputs[3].value,
      scale: parseFloat(inputs[4].value) || 0,
      bias: parseFloat(inputs[5].value) || 0,
      decimals: parseInt(inputs[6].value, 10) || 0,
    });
  }
  return fields;
}

async function readSchemaFreeze() {
  if (!connected) { log("Connect first."); return; }
  const addr = parseInt($("schema-address").value, 16);
  const code = $("schema-dtc").value.trim().toUpperCase();
  schemaAddress = addr;
  try {
    const items = await invoke("read_freeze_frame", { address: addr, code });
    const raw = items.find((it) => it.label === "Raw");
    if (raw) {
      $("schema-hex").textContent = raw.value;
      lastSchemaHex = raw.value.split(" ").map((h) => parseInt(h, 16));
    } else {
      $("schema-hex").textContent = "No raw data";
      lastSchemaHex = null;
    }
  } catch (e) {
    $("schema-hex").textContent = "Read failed: " + e;
    lastSchemaHex = null;
  }
}

async function previewSchema() {
  if (!connected) { log("Connect first."); return; }
  const addr = parseInt($("schema-address").value, 16);
  const code = $("schema-dtc").value.trim().toUpperCase();
  const fields = collectSchemaFields();
  try {
    const items = await invoke("preview_freeze_frame", { address: addr, code, fields });
    const container = $("schema-preview");
    container.innerHTML = "";
    for (const it of items) {
      const cell = document.createElement("div");
      cell.className = "freeze-item";
      cell.innerHTML = `<div class="fi-label">${escapeHtml(it.label)}</div><div class="fi-value">${escapeHtml(it.value)}</div>`;
      container.appendChild(cell);
    }
  } catch (e) {
    $("schema-preview").innerHTML = `<span class="muted">Preview failed: ${escapeHtml(String(e))}</span>`;
  }
}

async function saveSchema() {
  const addr = parseInt($("schema-address").value, 16);
  const fields = collectSchemaFields();
  try {
    await invoke("save_freeze_schema", { address: addr, fields });
    log(`Schema saved for 0x${addr.toString(16).toUpperCase().padStart(2, "0")}`);
  } catch (e) {
    log("Save schema failed: " + e);
  }
}

async function reloadSchemas() {
  try {
    const count = await invoke("load_freeze_schemas");
    log(`Reloaded ${count} freeze schema(s)`);
    await loadSchemaFromBackend();
    await previewSchema();
  } catch (e) {
    log("Reload schemas failed: " + e);
  }
}

$("btn-map-freeze").addEventListener("click", openSchemaBuilder);
$("btn-schema-close").addEventListener("click", closeSchemaBuilder);
$("btn-schema-add").addEventListener("click", addSchemaField);
$("btn-schema-read").addEventListener("click", readSchemaFreeze);
$("btn-schema-preview").addEventListener("click", previewSchema);
$("btn-schema-save").addEventListener("click", saveSchema);
$("btn-schema-load").addEventListener("click", reloadSchemas);

/* ---------------- logging + charts ---------------- */
const LOG_COLORS = ["#4da3ff", "#ff7d33", "#3ddc84", "#e05545", "#c084fc",
                    "#f4b400", "#26c6da", "#ec407a", "#9ccc65", "#8d6e63"];
let logChart = null;
let logTimer = null;
let logStart = 0;
const MAX_LOG_POINTS = 10000;

class LogSeries {
  constructor(label, unit, color, enabled = true, maxPoints = MAX_LOG_POINTS) {
    this.label = label;
    this.unit = unit;
    this.color = color;
    this.enabled = enabled;
    this.maxPoints = maxPoints;
    this.data = [];
    this.buffer = [];
  }
  push(point) {
    if (this.data.length >= this.maxPoints) this.data.shift();
    this.data.push(point);
  }
  bufferPush(point) {
    this.buffer.push(point);
  }
  flushBuffer() {
    for (const p of this.buffer) this.push(p);
    this.buffer = [];
  }
  clear() {
    this.data.length = 0;
    this.buffer.length = 0;
  }
  getData(upToTime = null) {
    if (upToTime === null || this.data.length === 0) return this.data;
    let lo = 0, hi = this.data.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.data[mid].x <= upToTime) lo = mid + 1;
      else hi = mid;
    }
    return this.data.slice(0, lo);
  }
  getAllData() {
    return [...this.data, ...this.buffer];
  }
}

class LogSession extends Map {
  constructor() {
    super();
    this.markers = [];
    this.startTime = 0;
    this.paused = false;
    this.scrubTime = 0;
    this.wasPlaying = false;
  }
  get totalDuration() {
    let maxT = 0;
    for (const s of this.values()) {
      const all = s.getAllData();
      if (all.length) maxT = Math.max(maxT, all[all.length - 1].x);
    }
    return maxT;
  }
  clear() {
    super.clear();
    this.markers = [];
    this.startTime = 0;
    this.paused = false;
    this.scrubTime = 0;
    this.wasPlaying = false;
  }
}

const logSeries = new LogSession();

const markerPlugin = {
  id: "markerLines",
  afterDatasetsDraw(chart, args, options) {
    const { ctx, chartArea, scales: { x, y } } = chart;
    if (!x || !y || !chartArea) return;
    ctx.save();
    for (const marker of options.markers || []) {
      const px = x.getPixelForValue(marker.time);
      if (px == null || px < chartArea.left || px > chartArea.right) continue;
      ctx.beginPath();
      ctx.moveTo(px, chartArea.top);
      ctx.lineTo(px, chartArea.bottom);
      ctx.strokeStyle = "#f4b400";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#f4b400";
      ctx.font = "11px Segoe UI";
      ctx.textAlign = "center";
      ctx.fillText(marker.label, px, chartArea.top + 12);
    }
    ctx.restore();
  }
};
if (typeof Chart !== "undefined") Chart.register(markerPlugin);

function isLoggingViewActive() {
  return document.querySelector(".tab.active")?.dataset.view === "logging";
}

function formatTime(t) {
  if (!isFinite(t) || t < 0) t = 0;
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  const ms = Math.floor((t % 1) * 10);
  return `${m}:${s.toString().padStart(2, "0")}.${ms}`;
}

function updateTimeDisplay() {
  const total = logSeries.totalDuration;
  const cur = logSeries.paused ? logSeries.scrubTime : total;
  $("log-time").textContent = `${formatTime(cur)} / ${formatTime(total)}`;
}

function updateScrubber() {
  const total = logSeries.totalDuration;
  const scrubber = $("log-scrubber");
  scrubber.max = total.toFixed(1);
  if (!logSeries.paused) {
    scrubber.value = total.toFixed(1);
  }
  updateTimeDisplay();
}

async function buildLogParams() {
  const profile = $("log-profile").value;
  let values = [];
  try {
    // v0.14.3 slice 3b — destructure the new `LiveSweepResult { values, errors }`
    // shape (PR #187). The Logging tab only cares about `values` (the channel
    // list); the per-PID errors are surfaced on the Live Data tab via pollOnce.
    const result = connected ? await invoke("read_live_data", { profile }) : { values: [], errors: [] };
    values = Array.isArray(result.values) ? result.values : [];
  } catch (_) { values = []; }
  const el = $("log-params");
  el.innerHTML = "";
  // Enabled default: the saved workspace map for this profile wins when
  // it has an entry for the channel; otherwise the first three channels
  // are on (pre-v0.7.0 behaviour).
  const savedEnabled = (workspaceState.logChannels && workspaceState.logChannels[profile]) || {};
  values.forEach((v, i) => {
    const color = LOG_COLORS[i % LOG_COLORS.length];
    if (!logSeries.has(v.id)) {
      const enabled = typeof savedEnabled[v.id] === "boolean" ? savedEnabled[v.id] : i < 3;
      logSeries.set(v.id, new LogSeries(v.label, v.unit, color, enabled));
    } else {
      const s = logSeries.get(v.id);
      s.label = v.label;
      s.unit = v.unit;
    }
    const s = logSeries.get(v.id);
    const row = document.createElement("label");
    row.className = "log-param";
    // v0.5.0 PR #3 — flag severity-bearing enum channels in the
    // Logging tab channel list. The class is sourced from the
    // current v.text at row-build time (real-time updates would
    // require per-tick row updates — left as a follow-up).
    const sev = window.LiveFormat.severityClass(v.text);
    if (sev) row.classList.add(sev);
    row.innerHTML =
      `<input type="checkbox" ${s.enabled ? "checked" : ""} data-id="${v.id}" />` +
      `<span class="swatch" style="background:${escapeHtml(s.color)}"></span>` +
      `<span>${escapeHtml(s.label)}</span>`;
    row.querySelector("input").addEventListener("change", (e) => {
      s.enabled = e.target.checked;
      rebuildChart();
      saveSettings(); // persist the channel enabled map (v0.7.0 workspace)
    });
    el.appendChild(row);
  });
  if (logSeries.size === 0) {
    el.innerHTML = "<p class='muted' style='padding:8px;font-size:12px'>Connect first, then reopen this tab to load parameters.</p>";
  }
  rebuildChart();
  checkSavedSession();
}

function rebuildChart() {
  if (typeof Chart === "undefined") return;
  const datasets = [];
  const t = logSeries.paused ? logSeries.scrubTime : null;
  for (const [, s] of logSeries) {
    if (!s.enabled) continue;
    datasets.push({
      label: `${s.label} (${s.unit})`,
      data: s.getData(t),
      borderColor: s.color,
      backgroundColor: s.color,
      borderWidth: 1.5,
      pointRadius: 0,
      tension: 0.25,
    });
  }
  if (logChart) {
    logChart.data.datasets = datasets;
    logChart.options.plugins.markerLines.markers = logSeries.markers;
    logChart.update("none");
    return;
  }
  logChart = new Chart($("log-chart").getContext("2d"), {
    type: "line",
    data: { datasets },
    options: {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      parsing: false,
      scales: {
        x: { type: "linear", title: { display: true, text: "seconds" } },
        y: { beginAtZero: false },
      },
      plugins: {
        legend: { labels: { boxWidth: 12 } },
        markerLines: { markers: logSeries.markers },
      },
    },
  });
}

async function logTick() {
  if (!connected) return;
  try {
    // v0.14.3 slice 3b — destructure the new `LiveSweepResult { values, errors }`
    // shape (PR #187). The chart only consumes `values`; per-PID errors are
    // surfaced on the Live Data tab via pollOnce.
    const result = await invoke("read_live_data", { profile: $("log-profile").value });
    const values = Array.isArray(result.values) ? result.values : [];
    const t = (Date.now() - logStart) / 1000;
    for (const v of values) {
      const s = logSeries.get(v.id);
      if (!s) continue;
      // Numeric params: y carries the number. Enum params: y stays 0.0
      // for the chart and the label rides on `text`, which the CSV
      // honours below. The chart line remains numeric for both kinds
      // because categories over time are a separate UX problem.
      const point = { x: t, y: v.value, text: v.text };
      if (logSeries.paused) {
        s.bufferPush(point);
      } else {
        s.push(point);
      }
    }
    if (!logSeries.paused && logChart) {
      logChart.update("none");
      updateScrubber();
    }
  } catch (e) {
    log("Logging: " + e);
    stopLogging();
  }
}

function startLogging() {
  if (!connected) { log("Connect first."); return; }
  if (logTimer) return;
  activeLogSessionTag = normalizeSessionTag($("log-session-tag").value);
  logStart = Date.now();
  logSeries.clear();
  logSeries.paused = false;
  logSeries.scrubTime = 0;
  logSeries.wasPlaying = false;
  logTimer = setInterval(logTick, 250);
  updatePlayButton();
  $("btn-log-start").textContent = "Stop recording";
  $("btn-log-start").classList.remove("btn-primary");
  $("btn-log-bookmark").disabled = false;
  $("btn-log-export").disabled = false;
  $("btn-log-export-png").disabled = false;
  $("btn-log-export-svg").disabled = false;
  $("btn-log-histogram").disabled = false;
  $("btn-log-diff").disabled = false;
  $("btn-log-clear").disabled = false;
  $("log-scrubber").disabled = false;
  $("log-status").textContent = "Recording…";
  rebuildChart();
}

// Share log — POST CSV to /api/logs, show viewer URL (v0.16.0 PR #1)
$("btn-log-share")?.addEventListener("click", async ()=>{
  if (logSeries.totalDuration===0){ log("No log to share"); return; }
  const csv = buildLogCsv(); // existing CSV builder
  $("btn-log-share").disabled=true; $("btn-log-share").textContent="Sharing…";
  try{
    const { id, url } = await window.beeemuuLogShare.shareLog(csv, "");
    const full = location.origin + url;
    log("Shared log: " + full);
    // copy to clipboard if available
    try{ await navigator.clipboard.writeText(full); log("Link copied to clipboard"); }catch{}
    $("btn-log-share").textContent="Shared!";
    setTimeout(()=>{ $("btn-log-share").textContent="Share log"; $("btn-log-share").disabled=false; }, 2000);
    // open viewer in new tab
    window.open(full, "_blank");
  }catch(e){ log("Share failed: "+e.message); $("btn-log-share").textContent="Share log"; $("btn-log-share").disabled=false; }
});

function stopLogging() {
  clearInterval(logTimer);
  logTimer = null;
  logSeries.paused = true;
  logSeries.scrubTime = logSeries.totalDuration;
  updatePlayButton();
  $("btn-log-start").textContent = "Start recording";
  $("btn-log-start").classList.add("btn-primary");
  $("btn-log-bookmark").disabled = logSeries.totalDuration === 0;
  $("log-status").textContent = "Stopped.";
  updateScrubber();
  autoSaveSession();
}

function togglePlay() {
  if (logSeries.totalDuration === 0) return;
  logSeries.paused = !logSeries.paused;
  if (!logSeries.paused) {
    for (const s of logSeries.values()) s.flushBuffer();
    logSeries.scrubTime = logSeries.totalDuration;
  }
  updatePlayButton();
  rebuildChart();
  updateScrubber();
}

function updatePlayButton() {
  const btn = $("btn-log-play");
  const isPlaying = !logSeries.paused;
  btn.textContent = isPlaying ? "⏸" : "▶";
  btn.title = isPlaying ? "Pause (Space)" : "Play (Space)";
}

function stepTime(delta) {
  if (logSeries.totalDuration === 0) return;
  logSeries.paused = true;
  logSeries.scrubTime = Math.max(0, Math.min(logSeries.totalDuration, logSeries.scrubTime + delta));
  updatePlayButton();
  rebuildChart();
  updateScrubber();
}

function addMarker(time) {
  const type = $("log-annotation-type")?.value || "note";
  const note = String($("log-annotation-note")?.value || "").trim().slice(0, 300);
  const label = `${type.replace(/-/g, " ")} ${logSeries.markers.length + 1}`;
  logSeries.markers.push({ time, label, type, note });
  logSeries.markers.sort((a, b) => a.time - b.time);
  if ($("log-annotation-note")) $("log-annotation-note").value = "";
  rebuildChart();
  renderMarkerList();
  $("btn-log-clear-markers").disabled = false;
}

function addBookmark() {
  if (!logTimer && logSeries.totalDuration === 0) return;
  const time = logTimer ? (Date.now() - logStart) / 1000 : logSeries.scrubTime;
  addMarker(Math.max(0, Math.min(logSeries.totalDuration, time)));
}

function renderMarkerList() {
  const list = $("log-marker-list");
  list.innerHTML = "";
  logSeries.markers.forEach((m, i) => {
    const li = document.createElement("li");
    const jump = document.createElement("button"); jump.type = "button"; jump.className = "log-marker-time"; jump.textContent = formatTime(m.time); jump.title = "Jump to this point in the replay";
    jump.addEventListener("click", () => { logSeries.paused = true; logSeries.scrubTime = m.time; updatePlayButton(); rebuildChart(); updateScrubber(); });
    const type = document.createElement("span"); type.className = "log-marker-type"; type.textContent = String(m.type || "note").replace(/-/g, " ");
    const label = document.createElement("span"); label.className = "log-marker-label"; label.contentEditable = "true"; label.textContent = m.label || "Bookmark"; label.setAttribute("aria-label", `Annotation ${i + 1} label`);
    const note = document.createElement("span"); note.className = "log-marker-note"; note.textContent = m.note || "";
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "btn btn-small log-marker-del"; remove.dataset.idx = String(i); remove.textContent = "×"; remove.setAttribute("aria-label", `Remove annotation ${i + 1}`);
    li.append(jump, type, label, note, remove);
    label.addEventListener("blur", (e) => {
      logSeries.markers[i].label = e.target.textContent.trim() || `Bookmark ${i + 1}`;
      rebuildChart();
    });
    remove.addEventListener("click", () => {
      logSeries.markers.splice(i, 1);
      renderMarkerList();
      rebuildChart();
      $("btn-log-clear-markers").disabled = logSeries.markers.length === 0;
    });
    list.appendChild(li);
  });
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function clearMarkers() {
  logSeries.markers = [];
  renderMarkerList();
  rebuildChart();
  $("btn-log-clear-markers").disabled = true;
}

/* localStorage */
let activeLogSessionTag = "";

function normalizeSessionTag(value) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, 80);
}

function sessionLabel(data) {
  const date = new Date(data.timestamp || 0).toLocaleString();
  const tag = normalizeSessionTag(data.sessionTag);
  return tag ? `${tag} · ${date}` : date;
}

function activeGarageVehicleId() {
  if (!window.BeemuuGarage) return null;
  const state = window.BeemuuGarage.read(localStorage);
  const vehicle = state.vehicles.find(v => v.id === state.activeId);
  if (!vehicle) return null;
  const currentVin = window.BeemuuGarage.normalizeVin(lastVehicleInfo && lastVehicleInfo.vin);
  const savedVin = window.BeemuuGarage.normalizeVin(vehicle.vin);
  return currentVin === savedVin ? vehicle.id : null;
}

function autoSaveSession() {
  const payload = {
    startTime: logStart,
    timestamp: Date.now(),
    sessionTag: activeLogSessionTag,
    vehicleId: activeGarageVehicleId(),
    vin: lastVehicleInfo && lastVehicleInfo.vin ? lastVehicleInfo.vin : null,
    markers: logSeries.markers,
    series: [...logSeries.entries()].map(([id, s]) => ({
      id, label: s.label, unit: s.unit, color: s.color, enabled: s.enabled,
      data: s.getAllData()
    }))
  };
  try {
    const key = `beeemuu-log-session-${payload.timestamp}`;
    localStorage.setItem(key, JSON.stringify(payload));
    renderSavedSessions();
  } catch (e) {
    console.warn("Session save failed", e);
  }
}

function checkSavedSession() {
  if (logSeries.totalDuration > 0) return;
  const keys = listSessionKeys();
  if (!keys.length) return;
  const latest = keys.sort().pop();
  const data = loadSession(latest);
  if (!data) return;
  const banner = $("log-restore-banner");
  $("log-restore-time").textContent = sessionLabel(data);
  banner.classList.remove("hidden");
  renderSavedSessions();
}

function listSessionKeys() {
  try {
    return Object.keys(localStorage).filter(k => k.startsWith("beeemuu-log-session-"));
  } catch (e) { return []; }
}

function loadSession(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch (e) { return null; }
}

function restoreSession(key) {
  const keys = listSessionKeys().sort();
  const selectedKey = key || keys.pop();
  if (!selectedKey) return;
  const data = loadSession(selectedKey);
  if (!data) return;
  logSeries.clear();
  logStart = data.startTime || 0;
  activeLogSessionTag = normalizeSessionTag(data.sessionTag);
  $("log-session-tag").value = activeLogSessionTag;
  logSeries.markers = data.markers || [];
  for (const s of data.series) {
    const series = new LogSeries(s.label, s.unit, s.color, s.enabled);
    for (const p of s.data) series.push(p);
    logSeries.set(s.id, series);
  }
  logSeries.paused = true;
  logSeries.scrubTime = logSeries.totalDuration;
  const el = $("log-params");
  el.innerHTML = "";
  for (const [id, s] of logSeries) {
    const row = document.createElement("label");
    row.className = "log-param";
    row.innerHTML =
      `<input type="checkbox" ${s.enabled ? "checked" : ""} data-id="${id}" />` +
      `<span class="swatch" style="background:${escapeHtml(s.color)}"></span>` +
      `<span>${escapeHtml(s.label)}</span>`;
    row.querySelector("input").addEventListener("change", (e) => {
      s.enabled = e.target.checked;
      rebuildChart();
      saveSettings(); // persist the channel enabled map (v0.7.0 workspace)
    });
    el.appendChild(row);
  }
  rebuildChart();
  renderMarkerList();
  updateScrubber();
  updatePlayButton();
  $("log-status").textContent = "Restored saved session.";
  $("btn-log-export").disabled = false;
  $("btn-log-export-png").disabled = false;
  $("btn-log-export-svg").disabled = false;
  $("btn-log-histogram").disabled = false;
  $("btn-log-diff").disabled = false;
  $("btn-log-clear").disabled = false;
  $("btn-log-bookmark").disabled = logSeries.totalDuration === 0;
  $("btn-log-clear-markers").disabled = logSeries.markers.length === 0;
  $("log-scrubber").disabled = logSeries.totalDuration === 0;
  dismissRestoreBanner();
  renderSavedSessions();
}

function dismissRestoreBanner() {
  $("log-restore-banner").classList.add("hidden");
}

function clearSavedSessions() {
  for (const k of listSessionKeys()) localStorage.removeItem(k);
  dismissRestoreBanner();
  renderSavedSessions();
}

function renderSavedSessions() {
  const panel = $("log-saved-sessions");
  const list = $("log-saved-session-list");
  if (!panel || !list) return;
  const sessions = listSessionKeys().sort().reverse()
    .map((key) => ({ key, data: loadSession(key) }))
    .filter(({ data }) => data && Array.isArray(data.series));
  list.innerHTML = "";
  panel.classList.toggle("hidden", sessions.length === 0);
  for (const { key, data } of sessions) {
    const item = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = sessionLabel(data);
    const restore = document.createElement("button");
    restore.className = "btn btn-small";
    restore.textContent = "Restore";
    restore.addEventListener("click", () => restoreSession(key));
    item.append(label, restore);
    list.appendChild(item);
  }
}

/* Events */
$("btn-log-start").addEventListener("click", () => {
  if (logTimer) stopLogging(); else startLogging();
});
$("btn-log-bookmark").addEventListener("click", addBookmark);
$("log-session-tag").addEventListener("input", (e) => {
  if (logTimer) activeLogSessionTag = normalizeSessionTag(e.target.value);
});
$("btn-log-clear").addEventListener("click", () => {
  for (const s of logSeries.values()) s.clear();
  logSeries.paused = true;
  logSeries.scrubTime = 0;
  if (logChart) logChart.update("none");
  $("btn-log-bookmark").disabled = true;
  $("log-status").textContent = "Cleared.";
  updateScrubber();
  updatePlayButton();
  renderMarkerList();
});
/* Build the CSV string from the current log series data.
 *
 * v0.11.0: extracted to `src/js/csv_log_export.js` so the units-row
 * option (`withUnits`) is independently testable. This thin wrapper
 * passes through the live `logSeries` map and the shared LiveFormat
 * helper so the wire format is byte-identical to the pre-extraction
 * version.
 */
function buildLogCsv(opts) {
  if (!window.beeemuuCsvLog || !window.beeemuuCsvLog.buildLogCsv) return null;
  const profile = $("log-profile");
  const delimiter = $("log-export-delimiter");
  const selectedOnly = $("log-export-selected");
  return window.beeemuuCsvLog.buildLogCsv([...logSeries.entries()], {
    withUnits: !!(opts && opts.withUnits),
    delimiter: delimiter ? delimiter.value : ",",
    selectedOnly: !!(selectedOnly && selectedOnly.checked),
    sessionTag: activeLogSessionTag,
    bookmarks: logSeries.markers,
    metadata: {
      vin: lastVehicleInfo && lastVehicleInfo.vin ? lastVehicleInfo.vin : "unavailable",
      vehicleId: activeGarageVehicleId() || "",
      profile: profile ? profile.options[profile.selectedIndex]?.text || profile.value : "unavailable",
      recordedAt: logStart || Date.now(),
    },
    liveFormat: window.LiveFormat,
  });
}

$("btn-log-export").addEventListener("click", async () => {
  const withUnits = $("log-export-units") && $("log-export-units").checked;
  const delimiter = $("log-export-delimiter") && $("log-export-delimiter").value;
  const csv = buildLogCsv({ withUnits });
  if (!csv) { log("Nothing recorded yet."); return; }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  // Filename carries a `-units` suffix when the units row is on, so a
  // user can tell at a glance which CSV variant they're sharing.
  const suffix = `${withUnits ? "-units" : ""}${delimiter === ";" ? "-semicolon" : ""}`;
  try {
    const path = await invoke("export_text", { filename: `beeemuu-log-${stamp}${suffix}.csv`, content: csv });
    log("Saved: " + path);
  } catch (e) {
    log("Export failed: " + e);
  }
});
// Export the live logging chart as a PNG (client-side, via Chart.js
// toBase64Image -> anchor download; no Rust round-trip needed).
$("btn-log-export-png").addEventListener("click", () => {
  if (!logChart) { log("Nothing charted yet."); return; }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  downloadDataUrl(`beeemuu-log-${stamp}.png`, logChart.toBase64Image("image/png", 1));
});
// Export the live logging chart as an SVG (v0.11.0, mirrors PNG export).
// Chart.js has no toSVG(); we render from the same data the canvas is
// drawing via src/js/svg_export.js (no new dependency, no Rust round-trip).
$("btn-log-export-svg").addEventListener("click", () => {
  if (!logChart) { log("Nothing charted yet."); return; }
  if (!window.beeemuuSvg || !window.beeemuuSvg.chartToSvg) {
    log("SVG export unavailable (svg_export.js not loaded).");
    return;
  }
  const svg = window.beeemuuSvg.chartToSvg(logChart);
  if (!svg) { log("No chart data to export."); return; }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  // SVG uses a data: URL too, but base64-encoding would bloat it ~33%;
  // use a URL-encoded string so the file is human-readable as-is.
  downloadDataUrl(
    `beeemuu-log-${stamp}.svg`,
    "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg)
  );
});
// Trigger a browser-native download of a data: URL (PNG/SVG).
function downloadDataUrl(filename, dataUrl) {
  const a = document.createElement("a");
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
$("btn-log-play").addEventListener("click", togglePlay);
$("btn-log-step-back").addEventListener("click", () => stepTime(-1));
$("btn-log-step-forward").addEventListener("click", () => stepTime(1));

/* ---------------- histogram modal ----------------
 *
 * Histograms work off the same `LogSession` that powers the line
 * chart. For each channel that has numeric y-values we expose a
 * dropdown choice; channels that returned a string `text` (the
 * u8_enum decoder from PR #60) are skipped — there's no
 * distribution to plot over a small enum set anyway. The chart
 * itself uses Chart.js bar mode, so it reuses the library that's
 * already loaded for the line chart.
 */
let histChart = null;
function showHistogramModal() {
  // Populate channel dropdown with channels that have any data.
  // Enum-style channels (text !== null) are filtered out — they
  // don't have a meaningful numeric distribution.
  const sel = $("histogram-channel");
  const prev = sel.value;
  sel.innerHTML = "";
  const channels = [];
  for (const [id, s] of logSeries.entries()) {
    const all = s.getAllData();
    if (!all.length) continue;
    channels.push({ id, label: s.label, unit: s.unit, n: all.length });
  }
  if (channels.length === 0) {
    log("No logged channels with data.");
    return;
  }
  for (const c of channels) {
    const opt = document.createElement("option");
    opt.value = c.id;
    opt.textContent = `${c.label}${c.unit ? " (" + c.unit + ")" : ""} — ${c.n} samples`;
    sel.appendChild(opt);
  }
  if (prev && channels.some(c => c.id === prev)) sel.value = prev;
  $("histogram-overlay").classList.remove("hidden");
  renderHistogram();
}
function renderHistogram() {
  const sel = $("histogram-channel");
  const id = sel.value;
  if (!id) return;
  const series = logSeries.get(id);
  if (!series) return;
  const ys = series.getAllData().map(p => p.y).filter(v => typeof v === "number" && Number.isFinite(v));
  const binCount = parseInt($("histogram-bins").value, 10) || 20;
  const result = window.beeemuuHistogram.histogram(ys, binCount);
  // Bar chart: one bar per bin, label at the bin midpoint.
  const labels = [];
  for (let i = 0; i < result.counts.length; i++) {
    const mid = (result.binEdges[i] + result.binEdges[i + 1]) / 2;
    labels.push(formatBinLabel(mid, result.binEdges[i], result.binEdges[i + 1], series.unit));
  }
  const ctx = $("histogram-chart").getContext("2d");
  if (histChart) histChart.destroy();
  histChart = new Chart(ctx, {
    type: "bar",
    data: { labels, datasets: [{ label: series.label, data: result.counts, backgroundColor: "#4da3ff" }] },
    options: {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { title: { display: true, text: series.label + (series.unit ? " (" + series.unit + ")" : "") } },
        y: { title: { display: true, text: "samples" }, beginAtZero: true, ticks: { precision: 0 } },
      },
    },
  });
  $("histogram-export").disabled = false;
  $("histogram-export-svg").disabled = false;
  // Stats readout
  const s = result.stats;
  const fmt = (v) => (Number.isFinite(v) ? v.toFixed(2) : "—");
  $("histogram-stats").innerHTML = [
    `<span><b>n</b> ${s.n}</span>`,
    `<span><b>min</b> ${fmt(s.min)}${series.unit ? " " + series.unit : ""}</span>`,
    `<span><b>max</b> ${fmt(s.max)}${series.unit ? " " + series.unit : ""}</span>`,
    `<span><b>mean</b> ${fmt(s.mean)}${series.unit ? " " + series.unit : ""}</span>`,
    `<span><b>median</b> ${fmt(s.median)}${series.unit ? " " + series.unit : ""}</span>`,
    `<span><b>std dev</b> ${fmt(s.stdDev)}${series.unit ? " " + series.unit : ""}</span>`,
  ].join("");
  $("histogram-dropped").textContent = result.dropped > 0
    ? `${result.dropped} non-finite sample(s) dropped (NaN / undefined / failed read).`
    : "";
}
function formatBinLabel(mid, lo, hi, unit) {
  // Short labels for narrow ranges, more precision when the bin
  // is wide. Aim for 3 significant digits in the mid value.
  const range = hi - lo;
  let digits;
  if (range === 0) digits = 0;
  else if (range >= 100) digits = 0;
  else if (range >= 10) digits = 1;
  else if (range >= 1) digits = 2;
  else digits = 3;
  const s = mid.toFixed(digits);
  return unit ? `${s} ${unit}` : s;
}
$("btn-log-histogram").addEventListener("click", showHistogramModal);
$("histogram-channel").addEventListener("change", renderHistogram);
$("histogram-bins").addEventListener("change", renderHistogram);
$("histogram-close").addEventListener("click", () => {
  $("histogram-overlay").classList.add("hidden");
  if (histChart) { histChart.destroy(); histChart = null; }
  $("histogram-export").disabled = true;
  $("histogram-export-svg").disabled = true;
});
// Export the histogram as a PNG (client-side anchor download).
$("histogram-export").addEventListener("click", () => {
  if (!histChart) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  downloadDataUrl(`beeemuu-histogram-${stamp}.png`, histChart.toBase64Image("image/png", 1));
});
// Export the histogram as an SVG (v0.11.0, mirrors PNG export).
// Same renderer approach as the logging chart: pull data from histChart.data
// and the result binEdges/labels the histogram module already exposes.
$("histogram-export-svg").addEventListener("click", () => {
  if (!histChart) return;
  if (!window.beeemuuSvg || !window.beeemuuSvg.histogramToSvg) {
    log("SVG export unavailable (svg_export.js not loaded).");
    return;
  }
  const labels = histChart.data.labels || [];
  const counts = (histChart.data.datasets[0] && histChart.data.datasets[0].data) || [];
  const axisLabel = histChart.options.scales.x.title.text || "value";
  const svg = window.beeemuuSvg.histogramToSvg({ labels, counts, axisLabel });
  if (!svg) { log("No histogram data to export."); return; }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  downloadDataUrl(
    `beeemuu-histogram-${stamp}.svg`,
    "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg)
  );
});

// v0.6.0 PR #1 — Compare logs modal: button + select + recompute + close.
$("btn-log-diff").addEventListener("click", showLogDiffModal);
$("log-diff-source-a").addEventListener("change", renderLogDiffTable);
$("log-diff-source-b").addEventListener("change", renderLogDiffTable);
$("log-diff-recompute").addEventListener("click", renderLogDiffTable);
$("log-diff-close").addEventListener("click", () => {
  $("log-diff-overlay").classList.add("hidden");
});

/* ---------------- trigger-based logging (v0.15.2+) ---------------- */
function loadTriggers() {
  try { return JSON.parse(localStorage.getItem("beeemuu.triggers") || "null") || []; } catch { return []; }
}
function saveTriggers(triggers) { try { localStorage.setItem("beeemuu.triggers", JSON.stringify(triggers)); } catch {} }
function populateTriggerChannels() {
  const sel = $("trigger-channel");
  if (!sel) return;
  const profile = $("log-profile")?.value;
  const params = window.beeemuuProfiles?.[profile] || [];
  sel.innerHTML = params.map((p) => `<option value="${p.id}">${p.label} (${p.id})</option>`).join("") || `<option value="">(no params)</option>`;
}
function triggerToList() {
  const thr = { channelId: $("trigger-channel")?.value, op: $("trigger-op")?.value || ">", threshold: parseFloat($("trigger-threshold")?.value), enabled: $("trigger-enabled")?.checked };
  const dtc = { type: "dtc", code: ($("trigger-dtc")?.value || "").trim() || "*", enabled: $("trigger-dtc-enabled")?.checked };
  const list = [];
  if (thr.enabled && thr.channelId && !Number.isNaN(thr.threshold)) list.push(thr);
  if (dtc.enabled) list.push(dtc);
  return list;
}
let triggerPoll = null;
function startTriggerPoll() {
  if (triggerPoll) return;
  triggerPoll = setInterval(async () => {
    if (!connected || logTimer) return;
    const triggers = triggerToList();
    if (!triggers.length) { const s=$("trigger-status"); if(s) s.textContent="idle"; return; }
    try {
      const live = await invoke("read_live_data", { profile: $("log-profile").value });
      const values = Array.isArray(live.values) ? live.values : [];
      // DTC check is best-effort: read from first present ECU if any
      let dtcs = [];
      try { const m = modules.find((x)=>x.present); if (m) dtcs = await invoke("read_faults", { address: m.address }); } catch {}
      const fire = window.beeemuuTrigger && window.beeemuuTrigger.shouldAutoStart(triggers, values, dtcs);
      const s=$("trigger-status"); if(s) s.textContent = fire ? "trigger fired → starting" : "watching…";
      if (fire) { log("Trigger fired → auto-starting logging"); startLogging(); }
    } catch {}
  }, 1000);
}
function stopTriggerPoll() { if (triggerPoll) { clearInterval(triggerPoll); triggerPoll=null; } }
["change","input"].forEach((ev)=>{
  ["trigger-channel","trigger-op","trigger-threshold","trigger-enabled","trigger-dtc","trigger-dtc-enabled"].forEach((id)=>{
    const el=$(id); if(el) el.addEventListener(ev, ()=>{ saveTriggers(triggerToList()); const s=$("trigger-status"); if(s) s.textContent="watching…"; });
  });
});
if ($("log-profile")) $("log-profile").addEventListener("change", populateTriggerChannels);
populateTriggerChannels();
if (connected) startTriggerPoll();
// hook connect/disconnect to start/stop poll
const _origSetStatus = setStatus;
setStatus = function(...a){ _origSetStatus(...a); if(connected && !logTimer) startTriggerPoll(); else if(!connected) stopTriggerPoll(); };

/* ---------------- math channels (v0.15.4) ---------------- */
function loadMathChannels(){ try{ return JSON.parse(localStorage.getItem("beeemuu.mathChannels")||"[]"); }catch{ return []; } }
function saveMathChannels(list){ try{ localStorage.setItem("beeemuu.mathChannels", JSON.stringify(list)); }catch{} }
function renderMathList(){
  const list = loadMathChannels();
  const el=$("math-list"); if(!el) return;
  if(!list.length){ el.textContent="(no math channels)"; return; }
  el.innerHTML = list.map((c)=>`<span class="muted" title="${c.expr}">${c.label} = ${c.expr} <a href="#" data-math-del="${c.id}" style="color:#c44">×</a></span>`).join(" · ");
  el.querySelectorAll("[data-math-del]").forEach((a)=>a.addEventListener("click",(e)=>{ e.preventDefault(); const id=a.getAttribute("data-math-del"); const cur=loadMathChannels().filter((x)=>x.id!==id); saveMathChannels(cur); renderMathList(); }));
}
function mathAllowedIds(){ const p=$("log-profile")?.value; const params=window.beeemuuProfiles?.[p]||[]; return params.map((x)=>x.id); }
$("btn-math-add")?.addEventListener("click", ()=>{
  const label=$("math-label")?.value.trim(); const expr=$("math-expr")?.value.trim();
  const status=$("math-status"); if(!label||!expr){ if(status) status.textContent="label + expr required"; return; }
  try{
    const ch = window.beeemuuMath.createChannel(label, expr, mathAllowedIds());
    const list=loadMathChannels(); if(list.find((x)=>x.id===ch.id)){ if(status) status.textContent="label exists"; return; }
    list.push(ch); saveMathChannels(list); renderMathList(); if(status) status.textContent="added "+ch.id; $("math-label").value=""; $("math-expr").value="";
  } catch(e){ if(status) status.textContent="error: "+e.message; }
});
renderMathList();
// hook math evaluation into live data poll — append virtual LiveValues after real sweep
const _origLogTick = logTick;
logTick = async function(){
  // call original but intercept values to inject math channels before chart push
  if (!connected) return;
  try{
    const result = await invoke("read_live_data", { profile: $("log-profile").value });
    let values = Array.isArray(result.values) ? result.values : [];
    // math channels computed from values map
    const mathList = loadMathChannels();
    if (mathList.length) {
      const map = new Map(values.map((v)=>[v.id, v.value]));
      for (const ch of mathList) {
        try{ const y = window.beeemuuMath.evaluate(ch.expr, map); values.push({ id: ch.id, label: ch.label, unit: "", value: y, min: -1e9, max: 1e9, text: null }); } catch {}
      }
    }
    // now replicate original logTick body with injected values
    const t = (Date.now() - logStart) / 1000;
    for (const v of values) {
      const isMath = v.id.startsWith("math_");
      let s = logSeries.get(v.id);
      if (!s && isMath) { // auto-create series for math channel if not yet present
        // minimal series stub — real logSeries API creates on demand via profile; for math we push directly
        // fallback: skip if no series
        continue;
      }
      if (!s) continue;
      const point = { x: t, y: v.value, text: v.text };
      if (logSeries.paused) s.bufferPush(point); else s.push(point);
    }
    if (!logSeries.paused && logChart) { logChart.update("none"); updateScrubber(); }
  } catch(e){ log("Logging: "+e); stopLogging(); }
};

/* ---------------- workspace load/save (v0.15.5 wiring) ---------------- */
(function(){
  if (!window.beeemuuWorkspace) return;
  function saveWorkspaceGauges(){
    try{
      const list = Array.from(gauges.entries()).map(([id,g])=>{
        // g has min/max/unit; profile is current live-profile
        return { profile_id: $("live-profile")?.value || "unknown", param_id: id, min: g.min ?? 0, max: g.max ?? 100 };
      });
      const theme = document.body.getAttribute("data-theme") || "dark";
      window.beeemuuWorkspace.save(list, theme);
    }catch{}
  }
  function loadWorkspaceGauges(){
    try{
      const ws = window.beeemuuWorkspace.load();
      if (ws.theme) document.body.setAttribute("data-theme", ws.theme);
      // defer gauge restore until profiles populated
      setTimeout(()=>{
        for(const e of ws.gauges){
          if(e.profile_id !== $("live-profile")?.value) continue;
          // create stub LiveValue to ensure gauge exists
          const v={ id:e.param_id, label:e.param_id, unit:"", value:0, min:e.min, max:e.max, text:null };
          try{ ensureGauge(v); }catch{}
        }
      }, 800);
    }catch{}
  }
  // monkey-patch ensureGauge to auto-save
  if (typeof ensureGauge === "function") {
    const _origEnsureGauge2 = ensureGauge;
    // eslint-disable-next-line no-global-assign
    ensureGauge = function(v){ const g=_origEnsureGauge2(v); try{ saveWorkspaceGauges(); }catch{} return g; };
  }
  window.addEventListener("beforeunload", saveWorkspaceGauges);
  document.addEventListener("DOMContentLoaded", loadWorkspaceGauges);
  // also save on theme toggle if exists
  const btnTheme=$("btn-theme"); if(btnTheme) btnTheme.addEventListener("click", ()=>setTimeout(saveWorkspaceGauges, 300));
})();

// External log import (Bootmod3/MHD) — read-only, reuses LogSession shape
$("btn-log-import-external")?.addEventListener("click", ()=>$("log-import-external-file")?.click());
$("log-import-external-file")?.addEventListener("change", async (e)=>{
  const file=e.target.files?.[0]; if(!file) return;
  const text=await file.text();
  try{
    if (text.startsWith("# beemuu log")) {
      // v0.21: full native Beemuu CSV restore for replay (tags, bookmarks, series)
      const parsed = window.beeemuuLogImport.parseBeemuuCsv(text);
      if (parsed.sessionTag) {
        activeLogSessionTag = normalizeSessionTag(parsed.sessionTag);
        $("log-session-tag").value = activeLogSessionTag;
      }
      if (parsed.bookmarks && parsed.bookmarks.length) logSeries.markers = parsed.bookmarks;

      logSeries.clear();
      parsed.series.forEach((info, id) => {
        const s = new LogSeries(info.label || id, info.unit || "", "#4a90d9", true);
        (info.data || []).forEach(p => s.push(p));
        logSeries.set(id, s);
      });

      logSeries.paused = true;
      logSeries.scrubTime = logSeries.totalDuration || 0;
      if (logChart) {
        logChart.options.plugins.markerLines.markers = logSeries.markers;
        logChart.update("none");
      }
      updateScrubber();
      renderMarkerList();
      $("btn-log-bookmark").disabled = logSeries.totalDuration === 0;
      $("btn-log-clear-markers").disabled = logSeries.markers.length === 0;
      $("log-scrubber").disabled = logSeries.totalDuration === 0;
      $("btn-log-play").disabled = logSeries.totalDuration === 0;
      $("btn-log-export").disabled = false;
      $("btn-log-export-png").disabled = false;
      $("btn-log-export-svg").disabled = false;
      $("btn-log-clear").disabled = false;
      log(`Native Beemuu CSV fully restored: tag + ${(parsed.bookmarks||[]).length} bookmarks + ${parsed.series.size} series`);
      $("btn-log-histogram").disabled=false; $("btn-log-diff").disabled=false;
      return; // done for native
    }
    const parsed = window.beeemuuLogImport.parseBootmod3Csv(text);
    for(const [id, points] of parsed.series.entries()){
      let s=logSeries.get(id);
      if(!s){ continue; }
      for(const p of points){ s.push(p); }
    }
    if(logChart) logChart.update("none");
    updateScrubber();
    log(`External log imported: ${parsed.ids.join(", ")} (${parsed.rows.length} rows)`);
    $("btn-log-histogram").disabled=false; $("btn-log-diff").disabled=false;
  }catch(err){ log("External import failed: "+err.message); }
  e.target.value="";
});

/* ---------------- vehicle DB (v0.15.9) ---------------- */
(function(){
  if (!window.beeemuuVehicleDb) return;
  const _origRenderVehicleInfo2 = typeof renderVehicleInfo === "function" ? renderVehicleInfo : null;
  if (!_origRenderVehicleInfo2) return;
  renderVehicleInfo = function(info){
    _origRenderVehicleInfo2(info);
    try{
      const db = {"WBA8E9":{options:["M Sport","N55 3.0","F30 335i"]},"WBA8E3":{options:["M Sport","B58 3.0","F30 340i"]},"WBA5A7":{options:["N20 2.0","F10 528i"]}};
      const opts = window.beeemuuVehicleDb.lookupVin(info?.vin||"", db);
      const el = document.getElementById("vehicle-info-options");
      if(el) el.textContent = opts.length ? "Build sheet: " + opts.join(" \u00b7 ") : "";
    }catch{}
  };
})();

/* ---------------- log-diff modal (v0.6.0 PR #1) ---------------------
 *
 * Compares two saved log sessions (from localStorage) channel by
 * channel. Source A and Source B selects list every saved session
 * the user has; we compute per-channel stats (n / mean / σ / max)
 * for each side and render the deltas in a sticky-header table.
 * The current in-memory live session is also a valid pick (we
 * auto-include "Current session" as the first option on each
 * side so a record-then-replay workflow just works).
 */
function getDiffableSessions() {
  // The currently-in-memory live session is one option.
  // Plus every saved snapshot from localStorage.
  const live = {
    key: "__live__",
    label: "Current session",
    timestamp: 0,
    seriesMap: new Map(),
    markers: Array.isArray(logSeries.markers) ? logSeries.markers.slice() : [],
  };
  for (const [id, s] of logSeries) {
    live.seriesMap.set(id, s.getAllData());
  }
  const liveNonEmpty = live.seriesMap.size > 0;
  const sessions = [];
  if (liveNonEmpty) sessions.push(live);
  try {
    for (const k of Object.keys(localStorage).sort()) {
      if (!k.startsWith("beeemuu-log-session-")) continue;
      const data = JSON.parse(localStorage.getItem(k));
      if (!data || !data.series) continue;
      const map = new Map();
      for (const s of data.series) {
        if (s.data && s.data.length) map.set(s.id, s.data);
      }
      if (map.size === 0) continue;
      sessions.push({
        key: k,
        label: sessionLabel(data),
        timestamp: data.timestamp || 0,
        seriesMap: map,
        markers: Array.isArray(data.markers) ? data.markers : [],
      });
    }
  } catch (e) { /* localStorage fail-soft */ }
  return sessions;
}

function renderLogDiffTable() {
  const selA = $("log-diff-source-a");
  const selB = $("log-diff-source-b");
  const keyA = selA.value;
  const keyB = selB.value;
  const tbody = $("log-diff-tbody");
  const summary = $("log-diff-summary");
  tbody.innerHTML = "";
  if (!keyA || !keyB) {
    summary.textContent = "Select two sources to compare.";
    return;
  }
  const sessions = getDiffableSessions();
  const a = sessions.find((s) => s.key === keyA);
  const b = sessions.find((s) => s.key === keyB);
  if (!a || !b) {
    summary.textContent = "Selected source not available.";
    return;
  }
  // Union of channel IDs across A and B.
  const channels = new Set();
  for (const id of a.seriesMap.keys()) channels.add(id);
  for (const id of b.seriesMap.keys()) channels.add(id);
  if (channels.size === 0) {
    summary.textContent = "Neither source has channel data.";
    return;
  }
  let counted = 0;
  for (const id of channels) {
    const dataA = a.seriesMap.get(id) || [];
    const dataB = b.seriesMap.get(id) || [];
    const r = window.LogDiff.diffSeries(dataA, dataB);
    const d = window.LogDiff.statsDelta(r.statsA, r.statsB);
    // Pull a friendly label / unit from whichever side has it.
    // The label lives on the LogSeries, not the saved payload,
    // so we lose it for saved sessions. Fall back to the channel id.
    const labelA = (() => {
      const s = logSeries.get(id);
      return s ? s.label : id;
    })();
    const fmtN = (v) => Number.isFinite(v) ? Math.round(v).toString() : "—";
    const fmt = (v) => Number.isFinite(v) ? v.toFixed(2) : "—";
    const sev = (() => {
      if (!d) return "";
      // Use the larger of the two stdDevs as the noise floor.
      const noise = Math.max(r.statsA.stdDev, r.statsB.stdDev);
      if (!Number.isFinite(noise) || noise <= 0) return "";
      const ratio = Math.abs(d.meanΔ) / noise;
      if (ratio >= 2) return "cell-critical";
      if (ratio >= 0.5) return "cell-warning";
      return "";
    })();
    const tr = document.createElement("tr");
    tr.innerHTML =
      `<td>${escapeHtml(labelA)}</td>` +
      `<td>${fmtN(r.statsA.n)}</td>` +
      `<td>${fmt(r.statsA.mean)}</td>` +
      `<td>${fmt(r.statsA.stdDev)}</td>` +
      `<td>${fmt(r.statsA.max)}</td>` +
      `<td>${fmtN(r.statsB.n)}</td>` +
      `<td>${fmt(r.statsB.mean)}</td>` +
      `<td>${fmt(r.statsB.stdDev)}</td>` +
      `<td>${fmt(r.statsB.max)}</td>` +
      `<td class="${sev}">${d ? fmt(d.meanΔ) : "—"}</td>` +
      `<td>${d ? fmt(d.stdDevΔ) : "—"}</td>` +
      `<td>${d ? fmt(d.maxΔ) : "—"}</td>`;
    tbody.appendChild(tr);
    counted++;
  }
  const markA = (a.markers || []).length;
  const markB = (b.markers || []).length;
  const markNote = (markA || markB) ? ` · ${markA}/${markB} bookmark(s)` : "";
  summary.textContent = `Compared ${counted} channel(s) between "${a.label}" and "${b.label}"${markNote}.`;
}

function showLogDiffModal() {
  const sessions = getDiffableSessions();
  if (sessions.length < 2) {
    log("Compare logs needs at least two saved sessions (or one saved + a live recording).");
    return;
  }
  const selA = $("log-diff-source-a");
  const selB = $("log-diff-source-b");
  const prevA = selA.value;
  const prevB = selB.value;
  function fill(sel) {
    sel.innerHTML = "";
    for (const s of sessions) {
      const opt = document.createElement("option");
      opt.value = s.key;
      opt.textContent = `${s.label}${s.seriesMap.size ? ` (${s.seriesMap.size} ch)` : ""}`;
      sel.appendChild(opt);
    }
  }
  fill(selA);
  fill(selB);
  if (prevA && sessions.some((s) => s.key === prevA)) selA.value = prevA;
  if (prevB && sessions.some((s) => s.key === prevB)) selB.value = prevB;
  // Defaults: A = live (index 0), B = most recent saved (index 1).
  if (selA.selectedIndex < 0) selA.selectedIndex = 0;
  if (selB.selectedIndex < 0) selB.selectedIndex = Math.min(1, sessions.length - 1);
  // Pick two distinct sources so the diff is meaningful.
  if (selA.value === selB.value && sessions.length >= 2) {
    selB.selectedIndex = sessions.length - 1 === selA.selectedIndex ? 0 : sessions.length - 1;
  }
  $("log-diff-overlay").classList.remove("hidden");
  renderLogDiffTable();
}
$("log-scrubber").addEventListener("input", (e) => {
  logSeries.paused = true;
  logSeries.scrubTime = parseFloat(e.target.value);
  updatePlayButton();
  rebuildChart();
  updateTimeDisplay();
});
$("btn-log-clear-markers").addEventListener("click", clearMarkers);
$("btn-log-restore").addEventListener("click", restoreSession);
$("btn-log-restore-dismiss").addEventListener("click", dismissRestoreBanner);
$("btn-log-clear-session").addEventListener("click", clearSavedSessions);

$("log-chart").addEventListener("dblclick", (e) => {
  if (!logChart || !logChart.scales.x) return;
  const xVal = logChart.scales.x.getValueForPixel(e.offsetX);
  if (xVal == null || !isFinite(xVal)) return;
  addMarker(Math.max(0, xVal));
});

document.addEventListener("keydown", (e) => {
  if (!isLoggingViewActive()) return;
  if (e.target.matches("input, textarea, [contenteditable]")) return;
  if (e.code === "Space") {
    e.preventDefault();
    togglePlay();
  } else if (e.code === "ArrowLeft") {
    e.preventDefault();
    stepTime(e.shiftKey ? -5 : -1);
  } else if (e.code === "ArrowRight") {
    e.preventDefault();
    stepTime(e.shiftKey ? 5 : 1);
  }
});

/* Tab visibility: pause on leave, resume on return if previously playing */
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    if (tab.dataset.view === "logging") {
      if (logSeries.wasPlaying) {
        logSeries.wasPlaying = false;
        logSeries.paused = false;
        for (const s of logSeries.values()) s.flushBuffer();
        updatePlayButton();
        rebuildChart();
      }
    } else {
      if (logTimer && !logSeries.paused) {
        logSeries.wasPlaying = true;
        logSeries.paused = true;
        updatePlayButton();
      }
    }
  });
});

$("log-profile").addEventListener("change", () => {
  buildLogParams();
  saveSettings(); // persist the selected log profile (v0.7.0 workspace)
});

/* ---------------- vehicle info ---------------- */
let lastVehicleInfo = null;

async function doReadVehicle() {
  if (!connected) { log("Connect first."); return; }
  const body = $("info-body");
  body.innerHTML = "<p class='muted'>Reading…</p>";
  try {
    const info = await invoke("read_vehicle_info");
    lastVehicleInfo = info;
    renderVehicleInfo(info);
    setInfoActionsEnabled(true);
    window.dispatchEvent(new CustomEvent("beemuu:vehicle-info", { detail: info }));
  } catch (e) {
    body.innerHTML = `<p class='muted'>Read failed: ${escapeHtml(String(e))}</p>`;
  }
}

async function doExportSnapshot() {
  if (!connected && !sessionReplay) { log("Connect first or load a session."); return; }
  try {
    setStatus("Exporting session snapshot…");
    const raw = await invoke("export_session");
    let json = raw;
    try {
      const snapshot = JSON.parse(raw);
      snapshot.garage_vehicle_id = activeGarageVehicleId();
      json = JSON.stringify(snapshot, null, 2);
    } catch (_) { /* preserve legacy/non-JSON exports unchanged */ }
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const path = await invoke("export_text", { filename: `beeemuu-session-${stamp}.json`, content: json });
    log("Snapshot saved: " + path);
    setStatus(sessionReplay ? "Session replay (offline)" : "Connected");
  } catch (e) {
    log("Snapshot export failed: " + e);
    setStatus(sessionReplay ? "Session replay (offline)" : "Connected");
  }
}

/* ---------------- diagnostic story mode ---------------- */

let lastSnapshotForStory = null;

async function doGenerateStory() {
  await generateStoryFromCurrent();
}

$("btn-story-from-snapshot").addEventListener("click", async () => {
  if (!lastSnapshotForStory) { log("Load a snapshot first."); return; }
  await generateStory(lastSnapshotForStory);
});

async function generateStoryFromCurrent() {
  if (!connected && !sessionReplay) { log("Connect first or load a session."); return; }
  try {
    setStatus("Generating diagnostic story…");
    const json = await invoke("export_session");
    const snapshot = JSON.parse(json);
    await generateStory(snapshot);
    setStatus(sessionReplay ? "Session replay (offline)" : "Connected");
  } catch (e) {
    log("Story generation failed: " + e);
    setStatus(sessionReplay ? "Session replay (offline)" : "Connected");
  }
}

async function generateStory(snapshot) {
  try {
    const story = await invoke("generate_story", { snapshot });
    renderStory(story);
  } catch (e) {
    log("Story generation failed: " + e);
  }
}

function renderStory(story) {
  const modal = document.createElement("div");
  modal.className = "modal-overlay";
  modal.id = "story-modal";
  const sevClass = story.severity === "Critical" ? "story-sev-critical" : story.severity === "Warning" ? "story-sev-warning" : "story-sev-info";
  const sevLabel = story.severity === "Critical" ? "🔴 Critical" : story.severity === "Warning" ? "🟡 Warning" : "🔵 Info";
  modal.innerHTML = `
    <div class="modal story-modal">
      <div class="modal-head">${escapeHtml(story.title)}</div>
      <div class="modal-body">
        <div class="story-severity ${sevClass}">${sevLabel}</div>
        <p class="story-vehicle">${escapeHtml(story.vehicle_summary)}</p>
        <p class="story-summary">${escapeHtml(story.summary)}</p>
        <h4 class="story-section">Findings</h4>
        <div class="story-findings">
          ${story.findings.map(f => `
            <div class="story-finding">
              <div class="finding-header">
                <code class="finding-code">${escapeHtml(f.dtc_code)}</code>
                <span class="finding-text">${escapeHtml(f.dtc_text)}</span>
              </div>
              <div class="finding-context">${escapeHtml(f.context)}</div>
              ${f.engine_note ? `<div class="finding-note">${escapeHtml(f.engine_note)}</div>` : ''}
            </div>
          `).join('')}
        </div>
        <h4 class="story-section">Recommendations</h4>
        <ol class="story-recommendations">
          ${story.recommendations.map(r => `
            <li>
              <div class="rec-action">${escapeHtml(r.action)}</div>
              <div class="rec-meta">Difficulty: ${escapeHtml(r.diy_difficulty)}${r.estimated_cost ? ' · Estimated: ' + escapeHtml(r.estimated_cost) : ''}</div>
              <div class="rec-rationale">${escapeHtml(r.rationale)}</div>
            </li>
          `).join('')}
        </ol>
      </div>
      <div class="modal-actions">
        <button class="btn" id="story-copy-btn">Copy text</button>
        <button class="btn btn-primary" id="story-close-btn">Close</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  modal.querySelector("#story-copy-btn").addEventListener("click", copyStoryText);
  modal.querySelector("#story-close-btn").addEventListener("click", () => modal.remove());
  // Store raw text for copy
  modal.dataset.rawText = formatStoryPlain(story);
}

function formatStoryPlain(story) {
  let text = `${story.title}\n${story.vehicle_summary}\n\n${story.summary}\n\nFindings:\n`;
  for (const f of story.findings) {
    text += `  ${f.dtc_code} — ${f.dtc_text}\n`;
    text += `  ${f.context}\n`;
    if (f.engine_note) text += `  Note: ${f.engine_note}\n`;
    text += '\n';
  }
  text += '\nRecommendations:\n';
  for (const r of story.recommendations) {
    text += `  ${r.priority}. ${r.action} (${r.diy_difficulty})\n`;
    text += `     ${r.rationale}\n`;
    if (r.estimated_cost) text += `     Est: ${r.estimated_cost}\n`;
  }
  return text;
}

function copyStoryText() {
  const modal = document.getElementById('story-modal');
  if (!modal) return;
  const text = modal.dataset.rawText || '';
  navigator.clipboard.writeText(text).then(() => {
    log("Story copied to clipboard");
  }).catch(() => {
    log("Copy failed");
  });
}

/* ---------------- session snapshot export / import ---------------- */

// The Vehicle Info share menu drives these; no standalone buttons remain,
// so we toggle the menu items' disabled state instead of button.disabled.
function setInfoActionsEnabled(on) {
  document.querySelectorAll("#info-share-menu .share-item").forEach((el) => {
    if (el.dataset.action === "read") return; // Read is always available when connected
    el.disabled = !on;
  });
}

async function doPrintHealthReport() {
  if (!lastVehicleInfo || !window.beeemuuPrintReports) return;
  const api = window.beeemuuPrintReports;
  // Best-effort DTC history callout. If the history module isn't
  // available (pre-v0.12.0 builds, test harness) or the query fails,
  // the report is still generated with just the live fault table.
  let recurring = null;
  if (window.beeemuuDtcHistory && window.beeemuuRecurringDtc
      && Array.isArray(lastDtcs) && lastDtcs.length) {
    try {
      const summary = await window.beeemuuDtcHistory.queryDtcHistory(
        lastVehicleInfo.vin || null, null,
      );
      recurring = window.beeemuuRecurringDtc.computeCallout(lastDtcs, summary, Date.now());
    } catch (e) { /* history unavailable — omit section */ }
  }
  api.printHtml(document, api.buildHealthReport(lastVehicleInfo, modules, new Date(), recurring));
}

function showServiceHistoryEditor(vehicleInfo = lastVehicleInfo) {
  if (!vehicleInfo || !window.beeemuuPrintReports) return;
  const api = window.beeemuuPrintReports;
  const vin = vehicleInfo.vin || "";
  const dossierKey = vehicleInfo.dossierKey || vin;
  if (!dossierKey) return;
  const vehicleLabel = vehicleInfo.label || vin || "manual vehicle";
  const dossier = api.loadDossier(localStorage, dossierKey);
  const modal = document.createElement("div");
  modal.className = "modal-overlay";
  modal.id = "service-history-modal";
  modal.innerHTML = `<div class="modal service-history-modal"><div class="modal-head">Vehicle history & maintenance dossier</div><div class="modal-body dossier-editor">
    <p class="muted">Build a buyer-ready record stored locally for ${escapeHtml(vin ? `VIN ${vin}` : vehicleLabel)}. No VIN is required for a manual garage vehicle.</p>
    <h3>Vehicle & ownership</h3><div class="dossier-profile-grid">
      <label>Model<input data-profile="model" value="${escapeHtml(dossier.profile.model || "")}" placeholder="e.g. X5 35d"></label>
      <label>Chassis<input data-profile="chassis" value="${escapeHtml(dossier.profile.chassis || "")}" placeholder="e.g. E70"></label>
      <label>Ownership started<input type="date" data-profile="ownership_start" value="${escapeHtml(dossier.profile.ownership_start || "")}"></label>
      <label class="wide">Seller overview<textarea data-profile="seller_notes" placeholder="Condition, ownership story, notable care and upgrades">${escapeHtml(dossier.profile.seller_notes || "")}</textarea></label>
    </div>
    <div class="dossier-section-head"><h3>Completed maintenance & repairs</h3><button class="btn btn-small" id="dossier-add-work">+ Add work</button></div><div id="dossier-work-rows"></div>
    <div class="dossier-section-head"><h3>Upcoming maintenance</h3><button class="btn btn-small" id="dossier-add-upcoming">+ Add upcoming</button></div><div id="dossier-upcoming-rows"></div>
    <p class="muted">Printing tip: choose A4 and turn off browser headers and footers for the cleanest dossier.</p>
    </div><div class="modal-actions"><button class="btn" id="service-history-close">Close</button><button class="btn" id="dossier-save">Save</button><button class="btn" id="dossier-export-json">Export JSON</button><button class="btn" id="dossier-import-json">Import JSON</button><button class="btn" id="dossier-export-csv">Export CSV</button><button class="btn" id="dossier-import-csv">Import CSV</button><button class="btn btn-primary" id="service-history-print">Save & print dossier</button></div></div>`;
  document.body.appendChild(modal);
  const workRows = modal.querySelector("#dossier-work-rows");
  const upcomingRows = modal.querySelector("#dossier-upcoming-rows");
  const field = (name, value, placeholder = "", type = "text") => `<input type="${type}" data-field="${name}" value="${escapeHtml(value || "")}" placeholder="${placeholder}">`;
  const cbsOptions = (selected) => {
    const items = window.CbsPredict?.CBS_ITEMS || {};
    return `<select data-field="cbs_item" aria-label="CBS timeline item"><option value="">No CBS link</option>${Object.values(items).map(item => `<option value="${escapeHtml(item.id)}"${selected === item.id ? " selected" : ""}>${escapeHtml(item.label)}</option>`).join("")}</select>`;
  };
  const addWork = (entry = {}) => {
    const row = document.createElement("fieldset"); row.className = "dossier-entry";
    row.innerHTML = `<legend>Work record</legend><div class="dossier-entry-grid">${field("date", entry.date, "", "date")}${field("mileage_km", entry.mileage_km, "Mileage km", "number")}<select data-field="category">${["Maintenance", "Repair", "Upgrade", "Inspection", "Recall", "Bodywork", "Other"].map((v) => `<option${entry.category === v ? " selected" : ""}>${v}</option>`).join("")}</select>${cbsOptions(entry.cbs_item)}${field("work_performed", entry.work_performed, "Work performed")}${field("reason", entry.reason, "Reason / symptoms")}${field("provider", entry.provider, "Workshop / provider")}${field("parts", entry.parts, "Parts used")}${field("part_numbers", entry.part_numbers, "Part numbers")}${field("parts_cost", entry.parts_cost, "Parts cost", "number")}${field("labor_cost", entry.labor_cost, "Labor cost", "number")}${field("invoice_ref", entry.invoice_ref, "Invoice / receipt ref")}${field("warranty", entry.warranty, "Warranty")}</div><label class="dossier-diy"><input type="checkbox" data-field="diy"${entry.diy ? " checked" : ""}> Owner / DIY work</label><textarea data-field="notes" placeholder="Detailed notes">${escapeHtml(entry.notes || "")}</textarea><div class="dossier-attachments"><button class="btn btn-small dossier-attach" type="button">Attach receipt / invoice</button><ul class="dossier-attachment-list"></ul></div><button class="btn btn-small btn-danger dossier-remove" type="button">Remove record</button>`;
    row._attachments = Array.isArray(entry.attachments) ? entry.attachments.slice() : [];
    const renderAttachments = () => {
      const list = row.querySelector(".dossier-attachment-list");
      list.innerHTML = row._attachments.map((attachment, index) => `<li><span>${escapeHtml(attachment.name)} <small>(${escapeHtml(attachment.kind)})</small></span><button type="button" class="btn btn-small" data-remove-attachment="${index}">Remove</button></li>`).join("");
      list.querySelectorAll("[data-remove-attachment]").forEach((button) => button.addEventListener("click", () => { row._attachments.splice(Number(button.dataset.removeAttachment), 1); renderAttachments(); }));
    };
    renderAttachments();
    row.querySelector(".dossier-attach").addEventListener("click", async () => {
      try {
        const dialog = window.__TAURI__?.dialog;
        if (!dialog || typeof dialog.open !== "function") throw new Error("File picker is unavailable in this runtime.");
        const selected = await dialog.open({ multiple: true, filters: [{ name: "Receipts and invoices", extensions: ["pdf", "jpg", "jpeg", "png", "webp"] }] });
        const paths = selected == null ? [] : (Array.isArray(selected) ? selected : [selected]);
        row._attachments.push(...api.normalizeAttachments(paths));
        renderAttachments();
      } catch (e) { log("Receipt attachment failed: " + e); }
    });
    row.querySelector(".dossier-remove").addEventListener("click", () => row.remove()); workRows.appendChild(row);
  };
  const addUpcoming = (entry = {}) => {
    const row = document.createElement("fieldset"); row.className = "dossier-entry dossier-upcoming-entry";
    row.innerHTML = `<legend>Upcoming item</legend><div class="dossier-entry-grid"><select data-field="priority">${["High", "Medium", "Low"].map((v) => `<option${entry.priority === v ? " selected" : ""}>${v}</option>`).join("")}</select>${field("work", entry.work, "Planned work")}${field("due_date", entry.due_date, "", "date")}${field("due_mileage_km", entry.due_mileage_km, "Due mileage km", "number")}${field("estimated_cost", entry.estimated_cost, "Estimated cost", "number")}${field("notes", entry.notes, "Notes")}</div><p class="dossier-upcoming-status" role="status"></p><button class="btn btn-small btn-danger dossier-remove" type="button">Remove item</button>`;
    const updateStatus = () => {
      const values = {};
      row.querySelectorAll("[data-field]").forEach((input) => { values[input.dataset.field] = input.value; });
      const [state] = api.classifyUpcoming([values], { mileageKm: lastVehicleInfo?.mileage_km });
      const status = row.querySelector(".dossier-upcoming-status");
      status.dataset.status = state.status;
      status.textContent = state.reasons.length ? `${state.status === "soon" ? "Due soon" : state.status === "overdue" ? "Overdue" : "Scheduled"} · ${state.reasons.join(" · ")}` : "Scheduled · Add a due date or mileage to track this item.";
    };
    row.querySelectorAll("[data-field]").forEach((input) => input.addEventListener("input", updateStatus));
    row.querySelector(".dossier-remove").addEventListener("click", () => row.remove()); upcomingRows.appendChild(row); updateStatus();
  };
  dossier.work.forEach(addWork); dossier.upcoming.forEach(addUpcoming);
  if (!dossier.work.length) addWork();
  modal.querySelector("#dossier-add-work").addEventListener("click", () => addWork());
  modal.querySelector("#dossier-add-upcoming").addEventListener("click", () => addUpcoming());
  modal.querySelector("#service-history-close").addEventListener("click", () => modal.remove());
  const gather = () => {
    const collect = (row) => { const entry = {}; row.querySelectorAll("[data-field]").forEach((input) => { entry[input.dataset.field] = input.type === "checkbox" ? input.checked : input.value.trim(); }); if (Array.isArray(row._attachments)) entry.attachments = row._attachments.slice(); return entry; };
    const profile = {}; modal.querySelectorAll("[data-profile]").forEach((input) => { profile[input.dataset.profile] = input.value.trim(); });
    return { profile, work: Array.from(workRows.children).map(collect).filter((e) => e.work_performed || e.date), upcoming: Array.from(upcomingRows.children).map(collect).filter((e) => e.work || e.due_date) };
  };
  const save = () => { const value = gather(); api.saveDossier(localStorage, dossierKey, value); window.dispatchEvent(new CustomEvent("beemuu:dossier-saved", { detail: { dossierKey } })); return value; };
  modal.querySelector("#dossier-save").addEventListener("click", () => { try { save(); log("Vehicle dossier saved locally."); } catch (e) { log("Dossier save failed: " + e); } });

  // Export the dossier as JSON. Uses the same `export_text` Tauri command
  // the rest of the app uses for log / report exports. Falls back to
  // a download in non-Tauri runtimes (dev) so the feature still works
  // when previewing the frontend in a plain browser.
  modal.querySelector("#dossier-export-json").addEventListener("click", async () => {
    try {
      const value = save();
      const json = api.exportDossierJson(value);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const filename = `beeemuu-dossier-${vin || vehicleLabel.replace(/[^a-z0-9-]+/gi, "-")}-${stamp}.json`;
      try {
        const path = await invoke("export_text", { filename, content: json });
        log("Dossier exported: " + path);
      } catch (_) {
        // Plain browser fallback for dev previews.
        const blob = new Blob([json], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); a.remove();
        URL.revokeObjectURL(url);
        log("Dossier downloaded: " + filename);
      }
    } catch (e) { log("Dossier export failed: " + e); }
  });

  // Import a previously-exported dossier JSON file. Validates schema
  // and replaces the in-memory dossier; the user still has to press
  // Save (or Save & print) to persist to localStorage.
  modal.querySelector("#dossier-import-json").addEventListener("click", async () => {
    try {
      let text = null;
      if (window.__TAURI__ && window.__TAURI__.dialog && typeof window.__TAURI__.dialog.open === "function") {
        const dialog = window.__TAURI__.dialog;
        const selected = await dialog.open({ multiple: false, filters: [{ name: "Dossier JSON", extensions: ["json"] }] });
        if (!selected) return;
        const path = Array.isArray(selected) ? selected[0] : selected;
        text = await invoke("read_export_text", { filename: path.split(/[\\/]/).pop() });
      } else {
        const input = document.createElement("input");
        input.type = "file"; input.accept = "application/json,.json";
        input.addEventListener("change", () => {
          const file = input.files && input.files[0];
          if (!file) return;
          const reader = new FileReader();
          reader.onload = () => applyImported(reader.result);
  reader.readAsText(file);
});

/* ---------------- snapshot compare (v0.17.2) ---------------- */
function renderCompareResult(cmp) {
  const el = $("cmp-result");
  if (!el) return;
  const api = window.beeemuuSnapshotCompare;
  if (api && typeof api.renderCompareHtml === "function") {
    el.innerHTML = api.renderCompareHtml(cmp);
  } else {
    // fallback
    el.innerHTML = cmp ? `<pre>${JSON.stringify(cmp, null, 2).slice(0, 800)}</pre>` : "";
  }
}

$("btn-cmp-run").addEventListener("click", async () => {
  if (compareLeftName && compareRightName) {
    await runLibraryCompare();
    return;
  }
  const leftF = $("cmp-left").files[0];
  const rightF = $("cmp-right").files[0];
  if (!leftF || !rightF) { $("cmp-result").innerHTML = "<span class='muted'>Pick two JSON files or use library Left/Right.</span>"; return; }
  const read = (f) => new Promise(res => { const r = new FileReader(); r.onload = () => res(JSON.parse(r.result)); r.readAsText(f); });
  try {
    const [L, R] = await Promise.all([read(leftF), read(rightF)]);
    const cmpMod = window.beeemuuSnapshotCompare || (typeof require !== "undefined" ? require("./snapshot_compare.js") : null);
    const cmp = cmpMod && cmpMod.compareSnapshots ? cmpMod.compareSnapshots(L, R) : { freezeFrame: [], walk: [] };
    renderCompareResult(cmp);
  } catch (e) {
    $("cmp-result").innerHTML = `<span style="color:#c00">Compare failed: ${e.message || e}</span>`;
  }
});

$("btn-cmp-clear").addEventListener("click", () => {
  $("cmp-left").value = ""; $("cmp-right").value = ""; $("cmp-result").innerHTML = "";
  compareLeftName = null; compareRightName = null;
  const runBtn = $("btn-cmp-run"); if (runBtn) runBtn.textContent = "Compare";
});

        input.click();
        return; // applyImported will run via FileReader
      }
      if (text !== null) applyImported(text);
    } catch (e) { log("Dossier import failed: " + e); }

    function applyImported(raw) {
      try {
        const imported = api.importDossierJson(String(raw));
        // Replace the in-memory form values and re-render rows.
        Object.entries(imported.profile || {}).forEach(([k, v]) => {
          const el = modal.querySelector(`[data-profile="${k}"]`);
          if (el) el.value = v == null ? "" : String(v);
        });
        workRows.innerHTML = "";
        (imported.work || []).forEach(addWork);
        upcomingRows.innerHTML = "";
        (imported.upcoming || []).forEach(addUpcoming);
        if (!workRows.children.length) addWork();
        log("Dossier imported. Press Save to persist locally.");
      } catch (parseErr) { log("Dossier import failed: " + parseErr); }
    }
  });

  // Export the work entries as a CSV file (handy for spreadsheet use).
  modal.querySelector("#dossier-export-csv").addEventListener("click", async () => {
    try {
      const value = save();
      const csv = api.exportDossierCsv(value);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const filename = `beeemuu-dossier-${vin || vehicleLabel.replace(/[^a-z0-9-]+/gi, "-")}-${stamp}.csv`;
      try {
        const path = await invoke("export_text", { filename, content: csv });
        log("Dossier CSV exported: " + path);
      } catch (_) {
        const blob = new Blob([csv], { type: "text/csv" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); a.remove();
        URL.revokeObjectURL(url);
        log("Dossier CSV downloaded: " + filename);
      }
    } catch (e) { log("Dossier CSV export failed: " + e); }
  });

  // Import a dossier from a CSV file — the inverse of "Export CSV". Only the
  // work list is replaced: a CSV carries no profile and no upcoming items, so
  // those fields on screen are left exactly as they are.
  modal.querySelector("#dossier-import-csv").addEventListener("click", async () => {
    try {
      let text = null;
      if (window.__TAURI__ && window.__TAURI__.dialog && typeof window.__TAURI__.dialog.open === "function") {
        const dialog = window.__TAURI__.dialog;
        const selected = await dialog.open({ multiple: false, filters: [{ name: "Dossier CSV", extensions: ["csv"] }] });
        if (!selected) return;
        const path = Array.isArray(selected) ? selected[0] : selected;
        text = await invoke("read_export_text", { filename: path.split(/[\\/]/).pop() });
      } else {
        const input = document.createElement("input");
        input.type = "file"; input.accept = "text/csv,.csv";
        input.addEventListener("change", () => {
          const file = input.files && input.files[0];
          if (!file) return;
          const reader = new FileReader();
          reader.onload = () => applyImportedCsv(reader.result);
          reader.readAsText(file);
        });
        input.click();
        return; // applyImportedCsv runs via the FileReader callback
      }
      if (text !== null) applyImportedCsv(text);
    } catch (e) { log("Dossier CSV import failed: " + e); }

    function applyImportedCsv(raw) {
      try {
        const imported = api.importDossierCsv(String(raw));
        workRows.innerHTML = "";
        (imported.work || []).forEach(addWork);
        if (!workRows.children.length) addWork();
        const count = (imported.work || []).length;
        log(`Imported ${count} work ${count === 1 ? "entry" : "entries"} from CSV. Press Save to persist locally.`);
      } catch (parseErr) { log("Dossier CSV import failed: " + parseErr); }
    }
  });
  modal.querySelector("#service-history-print").addEventListener("click", () => { try { const value = save(); modal.remove(); api.printHtml(document, api.buildSalesDossierReport(vehicleInfo, value)); } catch (e) { log("Dossier save failed: " + e); } });
}

window.addEventListener("beemuu:open-service-dossier", event => showServiceHistoryEditor(event.detail));

async function doExportReport() {
  if (!lastVehicleInfo) return;
  const i = lastVehicleInfo;
  let txt = "BeeEmUu Vehicle Report\n" + "=".repeat(40) + "\n";
  txt += `Generated: ${new Date().toString()}\n\n`;
  txt += `VIN: ${i.vin || "unavailable"}\n`;
  if (i.decode) {
    txt += `WMI: ${i.decode.wmi}\nManufacturer: ${i.decode.manufacturer}\n`;
    txt += `Model year: ${i.decode.model_year || "unknown"}\nPlant: ${i.decode.plant}\nSerial: ${i.decode.serial}\n`;
  }
  txt += `Mileage: ${i.mileage_km != null ? i.mileage_km + " km" : "unavailable"}\n\n`;
  txt += "Modules:\n";
  for (const m of modules) {
    txt += `  [${m.present ? "x" : " "}] ${m.name} (0x${m.address.toString(16).toUpperCase().padStart(2, "0")}) - ${m.description}`;
    txt += m.present ? ` | faults: ${m.fault_count ?? 0}${m.ident ? " | " + m.ident : "\n"}` : "\n";
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  try {
    const path = await invoke("export_text", { filename: `beeemuu-vehicle-${stamp}.txt`, content: txt });
    log("Saved: " + path);
  } catch (e) {
    log("Export failed: " + e);
  }
}

function loadSnapshot(data) {
  sessionReplay = true;
  connected = false;
  lastLiveValues = [];
  setStatus("Session replay (offline)");
  $("status-conn").className = "status-dot on";
  $("vehicle-banner").innerHTML =
    `<span class="vehicle-label">${data.transport_name} &nbsp;·&nbsp; Session replay</span>`;
  $("btn-connect").textContent = "Disconnect";

  modules = data.modules.map((m) => ({
    address: m.address,
    name: m.name,
    description: m.description,
    ident: m.ident,
    present: m.present,
    fault_count: m.fault_count,
    dtcs: m.dtcs || [],
  }));
  renderTree();
  fillExplorerEcus();
  fillSecurityEcus();

  if (data.vehicle_info) {
    lastVehicleInfo = {
      vin: data.vehicle_info.vin,
      decode: data.vehicle_info.decode,
      mileage_km: data.vehicle_info.mileage_km,
      suggested_profile: data.vehicle_info.suggested_profile,
    };
    renderVehicleInfo(lastVehicleInfo);
    // Snapshot loaded from file: re-export allowed, but not overwrite the source.
    setInfoActionsEnabled(true);
    const snapItem = document.querySelector('#info-share-menu .share-item[data-action="snapshot"]');
    if (snapItem) snapItem.disabled = true;
  }

  if (data.traffic) {
    lastTraffic = data.traffic;
    refreshTraffic();
  }

  // v0.21: full log restore from snapshot (tags, bookmarks, series) for interoperability
  const logData = data.log || data.logging || (data.session && data.session.log);
  if (logData) {
    try {
      logSeries.clear();
      logStart = logData.startTime || Date.now();
      activeLogSessionTag = normalizeSessionTag(logData.sessionTag);
      $("log-session-tag").value = activeLogSessionTag;
      logSeries.markers = Array.isArray(logData.markers) ? logData.markers : [];
      if (Array.isArray(logData.series)) {
        for (const s of logData.series) {
          const series = new LogSeries(s.label, s.unit, s.color || "#888", !!s.enabled);
          if (Array.isArray(s.data)) for (const p of s.data) series.push(p);
          logSeries.set(s.id, series);
        }
      }
      logSeries.paused = true;
      logSeries.scrubTime = logSeries.totalDuration || 0;
      $("btn-log-bookmark").disabled = logSeries.totalDuration === 0;
      $("btn-log-clear-markers").disabled = logSeries.markers.length === 0;
      // rebuild log params UI if visible
      const el = $("log-params");
      if (el) {
        el.innerHTML = "";
        for (const [id, s] of logSeries) {
          const row = document.createElement("label");
          row.className = "log-param";
          row.innerHTML = `<input type="checkbox" ${s.enabled ? "checked" : ""} data-id="${id}" />` +
            `<span class="swatch" style="background:${escapeHtml(s.color)}"></span>` +
            `<span>${escapeHtml(s.label)} (${escapeHtml(s.unit)})</span>`;
          row.querySelector("input").addEventListener("change", (e) => { s.enabled = e.target.checked; rebuildChart(); });
          el.appendChild(row);
        }
      }
      if (logChart) {
        logChart.options.plugins.markerLines.markers = logSeries.markers;
        logChart.update("none");
      }
      updateScrubber();
      renderMarkerList();
    } catch (e) { /* best effort */ }
  }

  if (data.vehicle_info?.suggested_profile) {
    const liveSel = $("live-profile");
    const logSel = $("log-profile");
    const exists = Array.from(liveSel.options).some((o) => o.value === data.vehicle_info.suggested_profile);
    if (exists) {
      liveSel.value = data.vehicle_info.suggested_profile;
      logSel.value = data.vehicle_info.suggested_profile;
      liveSel.dispatchEvent(new Event("change"));
    }
  }

  log("Loaded session snapshot.");
  // A snapshot changes every input the v3 panels read — log series, modules,
  // DTCs, and the replay flag — so notify once at the end rather than at each
  // assignment.
  window.beeemuuV3._notify();
}

$("session-load-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const data = await invoke("import_session", { content: reader.result });
      lastSnapshotForStory = data;
      $("btn-story-from-snapshot").disabled = false;
      loadSnapshot(data);
    } catch (err) {
      log("Failed to load session: " + err);
    }
    e.target.value = "";
  };
  reader.readAsText(file);
});

$("btn-session-load").addEventListener("click", () => {
  $("session-load-file").click();
});

function renderVehicleInfo(info) {
  const rows = [];
  rows.push(["VIN", info.vin || "unavailable"]);
  if (info.decode) {
    rows.push(["__section", "Decoded"]);
    rows.push(["WMI", info.decode.wmi]);
    rows.push(["Manufacturer", info.decode.manufacturer]);
    rows.push(["Model year", info.decode.model_year || "unknown"]);
    rows.push(["Assembly plant", info.decode.plant]);
    rows.push(["Serial", info.decode.serial]);
  }
  rows.push(["__section", "Readouts"]);
  rows.push(["Mileage", info.mileage_km != null ? `${info.mileage_km.toLocaleString()} km` : "unavailable"]);
  rows.push(["Suggested profile", info.suggested_profile || "none ( Generic OBD-II works on any 2007+)"]);
  const modCount = modules.filter((m) => m.present).length;
  rows.push(["Modules found", modCount ? String(modCount) : "run a vehicle test"]);

  let html = "<div class='info-grid'>";
  for (const [k, v] of rows) {
    if (k === "__section") { html += `</div><div class='info-section'>${escapeHtml(v)}</div><div class='info-grid'>`; continue; }
    html += `<div class='info-key'>${escapeHtml(k)}</div><div class='info-val'>${escapeHtml(v)}</div>`;
  }
  html += "</div>";
  $("info-body").innerHTML = html;
}

/* ---------------- session + security ---------------- */
function fillSecurityEcus() {
  const sel = $("sec-address");
  sel.innerHTML = "";
  const list = modules.filter((m) => m.present);
  const src = list.length ? list : [{ address: 0x12, name: "DME" }];
  for (const m of src) {
    const o = document.createElement("option");
    o.value = m.address;
    o.textContent = `${m.name} (0x${m.address.toString(16).toUpperCase().padStart(2, "0")})`;
    sel.appendChild(o);
  }
}

function clearSecCountdown() {
  if (secCountdown) {
    clearInterval(secCountdown);
    secCountdown = null;
  }
}

function startSecCountdown(seconds) {
  clearSecCountdown();
  const btn = $("btn-unlock");
  const msg = $("sec-message");
  btn.disabled = true;
  let remaining = seconds;
  msg.textContent = `Retry in ${remaining}s…`;
  msg.className = "sec-message nrc-countdown";
  secCountdown = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      clearSecCountdown();
      btn.disabled = false;
      msg.textContent = "";
      msg.className = "sec-message";
    } else {
      msg.textContent = `Retry in ${remaining}s…`;
    }
  }, 1000);
}

$("btn-set-session").addEventListener("click", async () => {
  if (!connected) { log("Connect first."); return; }
  const address = parseInt($("sec-address").value, 10);
  const session = parseInt($("sec-session").value, 10);
  clearSecCountdown();
  setSecStatus(false, address);
  try {
    await invoke("set_session", { address, session });
    log(`Session 0x${session.toString(16).padStart(2, "0")} set`);
  } catch (e) {
    log("Session failed: " + e);
  }
});

$("btn-unlock").addEventListener("click", async () => {
  if (!connected) { log("Connect first."); return; }
  const address = parseInt($("sec-address").value, 10);
  clearSecCountdown();
  const msg = $("sec-message");
  msg.textContent = "";
  msg.className = "sec-message";
  try {
    const res = await invoke("security_access", { address, level: 1 });
    if (res.granted) {
      setSecStatus(true, address);
      log("Security access granted");
    } else if (res.already_unlocked) {
      setSecStatus(true, address);
      log("Already unlocked");
    } else if (res.nrc === 0x37) {
      setSecStatus(false, address);
      startSecCountdown(10);
      log("Unlock failed: " + res.message);
    } else if (res.nrc === 0x36) {
      setSecStatus(false, address);
      msg.textContent = "Exceeded attempts — module locked. Wait before retrying.";
      msg.className = "sec-message nrc-error";
      $("btn-unlock").disabled = true;
      log("Unlock failed: " + res.message);
    } else if (res.nrc === 0x35) {
      setSecStatus(false, address);
      msg.textContent = "Invalid key — check your algorithm registration.";
      msg.className = "sec-message nrc-error";
      log("Unlock failed: " + res.message);
    } else {
      setSecStatus(false, address);
      msg.textContent = res.message;
      msg.className = "sec-message nrc-error";
      log("Unlock failed: " + res.message);
    }
  } catch (e) {
    setSecStatus(false, address);
    msg.textContent = String(e);
    msg.className = "sec-message nrc-error";
    log("Unlock failed: " + e);
  }
});

function setSecStatus(unlocked, address) {
  const el = $("sec-status");
  el.textContent = unlocked ? "Unlocked" : "Locked";
  el.className = "sec-status" + (unlocked ? " unlocked" : "");
  if (address != null) {
    unlockStates.set(address, unlocked);
    renderTree();
  }
}

$("sec-address").addEventListener("change", () => {
  clearSecCountdown();
  const msg = $("sec-message");
  msg.textContent = "";
  msg.className = "sec-message";
  $("btn-unlock").disabled = false;
  const address = parseInt($("sec-address").value, 10);
  const unlocked = unlockStates.get(address) ?? false;
  setSecStatus(unlocked, address);
});

/* ---------------- diagnostics: self-test ---------------- */
$("btn-selftest").addEventListener("click", async () => {
  if (!connected) { log("Connect first."); return; }
  const body = $("selftest-body");
  body.innerHTML = "<p class='muted'>Running…</p>";
  try {
    const steps = await invoke("connection_test");
    body.innerHTML = "";
    for (const s of steps) {
      const row = document.createElement("div");
      row.className = "selftest-step " + (s.ok ? "ok" : "fail");
      row.innerHTML =
        `<span class="st-icon">${s.ok ? "✓" : "✗"}</span>` +
        `<span class="st-name">${escapeHtml(s.name)}</span>` +
        `<span class="st-detail">${escapeHtml(s.detail)}</span>` +
        `<span class="st-ms">${s.ms} ms</span>`;
      body.appendChild(row);
    }
  } catch (e) {
    body.innerHTML = `<p class='muted'>Test failed: ${escapeHtml(String(e))}</p>`;
  }
});

/* ---------------- diagnostics: community data ---------------- */
async function loadCommunityReport() {
  try {
    const r = await invoke("community_report");
    const el = $("community-body");
    const dir = r.dir ? `<code>${escapeHtml(r.dir)}</code>` : "not found (built-ins only)";
    let html =
      `<div class="cd-row"><span>Source folder</span><span>${dir}</span></div>` +
      `<div class="cd-row"><span>Fault texts</span><span>${r.dtc_texts}</span></div>` +
      `<div class="cd-row"><span>Profiles</span><span>${r.profiles}</span></div>` +
      `<div class="cd-row"><span>Freeze schemas</span><span>${r.freeze_schemas}</span></div>`;
    for (const w of r.warnings) html += `<div class="cd-warn">⚠ ${escapeHtml(w)}</div>`;
    el.innerHTML = html;
  } catch (e) {
    $("community-body").innerHTML = `<p class='muted'>${escapeHtml(String(e))}</p>`;
  }
}

/* ---------------- diagnostics: share profiles ---------------- */
async function fillShareProfiles() {
  const profiles = await invoke("list_profiles");
  const sel = $("share-profile");
  sel.innerHTML = "";
  for (const p of profiles) {
    const o = document.createElement("option");
    o.value = p.id;
    o.textContent = p.label;
    sel.appendChild(o);
  }
}

$("btn-export-profile").addEventListener("click", async () => {
  const id = $("share-profile").value;
  if (!id) return;
  try {
    const toml = await invoke("export_profile", { id });
    const path = await invoke("export_text", { filename: `${id}.toml`, content: toml });
    log("Exported profile to: " + path);
  } catch (e) {
    log("Export failed: " + e);
  }
});

$("import-file").addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => { $("import-text").value = reader.result; };
  reader.readAsText(file);
});

$("btn-import-profile").addEventListener("click", async () => {
  const content = $("import-text").value.trim();
  if (!content) { log("Paste or choose a profile TOML first."); return; }
  try {
    const labels = await invoke("import_profiles", { content });
    log(`Imported: ${labels.join(", ")}`);
    // refresh every profile dropdown so the new profile is selectable
    await Promise.all([loadProfiles(), loadLogProfiles(), fillShareProfiles()]);
    $("import-text").value = "";
    $("import-file").value = "";
  } catch (e) {
    log("Import failed: " + e);
  }
});

/* ---------------- diagnostics: traffic log ---------------- */
let trafficAuto = null;
let lastTraffic = [];

async function refreshTraffic() {
  try {
    const rows = await invoke("get_traffic");
    lastTraffic = rows;
    const tbody = $("traffic-rows");
    if (!rows.length) {
      tbody.innerHTML = "<tr><td colspan='6' class='muted'>No traffic yet.</td></tr>";
      return;
    }
    // newest last; show most recent 300 to keep the DOM light
    const recent = rows.slice(-300);
    tbody.innerHTML = "";
    for (const e of recent) {
      const tr = document.createElement("tr");
      if (!e.ok) tr.className = "err";
      const resp = e.ok ? e.response : `NRC/err: ${e.detail}`;
      tr.innerHTML =
        `<td>${e.seq}</td><td>${e.t_ms}</td>` +
        `<td>0x${e.target.toString(16).toUpperCase().padStart(2, "0")}</td>` +
        `<td>${e.request}</td><td class="tr-resp">${resp}</td><td>${e.dur_ms}</td>`;
      tbody.appendChild(tr);
    }
    $("traffic-rows").parentElement.parentElement.scrollTop = 1e9;
  } catch (e) {
    log("Traffic: " + e);
  }
}

$("btn-traffic-refresh").addEventListener("click", refreshTraffic);
$("traffic-auto").addEventListener("change", (e) => {
  if (e.target.checked) {
    if (!trafficAuto) trafficAuto = setInterval(refreshTraffic, 1000);
  } else {
    clearInterval(trafficAuto);
    trafficAuto = null;
  }
  saveSettings();
});
// v0.12.0 Fault Memory: persist the opt-in recording toggle and
// surface a one-line explainer in the status log the first time it's
// enabled, so users see what just got created in their home directory.
$("record-dtc-history").addEventListener("change", (e) => {
  saveSettings();
  if (e.target.checked) {
    log("DTC history recording ON — reads are logged to ~/beeemuu-exports/dtc-history.jsonl. Clear via Settings.");
  }
});
$("btn-traffic-clear").addEventListener("click", async () => {
  await invoke("clear_traffic");
  refreshTraffic();
});
$("btn-traffic-export").addEventListener("click", async () => {
  if (!lastTraffic.length) { log("Nothing to export."); return; }
  let txt = "seq\tt_ms\tECU\trequest\tresponse\tok\tdur_ms\tdetail\n";
  for (const e of lastTraffic) {
    const ecu = "0x" + e.target.toString(16).toUpperCase().padStart(2, "0");
    txt += `${e.seq}\t${e.t_ms}\t${ecu}\t${e.request}\t${e.response}\t${e.ok}\t${e.dur_ms}\t${e.detail}\n`;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  try {
    const path = await invoke("export_text", { filename: `beeemuu-traffic-${stamp}.tsv`, content: txt });
    log("Saved: " + path);
  } catch (e) {
    log("Export failed: " + e);
  }
});
if ($("btn-traffic-replay-export") && window.BeemuuReplayBundle) {
  $("btn-traffic-replay-export").addEventListener("click", async () => {
    if (!lastTraffic.length) { log("Nothing to export."); return; }
    const bundle = window.BeemuuReplayBundle.buildReplayBundle({
      entries: lastTraffic,
      vehicle: lastVehicleInfo ? { vin: lastVehicleInfo.vin || undefined, chassis: (lastVehicleInfo.decode && lastVehicleInfo.decode.series) || "BMW" } : null,
      redactVin: true,
    });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    try {
      const path = await invoke("export_text", {
        filename: `beeemuu-replay-${stamp}.json`,
        content: JSON.stringify(bundle, null, 2),
      });
      log("Saved replay bundle (VIN redacted): " + path);
    } catch (e) {
      log("Replay export failed: " + e);
    }
  });
}

/* ---------------- about / first-run modal ---------------- */
function showModal() { $("modal-overlay").classList.remove("hidden"); }
function hideModal() { $("modal-overlay").classList.add("hidden"); }
$("btn-about").addEventListener("click", showModal);
$("modal-accept").addEventListener("click", () => {
  try { localStorage.setItem("beeemuu_accepted", "1"); } catch (_) {}
  hideModal();
});
(function firstRunCheck() {
  let accepted = false;
  try { accepted = localStorage.getItem("beeemuu_accepted") === "1"; } catch (_) {}
  if (!accepted) showModal();
})();

/* ---------------- tab activation hooks ---------------- */
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    if (tab.dataset.view === "logging") buildLogParams();
    if (tab.dataset.view === "diagnostics") { loadCommunityReport(); refreshTraffic(); fillShareProfiles(); }
    if (tab.dataset.view === "snapshots") refreshSnapshots();
  });
});

/************* i18n *************/
(function i18nInit() {
  const api = window.beeemuuI18n;
  if (!api) return;
  const sel = $("lang-select");
  const btn = $("btn-lang-toggle");
  function syncBtn(lang) {
    if (!btn) return;
    btn.textContent = lang === "bg" ? "БГ" : lang.toUpperCase();
  }
  const lang = api.init(document);
  syncBtn(lang);
  if (sel) {
    sel.value = lang;
    sel.addEventListener("change", (e) => {
      const next = api.setLang(e.target.value);
      syncBtn(next);
      api.apply(document);
    });
  }
  if (btn) {
    btn.addEventListener("click", () => {
      const next = api.getLang() === "bg" ? "en" : "bg";
      api.setLang(next);
      if (sel) sel.value = next;
      syncBtn(next);
      api.apply(document);
    });
  }
})();
/************* end i18n *************/

/* ---------------- init ---------------- */
(async function init() {
  // v0.7.0 — the workspace file is the single persistence system. Load
  // it before anything else and apply the saved theme first, so the UI
  // settles into the right palette before other work. Caveat: the static
  // shell still paints in the light :root palette until this async file
  // read resolves — an inline boot script is impossible under the CSP
  // (script-src 'self'), so a brief first-paint flash is accepted.
  workspaceState = (await loadWorkspace()) || {};
  applyTheme(
    workspaceState.theme
      ? workspaceState.theme === "dark"
      : window.matchMedia("(prefers-color-scheme: dark)").matches
  );
  loadServiceFunctions();
  refreshFrmCodingCard();
  await loadProfiles();
  await loadLogProfiles();
  fillExplorerEcus();
  fillSecurityEcus();
  setStatus("Disconnected");
  await loadSettings();
  applyMode($("app-mode").value);
  restoreActiveTab();
  renderFirstScanGuide();
  // Persist now: a first-boot legacy migration lands on disk immediately,
  // and every later change re-saves through the debounce.
  saveSettings();
  setInfoActionsEnabled(false); // nothing read yet
})();

async function loadLogProfiles() {
  const profiles = await invoke("list_profiles");
  const sel = $("log-profile");
  sel.innerHTML = "";
  for (const p of profiles) {
    const o = document.createElement("option");
    o.value = p.id;
    o.textContent = p.label;
    sel.appendChild(o);
  }
}

/* ---------------- snapshot library ---------------- */

async function refreshSnapshots() {
  const list = $("snapshot-list");
  list.innerHTML = "<div class='snapshot-card'><div class='snapshot-meta'>Scanning exports folder…</div></div>";
  try {
    const files = await invoke("list_exports");
    renderSnapshots(files);
  } catch (e) {
    list.innerHTML = `<div class='snapshot-card'><div class='snapshot-meta'>Failed to read exports: ${escapeHtml(String(e))}</div></div>`;
  }
}

function renderSnapshots(files) {
  const list = $("snapshot-list");
  if (!files.length) {
    list.innerHTML = `<div class='snapshot-card'><div class='snapshot-meta'>No snapshots yet. Connect to a vehicle and click "Export full snapshot" in Vehicle Info to create one.</div></div>`;
    return;
  }
  list.innerHTML = "";
  for (const f of files) {
    const dt = new Date(f.modified_secs * 1000);
    const dateStr = dt.toLocaleString();
    const sizeStr = f.size_bytes < 1024 ? `${f.size_bytes} B` : f.size_bytes < 1048576 ? `${(f.size_bytes / 1024).toFixed(1)} KB` : `${(f.size_bytes / 1048576).toFixed(1)} MB`;
    const card = document.createElement("div");
    card.className = "snapshot-card";
    card.setAttribute("role", "listitem");
    card.setAttribute("aria-label", `Snapshot ${f.name}`);
    card.innerHTML =
      `<div class="snapshot-title">${escapeHtml(f.name)}</div>` +
      `<div class="snapshot-meta">${dateStr} · ${sizeStr}</div>` +
      `<div class="snapshot-actions">` +
        `<button class="btn btn-small" data-action="open" data-name="${escapeHtml(f.name)}" aria-label="Open snapshot ${escapeHtml(f.name)}">Open</button>` +
        `<button class="btn btn-small" data-action="left" data-name="${escapeHtml(f.name)}" aria-label="Select ${escapeHtml(f.name)} as left for compare">Left</button>` +
        `<button class="btn btn-small" data-action="right" data-name="${escapeHtml(f.name)}" aria-label="Select ${escapeHtml(f.name)} as right for compare">Right</button>` +
      `</div>`;
    card.querySelector('[data-action="open"]').addEventListener("click", () => loadSnapshotFromFile(f.name));
    card.querySelector('[data-action="left"]').addEventListener("click", () => setCompareFile(f.name, 'left'));
    card.querySelector('[data-action="right"]').addEventListener("click", () => setCompareFile(f.name, 'right'));
    list.appendChild(card);
  }
}

let compareLeftName = null;
let compareRightName = null;

async function setCompareFile(name, side) {
  if (side === 'left') compareLeftName = name;
  else compareRightName = name;
  const leftBtn = $("btn-cmp-run");
  if (leftBtn) leftBtn.textContent = (compareLeftName && compareRightName) ? "Compare selected" : "Compare";
  if (compareLeftName && compareRightName) {
    await runLibraryCompare();
  }
}

async function runLibraryCompare() {
  if (!compareLeftName || !compareRightName) return;
  try {
    setStatus("Loading for compare…");
    const leftData = await invoke("import_session_file", { name: compareLeftName });
    const rightData = await invoke("import_session_file", { name: compareRightName });
    const cmpMod = window.beeemuuSnapshotCompare;
    const cmp = cmpMod && cmpMod.compareSnapshots ? cmpMod.compareSnapshots(leftData, rightData) : null;
    const resultEl = $("cmp-result");
    if (resultEl && cmpMod && cmpMod.renderCompareHtml) {
      resultEl.innerHTML = cmpMod.renderCompareHtml(cmp);
    } else if (resultEl) {
      resultEl.innerHTML = `<pre>${escapeHtml(JSON.stringify(cmp, null, 2).slice(0, 600))}</pre>`;
    }
    log(`Compared ${compareLeftName} vs ${compareRightName}`);
  } catch (e) {
    log("Compare failed: " + e);
  } finally {
    setStatus("Session replay (offline)");
  }
}

async function loadSnapshotFromFile(name) {
  try {
    setStatus("Loading snapshot…");
    const data = await invoke("import_session_file", { name });
    lastSnapshotForStory = data;
    $("btn-story-from-snapshot").disabled = false;
    loadSnapshot(data);
    log("Loaded snapshot: " + name);
    setStatus("Session replay (offline)");
    // Switch to the vehicle-info tab so the user sees the loaded data
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    const infoTab = document.querySelector('.tab[data-view="info"]');
    if (infoTab) {
      infoTab.classList.add("active");
      $("view-info").classList.add("active");
    }
  } catch (e) {
    log("Failed to load snapshot: " + e);
    setStatus("Disconnected");
  }
}

$("btn-snapshot-refresh").addEventListener("click", refreshSnapshots);

$("btn-snapshot-load-file").addEventListener("click", () => {
  $("snapshot-load-file").click();
});

$("snapshot-load-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const data = await invoke("import_session", { content: reader.result });
      loadSnapshot(data);
      log("Loaded snapshot from file: " + file.name);
    } catch (err) {
      log("Failed to load session: " + err);
    }
    e.target.value = "";
  };
  reader.readAsText(file);
});

function refreshServiceBaySummary() {
  const body = $("service-bay-body");
  if (!body || !window.BeemuuServiceBay) return;
  let cbsItems = [];
  try {
    const raw = localStorage.getItem("beeemuu.cbs.v1");
    if (raw && window.CbsPredict && typeof window.CbsPredict.predictAll === "function") {
      const parsed = JSON.parse(raw);
      cbsItems = window.CbsPredict.predictAll(
        parsed.values || {},
        parsed.snapshots || [],
        parsed.driving || "mixed"
      ) || [];
    }
  } catch (_) {}
  const dtcs = Array.isArray(lastDtcs) ? lastDtcs : [];
  const recurringCallouts = Array.isArray(lastRecurringCallouts) ? lastRecurringCallouts : [];
  const summary = window.BeemuuServiceBay.buildServiceBaySummary({
    cbsItems,
    dtcs,
    recurringCallouts,
    modules,
    address: selectedAddress,
  });
  window.BeemuuServiceBay.renderServiceBaySummary(body, summary);
}

if ($("service-bay-refresh") && window.BeemuuServiceBay) {
  $("service-bay-refresh").addEventListener("click", refreshServiceBaySummary);
  window.addEventListener("beemuu:fault-read", refreshServiceBaySummary);
  if ($("cbs-update")) $("cbs-update").addEventListener("click", refreshServiceBaySummary);
  if ($("cbs-snapshot")) $("cbs-snapshot").addEventListener("click", refreshServiceBaySummary);
}

async function refreshReplayInspector() {
  const el = $("replay-step-text");
  if (!el || !window.BeemuuReplayUi) return;
  try {
    const status = await invoke("replay_status");
    el.textContent = window.BeemuuReplayUi.formatReplayStatus(status);
  } catch (e) {
    el.textContent = "Replay status unavailable: " + e;
  }
}

async function stepReplay(delta) {
  const el = $("replay-step-text");
  if (!el || !window.BeemuuReplayUi) return;
  try {
    const status = await invoke("replay_step", { delta });
    el.textContent = window.BeemuuReplayUi.formatReplayStatus(status);
  } catch (e) {
    el.textContent = "Replay step failed: " + e;
  }
}

if ($("btn-replay-load") && $("replay-file-input")) {
  $("btn-replay-load").addEventListener("click", () => $("replay-file-input").click());
  $("replay-file-input").addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file || !window.BeemuuReplayUi) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        loadedReplayConfig = window.BeemuuReplayUi.parseReplayInput(String(reader.result || ""));
        if ($("replay-file-label")) {
          $("replay-file-label").textContent = `${file.name} (${loadedReplayConfig.entries.length} entries)`;
        }
        setStatus(`Loaded replay file ${file.name} (${loadedReplayConfig.entries.length} entries)`);
      } catch (err) {
        loadedReplayConfig = null;
        if ($("replay-file-label")) $("replay-file-label").textContent = "Invalid replay file";
        setStatus("Replay load failed: " + err.message);
      }
      e.target.value = "";
    };
    reader.readAsText(file);
  });
}

if ($("replay-prev")) $("replay-prev").addEventListener("click", () => stepReplay(-1));
if ($("replay-next")) $("replay-next").addEventListener("click", () => stepReplay(1));
if ($("replay-reset")) $("replay-reset").addEventListener("click", () => stepReplay(0));

if ($("plugin-audit-refresh") && window.BeemuuPluginAudit) {
  $("plugin-audit-refresh").addEventListener("click", () => {
    const body = $("plugin-audit-body");
    if (!body) return;
    let installed = [];
    try {
      const raw = localStorage.getItem("beeemuu.plugins.marketplace.v1");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) installed = parsed;
      }
    } catch (_) {}
    const report = window.BeemuuPluginAudit.summarizePluginAudit({ installed, auditEvents: [] });
    window.BeemuuPluginAudit.renderPluginAudit(body, report);
  });
}
