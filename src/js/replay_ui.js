"use strict";

// Offline Replay UI helpers (v6.3.0).
// Pure functions for parsing ReplayBundle or raw TrafficEntry[] JSON into
// TransportConfig::Replay and formatting ReplayStatusDto for the inspector bar.
// Dual export: CommonJS (`require`) and browser (`window.BeemuuReplayUi`).

function parseReplayInput(jsonText) {
  if (typeof jsonText !== "string" || !jsonText.trim()) {
    throw new Error("Replay file is empty");
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(`Invalid replay JSON: ${err.message}`);
  }

  let entries;
  let canFrames = [];
  if (Array.isArray(parsed)) {
    entries = parsed;
  } else if (parsed && typeof parsed === "object" && Array.isArray(parsed.entries)) {
    entries = parsed.entries;
    if (Array.isArray(parsed.can_frames)) {
      canFrames = parsed.can_frames;
    }
  } else {
    throw new Error("Replay JSON must be a ReplayBundle object or TrafficEntry[] array");
  }

  const normalized = entries
    .filter((e) => e && typeof e === "object")
    .map((e, idx) => ({
      seq: Number.isFinite(Number(e.seq)) ? Number(e.seq) : idx + 1,
      t_ms: Number.isFinite(Number(e.t_ms)) ? Number(e.t_ms) : 0,
      target: Number.isFinite(Number(e.target)) ? Number(e.target) : 0x12,
      request: typeof e.request === "string" ? e.request : "",
      response: typeof e.response === "string" ? e.response : "",
      ok: typeof e.ok === "boolean" ? e.ok : true,
      detail: typeof e.detail === "string" ? e.detail : "",
      dur_ms: Number.isFinite(Number(e.dur_ms)) ? Number(e.dur_ms) : 0,
    }));

  if (normalized.length === 0) {
    throw new Error("Replay file contains no traffic entries");
  }

  return {
    kind: "replay",
    entries: normalized,
    can_frames: canFrames,
  };
}

function formatReplayStatus(status) {
  if (!status || typeof status !== "object") {
    return "Replay: no active session";
  }
  const total = Number(status.total) || 0;
  if (total === 0) {
    return "Replay: 0 / 0 entries";
  }
  const pos = Math.min(total, (Number(status.cursor) || 0) + 1);
  const cur = status.current;
  if (!cur) {
    return `Replay ${pos}/${total}`;
  }
  const targetHex = "0x" + Number(cur.target || 0).toString(16).toUpperCase().padStart(2, "0");
  const outcome = cur.ok ? (cur.response || "(empty)") : `ERR: ${cur.detail || "failed"}`;
  return `Replay ${pos}/${total} — ${targetHex} [${cur.request || "?"}] → ${outcome}`;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    parseReplayInput,
    formatReplayStatus,
  };
}
if (typeof window !== "undefined") {
  window.BeemuuReplayUi = {
    parseReplayInput,
    formatReplayStatus,
  };
}
