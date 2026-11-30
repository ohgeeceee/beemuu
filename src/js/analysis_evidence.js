/* Shared evidence summaries for read-only analysis panels. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.beeemuuAnalysisEvidence = api;
})(typeof window !== "undefined" ? window : null, function () {
  "use strict";

  function channelRows(series) {
    const rows = [];
    if (!series || typeof series.forEach !== "function") return rows;
    series.forEach((channel, id) => {
      const data = typeof channel.getAllData === "function" ? channel.getAllData() : channel.data;
      const points = Array.isArray(data) ? data : [];
      let start = null, end = null;
      for (const point of points) {
        if (!point || !Number.isFinite(Number(point.x))) continue;
        const x = Number(point.x);
        if (start === null || x < start) start = x;
        if (end === null || x > end) end = x;
      }
      rows.push({
        id: String(id), label: String(channel.label || id), unit: String(channel.unit || ""),
        samples: points.length, start, end,
        stale: channel.stale === true || channel.freshness === "stale",
      });
    });
    return rows;
  }

  function seriesEvidence(series, options = {}) {
    const channels = channelRows(series);
    const missing = Array.isArray(options.missing) ? options.missing.slice() : [];
    for (const channel of channels) {
      if (!channel.samples) missing.push(`${channel.label}: no samples`);
      if (channel.stale) missing.push(`${channel.label}: marked stale at analysis time`);
    }
    const starts = channels.map(channel => channel.start).filter(Number.isFinite);
    const ends = channels.map(channel => channel.end).filter(Number.isFinite);
    return {
      title: options.title || "Log analysis",
      source: options.replay ? "Loaded snapshot / replay" : "Current recorded log",
      session: options.session || (options.replay ? "Historical recorded session" : "Current session"),
      records: channels.reduce((sum, channel) => sum + channel.samples, 0),
      channels,
      timeWindow: starts.length ? { start: Math.min(...starts), end: Math.max(...ends), unit: "seconds in log" } : null,
      missing: [...new Set(missing)],
      notes: ["Results describe the recorded samples. Capture-time freshness is not retained unless a channel explicitly carries a stale marker."],
    };
  }

  function recordEvidence(options = {}) {
    return {
      title: options.title || "Record analysis",
      source: options.source || "User-entered local records",
      session: options.session || "Records visible in this panel",
      records: Number.isFinite(options.records) ? options.records : 0,
      channels: [],
      timeWindow: options.timeWindow || null,
      missing: Array.isArray(options.missing) ? options.missing.slice() : [],
      notes: Array.isArray(options.notes) ? options.notes.slice() : [],
    };
  }

  function attach(body, title) {
    if (!body || !body.ownerDocument) return () => {};
    if (typeof body.analysisEvidencePublish === "function") return body.analysisEvidencePublish;
    const doc = body.ownerDocument;
    const details = doc.createElement("details"); details.className = "analysis-evidence";
    const summary = doc.createElement("summary"); summary.textContent = "Evidence and limitations";
    const content = doc.createElement("div"); content.className = "analysis-evidence-body";
    details.append(summary, content); body.insertAdjacentElement("afterend", details);

    function line(label, value) {
      if (value === null || value === undefined || value === "") return;
      const row = doc.createElement("p");
      const strong = doc.createElement("strong"); strong.textContent = `${label}: `;
      row.append(strong, doc.createTextNode(String(value))); content.append(row);
    }

    function list(label, rows) {
      if (!rows || !rows.length) return;
      const heading = doc.createElement("p"); const strong = doc.createElement("strong"); strong.textContent = `${label}:`; heading.append(strong);
      const items = doc.createElement("ul");
      for (const value of rows.slice(0, 40)) {
        const item = doc.createElement("li"); item.textContent = String(value); items.append(item);
      }
      if (rows.length > 40) {
        const item = doc.createElement("li"); item.textContent = `${rows.length - 40} more not shown`; items.append(item);
      }
      content.append(heading, items);
    }

    function publish(evidence) {
      content.replaceChildren();
      if (!evidence) {
        line("Evidence", `Run ${title || "this analysis"} to inspect its source data.`);
        return;
      }
      line("Analysis", evidence.title || title);
      line("Source", evidence.source);
      line("Session", evidence.session);
      line("Records", Number.isFinite(evidence.records) ? evidence.records : null);
      if (evidence.timeWindow) {
        const window = evidence.timeWindow;
        line("Time window", `${window.start}–${window.end} ${window.unit || "s"}`.trim());
      }
      list("Channels and sample ranges", (evidence.channels || []).map(channel =>
        `${channel.label} (${channel.samples} samples${Number.isFinite(channel.start) ? `, ${channel.start}–${channel.end} s` : ""}${channel.unit ? `, ${channel.unit}` : ""})`));
      list("Missing or limited evidence", evidence.missing);
      list("Limitations", evidence.notes);
      if (!evidence.channels?.length && !evidence.missing?.length) line("Channels", "No log channels used; see the source and record count above.");
    }
    body.analysisEvidencePublish = publish;
    return publish;
  }

  return { channelRows, seriesEvidence, recordEvidence, attach };
});
