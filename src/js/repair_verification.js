/* Evidence-only comparison helpers for a before/after repair check. */
(function (root) {
  "use strict";

  function faultKey(dtc) {
    return `${String((dtc && (dtc.address ?? dtc.module_address)) ?? "unknown").toUpperCase()}:${String(dtc && dtc.code || "").toUpperCase()}`;
  }

  function flattenFaults(input) {
    if (!Array.isArray(input)) return [];
    const rows = [];
    for (const item of input) {
      if (!item || typeof item !== "object") continue;
      if (Array.isArray(item.dtcs)) {
        for (const dtc of item.dtcs) rows.push({ ...dtc, address: dtc.address ?? item.address, module: dtc.module || item.name || "Unknown module" });
      } else if (item.code) rows.push(item);
    }
    return rows.filter(d => String(d.code || "").trim());
  }

  function compareFaults(before, after) {
    const oldRows = flattenFaults(before);
    const newRows = flattenFaults(after);
    const oldMap = new Map(oldRows.map(d => [faultKey(d), d]));
    const newMap = new Map(newRows.map(d => [faultKey(d), d]));
    return {
      cleared: [...oldMap].filter(([key]) => !newMap.has(key)).map(([, dtc]) => dtc),
      remaining: [...oldMap].filter(([key]) => newMap.has(key)).map(([, dtc]) => dtc),
      newFaults: [...newMap].filter(([key]) => !oldMap.has(key)).map(([, dtc]) => dtc),
      comparable: true,
    };
  }

  function compareValues(before, after) {
    const left = new Map((Array.isArray(before) ? before : []).filter(x => x && x.id).map(x => [x.id, x]));
    const right = new Map((Array.isArray(after) ? after : []).filter(x => x && x.id).map(x => [x.id, x]));
    const ids = new Set([...left.keys(), ...right.keys()]);
    return [...ids].sort().map(id => {
      const a = left.get(id), b = right.get(id);
      const comparable = !!a && !!b && String(a.unit || "") === String(b.unit || "") && Number.isFinite(Number(a.value)) && Number.isFinite(Number(b.value));
      return { id, label: (a || b).label || id, unit: a && a.unit || b && b.unit || "", before: a && a.value, after: b && b.value, comparable, delta: comparable ? Number(b.value) - Number(a.value) : null };
    });
  }

  const CONDITION_DEFINITIONS = [
    { ids: ["coolant", "coolant_temp", "coolanttemp"], label: "Coolant temperature", tolerance: 10, unit: "c" },
    { ids: ["oil", "oil_temp", "oiltemp"], label: "Oil temperature", tolerance: 15, unit: "c" },
    { ids: ["rpm", "enginerpm"], label: "Engine speed", tolerance: 500, unit: "rpm" },
    { ids: ["speed", "vehiclespeed"], label: "Vehicle speed", tolerance: 10, unit: "km/h" },
    { ids: ["battery", "batteryvoltage"], label: "Battery voltage", tolerance: 1.5, unit: "v" },
    { ids: ["ambient", "ambienttemp", "exttemp"], label: "Ambient temperature", tolerance: 10, unit: "c" },
  ];

  function conditionId(id) {
    const normalized = String(id || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    return CONDITION_DEFINITIONS.find(definition => definition.ids.includes(normalized)) || null;
  }

  function conditionUnit(unit) {
    return String(unit || "").toLowerCase().replace(/[°\s]/g, "").replace("degrees", "");
  }

  function conditionMap(values) {
    const map = new Map();
    for (const value of Array.isArray(values) ? values : []) {
      const definition = conditionId(value && value.id);
      if (!definition || value.value === null || value.value === "" || !Number.isFinite(Number(value.value))) continue;
      map.set(definition.label, { definition, value: Number(value.value), unit: conditionUnit(value.unit) });
    }
    return map;
  }

  function compareConditions(before, after) {
    const left = conditionMap(before), right = conditionMap(after);
    const mismatches = [], missing = [];
    let pairs = 0;
    for (const definition of CONDITION_DEFINITIONS) {
      const a = left.get(definition.label), b = right.get(definition.label);
      if (!a && !b) continue;
      if (!a || !b) {
        missing.push(`${definition.label} is missing from the ${a ? "follow-up" : "baseline"} scan`);
        continue;
      }
      if (a.unit !== b.unit || (definition.unit && a.unit !== definition.unit)) {
        missing.push(`${definition.label} units are absent, inconsistent, or unsupported (${a.unit || "unknown"} vs ${b.unit || "unknown"})`);
        continue;
      }
      pairs++;
      const delta = Math.abs(b.value - a.value);
      if (definition.label === "Coolant temperature" && (a.value < 60) !== (b.value < 60)) {
        mismatches.push(`Coolant temperature crosses the cold/warm boundary: ${a.value} °C vs ${b.value} °C`);
      } else if (delta > definition.tolerance) {
        mismatches.push(`${definition.label} differs by ${Math.round(delta * 10) / 10} ${a.unit} (allowed ${definition.tolerance} ${a.unit})`);
      }
    }
    const status = mismatches.length ? "mismatched" : pairs === 0 ? "insufficient" : missing.length ? "partial" : "matched";
    const summary = status === "mismatched" ? "Operating conditions differ; this is not a like-for-like repair comparison."
      : status === "insufficient" ? "No supported operating conditions can be compared. Capture fresh live data with both scans."
        : status === "partial" ? "Some operating conditions match, but others are missing or use incompatible units."
          : `Compared ${pairs} operating condition${pairs === 1 ? "" : "s"} within tolerance.`;
    return { status, comparable: pairs > 0 && mismatches.length === 0, pairs, mismatches, missing, summary };
  }

  function buildRepairCheck({ id, vehicleId, note, createdAt, before, after }) {
    if (!before || !after) throw new Error("A repair check needs both a baseline and a follow-up scan.");
    return {
      id: String(id || `repair-${Date.now().toString(36)}`), vehicleId: vehicleId || null,
      note: String(note || "").trim().slice(0, 1000), createdAt: createdAt || new Date().toISOString(),
      before, after,
      faults: compareFaults(before.modules || before.dtcs || [], after.modules || after.dtcs || []),
      values: compareValues(before.values || [], after.values || []),
      conditions: compareConditions(before.values || [], after.values || []),
      assessment: "evidence-comparison-only",
    };
  }

  const api = { faultKey, flattenFaults, compareFaults, compareValues, compareConditions, buildRepairCheck };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.BeemuuRepairVerification = api;
})(typeof window !== "undefined" ? window : null);
