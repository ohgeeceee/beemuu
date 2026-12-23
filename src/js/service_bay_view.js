"use strict";

// Read-only Service-Bay Interpretation View (v6.2.0 Phase 3).
//
// Correlates three existing read-only signals without performing any ECU writes
// or service resets:
//   1. Predictive CBS maintenance state (overdue / due_soon / ok / unknown)
//   2. Active DTCs + recurring fault history callouts
//   3. Freeze-frame context per DTC (via walk_freeze_lookup semantics)
//
// Dual export: CommonJS (`require`) and browser (`window.BeemuuServiceBay`).

const DUE_SOON_KM = 2500;
const DUE_SOON_MONTHS = 2;

const STATUS_RANK = {
  overdue: 0,
  due_soon: 1,
  ok: 2,
  unknown: 3,
};

function classifyMaintenanceItem(item) {
  if (!item || typeof item !== "object") return "unknown";
  if (typeof item.remaining_km === "number" && Number.isFinite(item.remaining_km)) {
    if (item.remaining_km <= 0) return "overdue";
    if (item.remaining_km <= DUE_SOON_KM) return "due_soon";
    return "ok";
  }
  if (typeof item.remaining_months === "number" && Number.isFinite(item.remaining_months)) {
    if (item.remaining_months <= 0) return "overdue";
    if (item.remaining_months <= DUE_SOON_MONTHS) return "due_soon";
    return "ok";
  }
  return "unknown";
}

function normalizeFreezePairs(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const f of raw) {
    if (!f || typeof f !== "object") continue;
    const label = f.label != null ? String(f.label) : (f.name != null ? String(f.name) : "");
    const value = f.value != null ? String(f.value) : "";
    if (!label && !value) continue;
    out.push({ label, value });
  }
  return out;
}

function lookupFreezeForCode(dtcs, modules, address, code) {
  const want = String(code || "").toUpperCase();
  if (!want) return [];
  if (Array.isArray(dtcs)) {
    const hit = dtcs.find((d) => d && String(d.code).toUpperCase() === want);
    const pairs = normalizeFreezePairs(hit && hit.freeze_frame);
    if (pairs.length) return pairs;
  }
  if (Array.isArray(modules) && address != null) {
    const mod = modules.find((m) => m && (m.address === address || String(m.address) === String(address)));
    const mDtcs = mod && Array.isArray(mod.dtcs) ? mod.dtcs : [];
    const hit = mDtcs.find((d) => d && String(d.code).toUpperCase() === want);
    return normalizeFreezePairs(hit && hit.freeze_frame);
  }
  return [];
}

function buildServiceBaySummary({ cbsItems, dtcs, recurringCallouts, modules, address } = {}) {
  const limitations = [];
  const rawCbs = Array.isArray(cbsItems) ? cbsItems : [];
  const rawDtcs = Array.isArray(dtcs) ? dtcs : [];
  const calloutList = Array.isArray(recurringCallouts) ? recurringCallouts : [];

  if (rawCbs.length === 0) {
    limitations.push("No CBS maintenance readings recorded.");
  }
  if (rawDtcs.length === 0) {
    limitations.push("No fault scan results attached.");
  }

  const maintenance = rawCbs
    .filter((item) => item && typeof item === "object")
    .map((item) => {
      const status = classifyMaintenanceItem(item);
      return {
        id: String(item.id || "item"),
        label: String(item.label || item.id || "Service item"),
        status,
        remaining_km: typeof item.remaining_km === "number" ? item.remaining_km : null,
        remaining_months: typeof item.remaining_months === "number" ? item.remaining_months : null,
      };
    })
    .sort((a, b) => (STATUS_RANK[a.status] ?? 3) - (STATUS_RANK[b.status] ?? 3));

  const calloutByCode = new Map();
  for (const c of calloutList) {
    if (c && c.code) calloutByCode.set(String(c.code).toUpperCase(), c);
  }

  const faults = rawDtcs
    .filter((d) => d && d.code)
    .map((d) => {
      const code = String(d.code).toUpperCase();
      const recurring = calloutByCode.get(code) || null;
      const freezeFrame = lookupFreezeForCode(rawDtcs, modules, address, code);
      if (freezeFrame.length === 0) {
        limitations.push(`No freeze-frame context attached to ${code}.`);
      }
      return {
        code,
        text: String(d.text || ""),
        recurring: recurring
          ? {
              occurrences: Number(recurring.occurrences) || 1,
              last_seen_human: String(recurring.last_seen_human || ""),
              same_address: Boolean(recurring.same_address),
            }
          : null,
        freezeFrame,
      };
    });

  let attentionLevel = "clear";
  if (maintenance.length === 0 && faults.length === 0) {
    attentionLevel = "insufficient_data";
  } else if (
    maintenance.some((m) => m.status === "overdue") ||
    faults.some((f) => f.recurring && f.recurring.occurrences >= 2)
  ) {
    attentionLevel = "action_needed";
  } else if (maintenance.some((m) => m.status === "due_soon") || faults.length > 0) {
    attentionLevel = "monitor";
  }

  return {
    readOnly: true,
    attentionLevel,
    maintenance,
    faults,
    limitations,
  };
}

