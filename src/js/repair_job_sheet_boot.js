/* Wires the "job sheet" controls in the Repair verification panel.
 *
 * The newest saved comparison gets a printable page and a CSV export. Printing
 * uses a popup window because the document is standalone; if the browser blocks
 * it, the user is told why rather than getting a silent no-op. CSV download uses
 * a Blob and a temporary anchor, and never touches vehicle hardware.
 */
(function () {
  "use strict";

  var STORAGE_KEY = "beeemuu.repair.checks.v1";
  var api = window.BeemuuRepairJobSheet;
  var printButton = document.getElementById("btn-job-sheet");
  var csvButton = document.getElementById("btn-job-sheet-csv");
  var status = document.getElementById("job-sheet-status");
  if (!api || !printButton || !csvButton || !status) return;

  function t(key) {
    if (window.beeemuuI18n && typeof window.beeemuuI18n.t === "function") return window.beeemuuI18n.t(key);
    return key;
  }

  function savedChecks() {
    try {
      var rows = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
      return Array.isArray(rows) ? rows : [];
    } catch (_) {
      return [];
    }
  }

  function vehicleFor(check) {
    try {
      var garage = window.BeemuuGarage ? window.BeemuuGarage.read(localStorage) : null;
      var vehicles = (garage && garage.vehicles) || [];
      for (var i = 0; i < vehicles.length; i += 1) {
        if (vehicles[i].id === check.vehicleId) return vehicles[i];
      }
    } catch (_) {}
    return null;
  }

  function labels() {
    var merged = Object.assign({}, api.DEFAULT_LABELS);
    Object.keys(api.DEFAULT_LABELS).forEach(function (key) {
      merged[key] = t(key);
    });
    return merged;
  }

  function latestDoc() {
    var checks = savedChecks();
    if (!checks.length) return { error: t("job_sheet_status_none") };
    var check = checks[checks.length - 1];
    try {
      return api.buildJobSheet({
        check: check,
        vehicle: vehicleFor(check),
        generatedAt: new Date().toISOString(),
        labels: labels(),
        lang: (window.beeemuuI18n && window.beeemuuI18n.getLang()) || "en"
      });
    } catch (error) {
      return { error: t("job_sheet_status_invalid") };
    }
  }

  function refresh() {
    var doc = latestDoc();
    var ready = !doc.error;
    printButton.disabled = !ready;
    csvButton.disabled = !ready;
    status.textContent = doc.error ? doc.error : t("job_sheet_status_ready");
    return doc;
  }

  function printDoc(doc) {
    var win = window.open("", "_blank");
    if (!win) {
      status.textContent = t("job_sheet_status_popup");
      return;
    }
    win.document.open();
    win.document.write(api.jobSheetHtml(doc));
    win.document.close();
    win.focus();
    win.print();
    status.textContent = t("job_sheet_status_print");
  }

  function downloadCsv(doc) {
    var csv = api.jobSheetCsv(doc);
    var filename = api.jobSheetFilename(doc, "csv");
    var url = null;
    try {
      var blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      url = URL.createObjectURL(blob);
    } catch (_) {
      url = "data:text/csv;charset=utf-8," + encodeURIComponent(csv);
    }
    var link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    if (url && url.indexOf("blob:") === 0) setTimeout(function () { URL.revokeObjectURL(url); }, 0);
    status.textContent = t("job_sheet_status_csv");
  }

  printButton.addEventListener("click", function () {
    var doc = latestDoc();
    if (doc.error) { status.textContent = doc.error; return; }
    printDoc(doc);
  });

  csvButton.addEventListener("click", function () {
    var doc = latestDoc();
    if (doc.error) { status.textContent = doc.error; return; }
    downloadCsv(doc);
  });

  window.addEventListener("beemuu:repair-checks-changed", refresh);
  window.addEventListener("beemuu:langchange", refresh);
  refresh();
})();