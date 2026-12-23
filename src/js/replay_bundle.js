"use strict";

// Field capture replay bundle & KWP2000/OBD2 evidence pack interop (v6.2.0).
//
// Pure helpers (no DOM, no Node-only APIs) for:
// - Packaging TrafficEntry[] + optional vehicle/adapter metadata + Beemuu CSV
//   into a versioned JSON replay bundle, with optional VIN redaction.
// - Parsing and validating replay bundles.
// - Converting TrafficEntry[] into records matching docs/evidence/schema-kwp-obd2.json.
//
// Dual export: CommonJS (node --test) and browser global (window.BeemuuReplayBundle).

const BUNDLE_VERSION = 1;

function clonePlainObject(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  return { ...obj };
}

function redactCsvVin(csvText, rawVin) {
  if (typeof csvText !== "string") return csvText;
  let out = csvText.replace(/\bvin=("[^"]*"|[^\s,;]+)/gi, 'vin="[REDACTED]"');
  if (typeof rawVin === "string" && rawVin.length === 17) {
    out = out.split(rawVin).join("[REDACTED]");
  }
  return out;
}

/**
 * Build a versioned replay bundle from traffic entries, metadata, and CSV text.
 *
 * @param {{
 *   entries?: Array<object>,
 *   vehicle?: object|null,
 *   adapter?: object|null,
 *   csvText?: string|null,
 *   redactVin?: boolean,
 *   capturedAt?: string
 * }} [opts]
 * @returns {{ version: 1, captured_at: string, vehicle: object|null, adapter: object|null, entries: Array<object>, csv: string|null }}
 */
function redactEntryVin(entry) {
  if (!entry || typeof entry !== "object") return entry;
  const copy = { ...entry };
  if (typeof copy.response === "string") {
    const tokens = copy.response.trim().split(/\s+/).filter(Boolean).map((t) => t.toUpperCase());
    let vinStart = -1;
    if (tokens.length >= 20 && tokens[0] === "62" && tokens[1] === "F1" && tokens[2] === "90") {
      vinStart = 3;
    } else if (tokens.length >= 19 && tokens[0] === "5A" && tokens[1] === "90") {
      vinStart = 2;
    } else if (tokens.length >= 20 && tokens[0] === "49" && tokens[1] === "02") {
      vinStart = 3;
    }
    if (vinStart >= 0) {
      const end = Math.min(tokens.length, vinStart + 17);
      for (let i = vinStart; i < end; i++) {
        tokens[i] = "58";
      }
      copy.response = tokens.join(" ");
    }
  }
  return copy;
}

function buildReplayBundle(opts) {
  const options = opts && typeof opts === "object" ? opts : {};
  const redactVin = Boolean(options.redactVin);
  const entries = Array.isArray(options.entries)
    ? options.entries.map((e) => {
        if (!e || typeof e !== "object") return e;
        return redactVin ? redactEntryVin(e) : { ...e };
      })
    : [];
  const vehicle = clonePlainObject(options.vehicle);
  const adapter = clonePlainObject(options.adapter);
  const capturedAt = typeof options.capturedAt === "string" && options.capturedAt.trim()
    ? options.capturedAt.trim()
    : new Date().toISOString();

  let rawVin = null;
  if (redactVin && vehicle) {
    if (typeof vehicle.vin === "string") {
      rawVin = vehicle.vin.trim();
      if (rawVin.length === 17) {
        if (!vehicle.wmi) vehicle.wmi = rawVin.slice(0, 3);
        if (!vehicle.serial_last6) vehicle.serial_last6 = rawVin.slice(-6);
      }
      delete vehicle.vin;
    }
  }

  let csv = options.csvText != null ? String(options.csvText) : null;
  if (redactVin && csv !== null) {
    csv = redactCsvVin(csv, rawVin);
  }

  return {
    version: BUNDLE_VERSION,
    captured_at: capturedAt,
    vehicle,
    adapter,
    entries,
    csv,
  };
}

/**
 * Parse and validate a JSON replay bundle string.
 *
 * @param {string} jsonText
 * @returns {{ version: 1, captured_at: string, vehicle: object|null, adapter: object|null, entries: Array<object>, csv: string|null }}
 */
function parseReplayBundle(jsonText) {
  if (typeof jsonText !== "string") {
    throw new Error("Replay bundle input must be a JSON string");
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(`Invalid replay bundle JSON: ${err.message}`);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Replay bundle must be a JSON object");
  }
  if (parsed.version !== BUNDLE_VERSION) {
    throw new Error(`Unsupported replay bundle version: ${String(parsed.version)}`);
  }
  if (typeof parsed.captured_at !== "string" || !parsed.captured_at.trim()) {
    throw new Error("Replay bundle missing valid captured_at timestamp");
  }
  if (!Array.isArray(parsed.entries) || !parsed.entries.every((e) => e && typeof e === "object" && !Array.isArray(e))) {
    throw new Error("Replay bundle entries must be an array of objects");
  }
  if (parsed.csv !== undefined && parsed.csv !== null && typeof parsed.csv !== "string") {
    throw new Error("Replay bundle csv must be a string or null");
  }
  if (
    parsed.vehicle !== undefined &&
    parsed.vehicle !== null &&
    (typeof parsed.vehicle !== "object" || Array.isArray(parsed.vehicle))
  ) {
    throw new Error("Replay bundle vehicle must be an object or null");
  }
  if (
    parsed.adapter !== undefined &&
    parsed.adapter !== null &&
    (typeof parsed.adapter !== "object" || Array.isArray(parsed.adapter))
  ) {
    throw new Error("Replay bundle adapter must be an object or null");
  }

  return {
    version: BUNDLE_VERSION,
    captured_at: parsed.captured_at,
    vehicle: parsed.vehicle ?? null,
    adapter: parsed.adapter ?? null,
    entries: parsed.entries,
    csv: parsed.csv ?? null,
  };
}

function formatHexByte(n) {
  return "0x" + (n & 0xff).toString(16).toUpperCase().padStart(2, "0");
}

function formatTargetHex(target) {
  if (typeof target === "number" && Number.isFinite(target)) {
    const val = Math.max(0, Math.trunc(target));
    const width = val > 0xff ? 4 : 2;
    return "0x" + val.toString(16).toUpperCase().padStart(width, "0");
  }
  if (typeof target === "string") {
    const trimmed = target.trim();
    if (/^0x[0-9A-Fa-f]{2,4}$/.test(trimmed)) {
      return "0x" + trimmed.slice(2).toUpperCase();
    }
    if (/^[0-9A-Fa-f]{2,4}$/.test(trimmed)) {
      return "0x" + trimmed.toUpperCase();
    }
  }
  return "0x00";
}

function parseHexBytes(hexStr) {
  if (typeof hexStr !== "string") return [];
  const trimmed = hexStr.trim();
  if (!trimmed) return [];

  const tokens = trimmed.includes(" ")
    ? trimmed.split(/\s+/)
    : trimmed.match(/.{1,2}/g) || [];

  const bytes = [];
  for (const tok of tokens) {
    const clean = tok.replace(/^0x/i, "");
    if (!/^[0-9A-Fa-f]{1,2}$/.test(clean)) return [];
    bytes.push(parseInt(clean, 16));
  }
  return bytes;
}

/**
 * Convert TrafficEntry[] into an array of records matching docs/evidence/schema-kwp-obd2.json.
 *
 * @param {Array<object>} entries
 * @param {{
 *   protocol?: "kwp2000"|"obd2",
 *   vehicle?: object,
 *   adapter?: object,
 *   source?: string,
 *   decode?: string,
 *   capturedAt?: string
 * }} [opts]
 * @returns {Array<object>}
 */
function trafficEntriesToKwpObd2Pack(entries, opts) {
  const options = opts && typeof opts === "object" ? opts : {};
  const protocol = options.protocol === "obd2" ? "obd2" : "kwp2000";
  const decode = typeof options.decode === "string" && options.decode.trim().length >= 2
    ? options.decode.trim()
    : "raw_hex";
  const source = typeof options.source === "string" && options.source.trim().length >= 5
    ? options.source.trim()
    : "beemuu field capture";
  const capturedAt = typeof options.capturedAt === "string" && options.capturedAt.trim()
    ? options.capturedAt.trim()
    : new Date().toISOString();

  const vehicleBase = clonePlainObject(options.vehicle) || {};
  if (typeof vehicleBase.chassis !== "string" || vehicleBase.chassis.trim().length < 2) {
    vehicleBase.chassis = "unknown";
  }

  const adapterBase = clonePlainObject(options.adapter) || {};
  if (adapterBase.kind !== "enet" && adapterBase.kind !== "kdcan" && adapterBase.kind !== "obd2") {
    adapterBase.kind = "kdcan";
  }

  const list = Array.isArray(entries) ? entries : [];
  return list.map((entry) => {
    const item = entry && typeof entry === "object" ? entry : {};
    const ok = Boolean(item.ok);
    const result = ok ? "inconclusive" : "fail";
    const bytes = parseHexBytes(item.response);
    const request = typeof item.request === "string" && item.request.trim().length >= 2
      ? item.request.trim()
      : "00 00";

    const record = {
      protocol,
      target: formatTargetHex(item.target),
      request,
      decode,
      expected: {
        value: ok ? (typeof item.response === "string" ? item.response.trim() : "") : 0,
        unit: "",
      },
      result,
      vehicle: { ...vehicleBase },
      adapter: { ...adapterBase },
      source,
      captured_at: capturedAt,
    };

    if (!ok && bytes.length >= 3 && bytes[0] === 0x7f) {
      record.nrc = formatHexByte(bytes[2]);
    } else if (bytes.length >= 2) {
      record.response = bytes;
    }

    const noteParts = [];
    if (item.seq != null) noteParts.push(`seq=${item.seq}`);
    if (item.t_ms != null) noteParts.push(`t_ms=${item.t_ms}`);
    if (item.dur_ms != null) noteParts.push(`dur_ms=${item.dur_ms}`);
    if (typeof item.detail === "string" && item.detail.trim()) {
      noteParts.push(item.detail.trim());
    }
    if (noteParts.length) {
      record.notes = noteParts.join(" ");
    }

    return record;
  });
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    buildReplayBundle,
    parseReplayBundle,
    trafficEntriesToKwpObd2Pack,
  };
}
if (typeof window !== "undefined") {
  window.BeemuuReplayBundle = {
    buildReplayBundle,
    parseReplayBundle,
    trafficEntriesToKwpObd2Pack,
  };
}
