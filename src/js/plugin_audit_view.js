"use strict";

// Plugin Sandbox & Permission Audit Inspector (v6.6.0).
// Summarizes installed plugin trust state (pinned authorKey, author signature
// status) alongside session audit events (grants, revocations, refusals, stop).
// Pure dual-export module with textContent-only DOM rendering.

function summarizePluginAudit({ installed = [], auditEvents = [] } = {}) {
  const plugins = (Array.isArray(installed) ? installed : []).map((entry) => {
    const manifest = (entry && entry.manifest) || {};
    const id = String(manifest.id || (entry && entry.id) || "unknown");
    const version = String(manifest.version || (entry && entry.version) || "0.0.0");
    const author = String(manifest.author || "unknown");
    const pinnedKey = typeof (entry && entry.authorKey) === "string" && entry.authorKey.trim()
      ? entry.authorKey.trim()
      : null;
    const capabilities = Array.isArray(manifest.capabilities) ? manifest.capabilities.slice() : [];
    const enabled = Boolean(entry && entry.enabled);
    return { id, version, author, pinnedKey, capabilities, enabled };
  });

  const events = (Array.isArray(auditEvents) ? auditEvents : [])
    .filter((ev) => ev && typeof ev === "object")
    .map((ev) => ({
      type: String(ev.type || ev.action || "event"),
      pluginId: String(ev.pluginId || ev.id || ""),
      capability: ev.capability ? String(ev.capability) : null,
      outcome: String(ev.outcome || ev.reason || "recorded"),
      at: ev.at ? String(ev.at) : null,
    }));

  const refusedCount = events.filter((e) => e.outcome === "refused" || e.outcome === "revoked" || e.outcome === "denied").length;
  const pinnedCount = plugins.filter((p) => Boolean(p.pinnedKey)).length;

  return {
    plugins,
    events,
    summary: `${plugins.length} plugin(s) (${pinnedCount} key-pinned), ${events.length} audit event(s) (${refusedCount} refused/revoked)`,
  };
}

function renderPluginAudit(container, report) {
  if (!container || !report) return;
  container.textContent = "";

  const head = document.createElement("p");
  head.className = "muted";
  head.textContent = report.summary || "No plugin audit data.";
  container.appendChild(head);

  if (Array.isArray(report.plugins) && report.plugins.length > 0) {
    const ul = document.createElement("ul");
    ul.className = "service-bay-list";
    for (const p of report.plugins) {
      const li = document.createElement("li");
      const keyLabel = p.pinnedKey ? `pinned key ${p.pinnedKey}` : "no pinned author key";
      const caps = p.capabilities.length ? p.capabilities.join(", ") : "none";
      li.textContent = `${p.id}@${p.version} (${p.enabled ? "enabled" : "disabled"}) — ${keyLabel} — caps: ${caps}`;
      ul.appendChild(li);
    }
    container.appendChild(ul);
  }

  if (Array.isArray(report.events) && report.events.length > 0) {
    const ul = document.createElement("ul");
    ul.className = "service-bay-list";
    for (const ev of report.events.slice(-20)) {
      const li = document.createElement("li");
      const cap = ev.capability ? ` [${ev.capability}]` : "";
      li.textContent = `${ev.pluginId || "session"}: ${ev.type}${cap} → ${ev.outcome}`;
      ul.appendChild(li);
    }
    container.appendChild(ul);
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { summarizePluginAudit, renderPluginAudit };
}
if (typeof window !== "undefined") {
  window.BeemuuPluginAudit = { summarizePluginAudit, renderPluginAudit };
}