function renderServiceBaySummary(container, summary) {
  if (!container || !summary) return;
  container.textContent = "";

  const badge = document.createElement("p");
  badge.className = "muted";
  const levelLabels = {
    action_needed: "Action needed (read-only interpretation)",
    monitor: "Monitor (read-only interpretation)",
    clear: "Clear (read-only interpretation)",
    insufficient_data: "Waiting for CBS or fault scan data (read-only)",
  };
  badge.textContent = levelLabels[summary.attentionLevel] || "Read-only interpretation";
  container.appendChild(badge);

  if (summary.maintenance.length > 0) {
    const ul = document.createElement("ul");
    ul.className = "service-bay-list";
    for (const m of summary.maintenance) {
      const li = document.createElement("li");
      const detail = m.remaining_km != null
        ? `${m.remaining_km} km remaining`
        : (m.remaining_months != null ? `${m.remaining_months} mo remaining` : "no interval");
      li.textContent = `[${m.status}] ${m.label} — ${detail}`;
      ul.appendChild(li);
    }
    container.appendChild(ul);
  }

  if (summary.faults.length > 0) {
    const ul = document.createElement("ul");
    ul.className = "service-bay-list";
    for (const f of summary.faults) {
      const li = document.createElement("li");
      const parts = [`${f.code}${f.text ? `: ${f.text}` : ""}`];
      if (f.recurring) {
        parts.push(`(seen ${f.recurring.occurrences}x, last ${f.recurring.last_seen_human || "recently"})`);
      }
      if (f.freezeFrame.length > 0) {
        parts.push(`Freeze-frame: ${f.freezeFrame.map((p) => `${p.label}=${p.value}`).join(", ")}`);
      }
      li.textContent = parts.join(" — ");
      ul.appendChild(li);
    }
    container.appendChild(ul);
  }

  if (summary.limitations.length > 0) {
    const lim = document.createElement("p");
    lim.className = "muted";
    lim.textContent = `Evidence notes: ${summary.limitations.join(" ")}`;
    container.appendChild(lim);
  }
}

function correlateFreezeFrames(currentFaults = [], previousFaults = []) {
  const prevMap = new Map();
  for (const f of Array.isArray(previousFaults) ? previousFaults : []) {
    if (f && f.code) prevMap.set(String(f.code).toUpperCase(), f);
  }
  return (Array.isArray(currentFaults) ? currentFaults : []).map((cur) => {
    const code = String((cur && cur.code) || "").toUpperCase();
    const prev = prevMap.get(code) || null;
    const curPairs = normalizeFreezePairs(cur && (cur.freezeFrame || cur.freeze_frame));
    const prevPairs = prev ? normalizeFreezePairs(prev.freezeFrame || prev.freeze_frame) : [];
    const prevByLabel = new Map(prevPairs.map((p) => [p.label, p.value]));
    const deltas = [];
    for (const pair of curPairs) {
      if (prevByLabel.has(pair.label)) {
        const before = prevByLabel.get(pair.label);
        if (before !== pair.value) {
          deltas.push({ label: pair.label, before, after: pair.value });
        }
      }
    }
    return {
      code,
      status: prev ? "persistent" : "new",
      deltas,
    };
  });
}

function formatServiceBayText(summary) {
  if (!summary) return "";
  const lines = [`Service-Bay Interpretation (${summary.attentionLevel || "unknown"}, read-only)`];
  for (const m of summary.maintenance || []) {
    const detail = m.remaining_km != null ? `${m.remaining_km} km` : (m.remaining_months != null ? `${m.remaining_months} mo` : "n/a");
    lines.push(`- [${m.status}] ${m.label}: ${detail}`);
  }
  for (const f of summary.faults || []) {
    const ff = (f.freezeFrame || []).map((p) => `${p.label}=${p.value}`).join(", ");
    lines.push(`- ${f.code}${f.text ? `: ${f.text}` : ""}${ff ? ` (${ff})` : ""}`);
  }
  if (Array.isArray(summary.limitations) && summary.limitations.length) {
    lines.push(`Notes: ${summary.limitations.join(" ")}`);
  }
  return lines.join("\n");
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    DUE_SOON_KM,
    DUE_SOON_MONTHS,
    classifyMaintenanceItem,
    buildServiceBaySummary,
    renderServiceBaySummary,
    correlateFreezeFrames,
    formatServiceBayText,
  };
}
if (typeof window !== "undefined") {
  window.BeemuuServiceBay = {
    classifyMaintenanceItem,
    buildServiceBaySummary,
    renderServiceBaySummary,
    correlateFreezeFrames,
    formatServiceBayText,
  };
}
