/* Local, versioned diagnostic cases linked to My Garage vehicle records. */
(function (root) {
  "use strict";

  const STORAGE_KEY = "beeemuu.cases.v1";
  const MAX_CASES = 50;
  const MAX_EVIDENCE = 30;
  const MAX_NOTES = 10000;
  const MAX_EVIDENCE_BYTES = 128 * 1024;
  const KINDS = new Set(["faults", "check", "snapshot"]);

  function empty() {
    return { version: 1, activeByVehicle: {}, cases: [] };
  }

  function failure(message) {
    return { ...empty(), error: message };
  }

  function validCase(item) {
    return item && typeof item.id === "string" && typeof item.vehicleId === "string"
      && typeof item.title === "string" && typeof item.notes === "string"
      && Array.isArray(item.evidence) && item.evidence.every(entry => entry && typeof entry.id === "string"
        && KINDS.has(entry.kind) && typeof entry.capturedAt === "string" && entry.data && typeof entry.data === "object");
  }

  function read(storage) {
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) return empty();
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.cases)
          || !parsed.activeByVehicle || typeof parsed.activeByVehicle !== "object"
          || Array.isArray(parsed.activeByVehicle) || !parsed.cases.every(validCase)
          || Object.keys(parsed.activeByVehicle).some(key => key === "__proto__" || key === "constructor" || key === "prototype")) {
        return failure("Saved diagnostic cases are invalid or use an unsupported version. Existing data was left untouched.");
      }
      return parsed;
    } catch (_) {
      return failure("Saved diagnostic cases could not be read. Existing data was left untouched.");
    }
  }

  function writable(storage) {
    const state = read(storage);
    if (state.error) throw new Error(state.error);
    return state;
  }

  function write(storage, state) {
    if (!storage || typeof storage.setItem !== "function") throw new Error("Diagnostic-case storage is unavailable.");
    storage.setItem(STORAGE_KEY, JSON.stringify({
      version: 1,
      activeByVehicle: state.activeByVehicle,
      cases: state.cases,
    }));
    return read(storage);
  }

  function makeId(prefix) {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") return `${prefix}-${globalThis.crypto.randomUUID()}`;
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function active(state, vehicleId) {
    if (!state || state.error) return null;
    const id = state.activeByVehicle[vehicleId];
    return state.cases.find(item => item.id === id && item.vehicleId === vehicleId) || null;
  }

  function create(storage, vehicleId, title) {
    if (!vehicleId) throw new Error("Select a vehicle in My Garage before creating a diagnostic case.");
    if (["__proto__", "constructor", "prototype"].includes(String(vehicleId))) throw new Error("This Garage vehicle id cannot be used for a diagnostic case.");
    const state = writable(storage);
    if (state.cases.length >= MAX_CASES) throw new Error(`This workspace is limited to ${MAX_CASES} diagnostic cases.`);
    const timestamp = new Date().toISOString();
    const item = {
      id: makeId("case"), vehicleId: String(vehicleId),
      title: String(title || "Diagnostic investigation").trim().slice(0, 120) || "Diagnostic investigation",
      notes: "", createdAt: timestamp, updatedAt: timestamp, evidence: [],
    };
    state.cases.push(item);
    state.activeByVehicle[item.vehicleId] = item.id;
    return write(storage, state);
  }

  function select(storage, vehicleId, caseId) {
    const state = writable(storage);
    const item = state.cases.find(entry => entry.id === caseId && entry.vehicleId === vehicleId);
    if (!item) throw new Error("Choose a diagnostic case belonging to the selected vehicle.");
    state.activeByVehicle[vehicleId] = item.id;
    return write(storage, state);
  }

  function updateNotes(storage, caseId, notes) {
    const state = writable(storage);
    const item = state.cases.find(entry => entry.id === caseId);
    if (!item) throw new Error("The selected diagnostic case no longer exists.");
    item.notes = String(notes || "").slice(0, MAX_NOTES);
    item.updatedAt = new Date().toISOString();
    return write(storage, state);
  }

  function boundedClone(value, depth = 0) {
    if (value === undefined) return undefined;
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new Error("Evidence contains a non-numeric measurement.");
      return value;
    }
    if (typeof value === "string") return value.slice(0, 4000);
    if (depth > 12 || !value || typeof value !== "object") throw new Error("Evidence contains an unsupported value.");
    if (Array.isArray(value)) return value.slice(0, 500).map(entry => boundedClone(entry, depth + 1) ?? null);
    const result = {};
    for (const key of Object.keys(value).slice(0, 150)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      const clean = boundedClone(value[key], depth + 1);
      if (clean !== undefined) result[key] = clean;
    }
    return result;
  }

  function addEvidence(storage, caseId, kind, data, capturedAt) {
    if (!KINDS.has(kind)) throw new Error("Unsupported diagnostic evidence type.");
    const state = writable(storage);
    const item = state.cases.find(entry => entry.id === caseId);
    if (!item) throw new Error("Create or select a diagnostic case first.");
    if (item.evidence.length >= MAX_EVIDENCE) throw new Error(`A case is limited to ${MAX_EVIDENCE} evidence entries.`);
    const clean = boundedClone(data);
    if (!clean || Array.isArray(clean)) throw new Error("Evidence must be a record.");
    const serialized = JSON.stringify(clean);
    if (new TextEncoder().encode(serialized).length > MAX_EVIDENCE_BYTES) {
      throw new Error("This evidence entry is too large for the local case workspace. Export a full snapshot instead.");
    }
    const timestamp = capturedAt || new Date().toISOString();
    if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp))) throw new Error("Evidence has an invalid capture time.");
    item.evidence.push({ id: makeId("evidence"), kind, capturedAt: timestamp, data: clean });
    item.updatedAt = new Date().toISOString();
    return write(storage, state);
  }

  function remove(storage, caseId) {
    const state = writable(storage);
    const item = state.cases.find(entry => entry.id === caseId);
    if (!item) return state;
    state.cases = state.cases.filter(entry => entry.id !== caseId);
    for (const [vehicleId, activeId] of Object.entries(state.activeByVehicle)) {
      if (activeId === caseId) delete state.activeByVehicle[vehicleId];
    }
    return write(storage, state);
  }

  const api = {
    STORAGE_KEY, MAX_CASES, MAX_EVIDENCE, MAX_NOTES, MAX_EVIDENCE_BYTES,
    read, write, active, create, select, updateNotes, addEvidence, remove,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.BeemuuDiagnosticCases = api;
})(typeof window !== "undefined" ? window : null);
