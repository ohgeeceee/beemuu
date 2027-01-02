/* Printable job sheet for a saved repair verification check.
 *
 * A repair check is a saved before/after pair of scans. This module turns one
 * into a single, self-contained document a user can print or hand to a workshop:
 * vehicle identity, the note, the operating-condition comparison, the fault-memory
 * changes and the live-value deltas.
 *
 * It is deliberately honest about what the evidence is. The document states that a
 * comparison of two scans is not a repair verdict, and it never claims a fault was
 * "fixed" — only that it was or was not reported in the later scan.
 *
 * Pure: no DOM, no Tauri, no transport, no fetch, no randomness. "Now" is an
 * injected argument (generatedAt), so the same inputs produce the same document.
 */
(function (root) {
  "use strict";

  var DEFAULT_LABELS = {
    job_sheet_print: "Print / save job sheet",
    job_sheet_csv: "Download CSV",
    job_sheet_status_ready: "Latest repair check loaded. Choose print or CSV.",
    job_sheet_status_none: "No repair check saved yet.",
    job_sheet_status_invalid: "This saved repair check cannot be printed.",
    job_sheet_status_popup: "Allow pop-ups to print the job sheet.",
    job_sheet_status_csv: "CSV downloaded.",
    job_sheet_generated: "Generated",
    job_sheet_vehicle: "Vehicle",
    job_sheet_note: "Note",
    job_sheet_conditions: "Operating conditions",
    job_sheet_faults: "Fault memory changes",
    job_sheet_values: "Live values",
    job_sheet_no_faults: "No fault-memory entries to report.",
    job_sheet_no_values: "No live values were captured in either scan.",
    job_sheet_no_conditions: "No operating-condition summary was saved with this check.",
    job_sheet_cleared: "No longer reported",
    job_sheet_remaining: "Still reported",
    job_sheet_new: "Newly reported",
    job_sheet_matched: "Matched",
    job_sheet_partial: "Partial",
    job_sheet_mismatched: "Differ",
    job_sheet_insufficient: "Cannot be compared",
    job_sheet_before: "Before",
    job_sheet_after: "After",
    job_sheet_change: "Change",
    job_sheet_unit: "Unit",
    job_sheet_value: "Value",
    job_sheet_disclaimer: "Evidence comparison only. This does not confirm a repair, clear fault codes, or replace a proper diagnostic. Scans are point-in-time."
  };

  var STATUS_KEYS = {
    matched: "job_sheet_matched",
    partial: "job_sheet_partial",
    mismatched: "job_sheet_mismatched",
    insufficient: "job_sheet_insufficient"
  };

  var FAULT_GROUPS = [
    ["cleared", "job_sheet_cleared"],
    ["remaining", "job_sheet_remaining"],
    ["newFaults", "job_sheet_new"]
  ];

  function isPlainObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function text(value, fallback) {
    if (value === null || value === undefined) return fallback || "";
    var str = String(value);
    return str.trim() === "" ? (fallback || "") : str;
  }

  function asArray(value) {
    return Array.isArray(value) ? value : [];
  }

  function escapeHtml(value) {
    return String(value === null || value === undefined ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function formatNumber(value) {
    var number = Number(value);
    if (!Number.isFinite(number)) return "—";
    return String(Math.round(number * 1000) / 1000);
  }

  function formatDate(iso) {
    var date = iso ? new Date(iso) : null;
    if (!date || Number.isNaN(date.getTime())) return "—";
    var pad = function (n) { return String(n).padStart(2, "0"); };
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) +
      " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
  }

  function buildJobSheet(input) {
    var payload = isPlainObject(input) ? input : {};
    var check = payload.check;
    if (!isPlainObject(check)) throw new Error("A saved repair check is required.");
    if (!check.before || !check.after) throw new Error("A repair check needs both a baseline and a follow-up scan.");

    var labels = Object.assign({}, DEFAULT_LABELS, isPlainObject(payload.labels) ? payload.labels : {});
    var vehicle = isPlainObject(payload.vehicle) ? payload.vehicle : {};
    var conditions = isPlainObject(check.conditions) ? check.conditions : {};
    var faults = isPlainObject(check.faults) ? check.faults : {};

    var label = text(vehicle.label, "") || text(vehicle.vin, "") || "—";

    return {
      generatedAt: payload.generatedAt || new Date().toISOString(),
      generatedLabel: formatDate(payload.generatedAt || new Date().toISOString()),
      vehicle: {
        label: label,
        vin: text(vehicle.vin, ""),
        model: text(vehicle.model, "")
      },
      note: text(check.note, ""),
      conditions: {
        status: text(conditions.status, "insufficient"),
        pairs: Number(conditions.pairs) || 0,
        summary: text(conditions.summary, labels.job_sheet_no_conditions),
        mismatches: asArray(conditions.mismatches).map(String),
        missing: asArray(conditions.missing).map(String)
      },
      faults: {
        cleared: asArray(faults.cleared),
        remaining: asArray(faults.remaining),
        newFaults: asArray(faults.newFaults)
      },
      values: asArray(check.values).map(function (row) {
        if (!isPlainObject(row)) return null;
        return {
          id: text(row.id, ""),
          label: text(row.label, "") || text(row.id, "—"),
          unit: text(row.unit, ""),
          before: row.before,
          after: row.after,
          comparable: !!row.comparable,
          delta: Number.isFinite(Number(row.delta)) ? Number(row.delta) : null
        };
      }).filter(Boolean),
      labels: labels
    };
  }

  function faultDescription(dtc) {
    if (!isPlainObject(dtc)) return "";
    var code = text(dtc.code, "");
    var moduleName = text(dtc.module || dtc.name, "") || "Unknown module";
    var detail = text(dtc.text, "");
    return detail ? moduleName + " " + code + " — " + detail : moduleName + " " + code;
  }

  function faultList(items) {
    return items.map(function (dtc) {
      return "<li>" + escapeHtml(faultDescription(dtc)) + "</li>";
    }).join("");
  }

  function conditionsBlock(doc) {
    var labels = doc.labels;
    var statusKey = STATUS_KEYS[doc.conditions.status] || "job_sheet_insufficient";
    var statusLabel = labels[statusKey] || doc.conditions.status;
    var warnings = doc.conditions.mismatches.concat(doc.conditions.missing)
      .map(function (warning) { return "<li>" + escapeHtml(warning) + "</li>"; })
      .join("");
    return "" +
      "<section class=\"block\">" +
      "<h2>" + escapeHtml(labels.job_sheet_conditions) +
      ' <span class="pill is-' + escapeHtml(doc.conditions.status) + '">' + escapeHtml(statusLabel) + "</span></h2>" +
      '<p class="summary">' + escapeHtml(doc.conditions.summary) + "</p>" +
      (warnings ? '<ul class="warnings">' + warnings + "</ul>" : "") +
      '<p class="meta">' + doc.conditions.pairs + " comparable condition" + (doc.conditions.pairs === 1 ? "" : "s") + "</p>" +
      "</section>";
  }

  function faultsBlock(doc) {
    var labels = doc.labels;
    var groups = FAULT_GROUPS.map(function (entry) {
      var key = entry[0];
      var items = doc.faults[key] || [];
      var heading = labels[entry[1]] || key;
      if (!items.length) return "";
      return "<h3>" + escapeHtml(heading) + " (" + items.length + ")</h3><ul class=\"faults\">" + faultList(items) + "</ul>";
    }).join("");

    var any = FAULT_GROUPS.some(function (entry) { return (doc.faults[entry[0]] || []).length; });
    return "<section class=\"block\"><h2>" + escapeHtml(labels.job_sheet_faults) + "</h2>" +
      (any ? groups : '<p class="muted">' + escapeHtml(labels.job_sheet_no_faults) + "</p>") +
      "</section>";
  }

  function valuesBlock(doc) {
    var labels = doc.labels;
    if (!doc.values.length) {
      return "<section class=\"block\"><h2>" + escapeHtml(labels.job_sheet_values) + "</h2>" +
        '<p class="muted">' + escapeHtml(labels.job_sheet_no_values) + "</p></section>";
    }
    var rows = doc.values.map(function (row) {
      var delta = row.comparable && row.delta !== null ? formatNumber(row.delta) : "—";
      return "<tr>" +
        "<td>" + escapeHtml(row.label) + "</td>" +
        "<td>" + escapeHtml(formatNumber(row.before)) + "</td>" +
        "<td>" + escapeHtml(formatNumber(row.after)) + "</td>" +
        "<td>" + escapeHtml(delta) + "</td>" +
        "<td>" + escapeHtml(row.unit) + "</td>" +
        "</tr>";
    }).join("");

    return "<section class=\"block\"><h2>" + escapeHtml(labels.job_sheet_values) + "</h2>" +
      "<table><thead><tr><th>" + escapeHtml(labels.job_sheet_value) + "</th>" +
      "<th>" + escapeHtml(labels.job_sheet_before) + "</th>" +
      "<th>" + escapeHtml(labels.job_sheet_after) + "</th>" +
      "<th>" + escapeHtml(labels.job_sheet_change) + "</th>" +
      "<th>" + escapeHtml(labels.job_sheet_unit) + "</th></tr></thead>" +
      "<tbody>" + rows + "</tbody></table></section>";
  }

  function jobSheetHtml(doc) {
    var labels = doc.labels;
    var vehicleRows =
      "<div><div class=\"k\">" + escapeHtml(labels.job_sheet_vehicle) + "</div><div class=\"v\">" + escapeHtml(doc.vehicle.label) + "</div></div>" +
      "<div><div class=\"k\">VIN</div><div class=\"v\">" + escapeHtml(doc.vehicle.vin || "—") + "</div></div>" +
      "<div><div class=\"k\">Model</div><div class=\"v\">" + escapeHtml(doc.vehicle.model || "—") + "</div></div>";

    var noteBlock = doc.note
      ? "<section class=\"block\"><h2>" + escapeHtml(labels.job_sheet_note) + "</h2><p class=\"note\">" + escapeHtml(doc.note) + "</p></section>"
      : "";

    return "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n" +
      "<title>" + escapeHtml(labels.job_sheet_print) + "</title>\n" +
      "<style>\n" +
      "@page { margin: 16mm; }\n" +
      "body { font: 13px/1.45 system-ui, -apple-system, \"Segoe UI\", sans-serif; color: #111; margin: 24px auto; max-width: 820px; padding: 0 16px; }\n" +
      "h1 { font-size: 20px; margin: 0 0 4px; }\n" +
      "h2 { font-size: 15px; margin: 22px 0 8px; padding-bottom: 4px; border-bottom: 1px solid #ccc; }\n" +
      "h3 { font-size: 13px; margin: 14px 0 4px; }\n" +
      ".meta { color: #555; margin: 0 0 16px; font-size: 12px; }\n" +
      ".summary { margin: 0 0 8px; }\n" +
      ".grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px 18px; margin: 0 0 8px; }\n" +
      ".grid > div { border-top: 1px solid #ddd; padding-top: 6px; }\n" +
      ".grid .k { font-size: 10px; text-transform: uppercase; letter-spacing: .05em; color: #666; }\n" +
      ".grid .v { font-size: 13px; overflow-wrap: anywhere; }\n" +
      ".note { white-space: pre-wrap; margin: 0; }\n" +
      "table { width: 100%; border-collapse: collapse; margin: 4px 0 0; }\n" +
      "th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #ddd; vertical-align: top; }\n" +
      "th { font-size: 10px; text-transform: uppercase; letter-spacing: .05em; color: #555; }\n" +
      "td { font-variant-numeric: tabular-nums; }\n" +
      ".faults, .warnings { margin: 4px 0 0 18px; padding: 0; }\n" +
      ".faults li, .warnings li { margin: 2px 0; overflow-wrap: anywhere; }\n" +
      ".muted { color: #555; }\n" +
      ".pill { display: inline-block; padding: 1px 8px; border: 1px solid #777; border-radius: 999px; font-size: 10px; text-transform: uppercase; letter-spacing: .05em; vertical-align: middle; }\n" +
      ".pill.is-matched, .pill.is-partial { border-color: #555; }\n" +
      ".pill.is-mismatched { border-color: #a00; color: #a00; }\n" +
      ".disclaimer { margin-top: 26px; border-top: 1px solid #ccc; padding-top: 12px; font-size: 11px; color: #444; }\n" +
      "@media print { body { margin: 0; padding: 0; } .block { break-inside: avoid; } }\n" +
      "</style>\n</head>\n<body>\n" +
      "<h1>" + escapeHtml(labels.job_sheet_print) + "</h1>\n" +
      '<p class="meta">' + escapeHtml(labels.job_sheet_generated) + ": " + escapeHtml(doc.generatedLabel) + "</p>\n" +
      '<div class="grid">' + vehicleRows + "</div>\n" +
      noteBlock +
      conditionsBlock(doc) +
      faultsBlock(doc) +
      valuesBlock(doc) +
      '<p class="disclaimer">' + escapeHtml(labels.job_sheet_disclaimer || "") + "</p>\n" +
      "</body>\n</html>\n";
  }

  function csvCell(value) {
    var str = value === null || value === undefined ? "" : String(value);
    return /[",\r\n]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
  }

  function jobSheetCsv(doc) {
    var lines = [["section", "item", "module", "before", "after", "change", "unit", "note"].map(csvCell).join(",")];

    lines.push(["note", "", "", "", "", "", "", doc.note].map(csvCell).join(","));
    lines.push(["conditions", doc.conditions.status, "", "", "", "", "", doc.conditions.summary].map(csvCell).join(","));
    doc.conditions.mismatches.concat(doc.conditions.missing).forEach(function (warning) {
      lines.push(["condition-warning", "", "", "", "", "", "", warning].map(csvCell).join(","));
    });

    FAULT_GROUPS.forEach(function (entry) {
      (doc.faults[entry[0]] || []).forEach(function (dtc) {
        if (!isPlainObject(dtc)) return;
        lines.push(["fault", text(dtc.code, ""), text(dtc.module || dtc.name, ""), "", "", "", "", text(dtc.text, "")].map(csvCell).join(","));
      });
    });

    doc.values.forEach(function (row) {
      lines.push(["value", row.label, "", row.before, row.after, row.delta, row.unit, row.comparable ? "" : "not comparable"].map(csvCell).join(","));
    });

    return lines.join("\n") + "\n";
  }

  function jobSheetFilename(doc, extension) {
    var ext = String(extension || "html").replace(/[^a-z0-9]/gi, "").toLowerCase() || "html";
    var source = doc.vehicle.vin || doc.vehicle.label || "vehicle";
    var slug = String(source).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "vehicle";
    var date = String(doc.generatedAt || "").slice(0, 10).replace(/-/g, "") || "unknown";
    return "repair-job-sheet-" + slug + "-" + date + "." + ext;
  }

  var api = {
    DEFAULT_LABELS: DEFAULT_LABELS,
    buildJobSheet: buildJobSheet,
    jobSheetHtml: jobSheetHtml,
    jobSheetCsv: jobSheetCsv,
    jobSheetFilename: jobSheetFilename
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.BeemuuRepairJobSheet = api;
})(typeof window !== "undefined" ? window : null);