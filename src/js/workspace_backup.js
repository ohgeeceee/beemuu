"use strict";

/*
 * Workspace backup and restore — v5.6.0 update 7, slice 1.
 *
 * One versioned JSON file carries the local records a BeeEmUu installation
 * builds up over time: Garage vehicles, diagnostic cases, repair evidence,
 * service history, investigation stores, gauge layout and installed plugins.
 *
 * Design rules:
 *  - Restore writes raw, previously validated strings back to the exact
 *    allowlisted storage key. It never merges parsed objects, so a backup
 *    cannot introduce prototype keys into a live store.
 *  - Unknown storage keys are refused, not ignored: a backup file is not a
 *    general-purpose localStorage writer.
 *  - A changed local record defaults to "keep local". Replacing it is an
 *    explicit per-row choice, and every restore writes a pre-restore
 *    snapshot first.
 *  - Exported log files in ~/beeemuu-exports/ and the device-local
 *    workspace.json preferences are outside this format (see
 *    docs/workspace-backup.md).
 *
 * Pure helpers, no DOM. Dual export: CommonJS for node --test, window for
 * the Tauri webview.
 */

(function (root) {
  const FORMAT = "beeemuu.workspace.backup";
  const VERSION = 1;
  const PRE_RESTORE_KEY = "beeemuu.backup.pre-restore.v1";
  const SESSION_PREFIX = "beeemuu-log-session-";
  const SESSION_KEY_RE = /^beeemuu-log-session-[A-Za-z0-9._:-]{1,64}$/;
  const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
  const MAX_RECORDS = 250;
  const MAX_SESSIONS = 40;

  const GROUP_ORDER = [
    "Vehicle workspace",
    "Repair evidence",
    "Investigation data",
    "Layout",
    "Plugins",
    "Saved sessions",
  ];

  const CATALOG = Object.freeze([
    { key: "beeemuu.garage.v1", label: "My Garage vehicles", group: "Vehicle workspace", json: true },
    { key: "beeemuu.cases.v1", label: "Diagnostic cases", group: "Vehicle workspace", json: true },
    { key: "beeemuu.cbs.v1", label: "CBS service timeline", group: "Vehicle workspace", json: true },
    { key: "beeemuu_service_history_v1", label: "Service history", group: "Vehicle workspace", json: true },
    { key: "beeemuu_vehicle_dossiers_v2", label: "Vehicle dossiers", group: "Vehicle workspace", json: true },
    { key: "beeemuu.repair.checks.v1", label: "Repair comparisons", group: "Repair evidence", json: true },
    { key: "beeemuu.repair.pending.v1", label: "Pending repair baseline", group: "Repair evidence", json: true },
    { key: "beeemuu.drift.v1", label: "Adaptation drift history", group: "Investigation data", json: true },
    { key: "beeemuu.hunt.v1", label: "Parameter hunt findings", group: "Investigation data", json: true },
    { key: "beeemuu.coldstart.v1", label: "Cold-start arming state", group: "Investigation data", json: false },
    { key: "beeemuu.triggers", label: "Log triggers", group: "Investigation data", json: true },
    { key: "beeemuu.mathChannels", label: "Math channels", group: "Investigation data", json: true },
    { key: "beeemuu.workspace", label: "Gauge layout", group: "Layout", json: true },
    { key: "beeemuu.plugins.v1", label: "Installed plugins", group: "Plugins", json: true },
    { key: "beeemuu.plugins.marketplace.v1", label: "Marketplace plugins and private data", group: "Plugins", json: true },
  ]);

  const BY_KEY = new Map(CATALOG.map(entry => [entry.key, entry]));

  function bytes(text) {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text).length;
    return unescape(encodeURIComponent(text)).length;
  }

  function formatBytes(value) {
    const size = Number(value) || 0;
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
    return `${(size / (1024 * 1024)).toFixed(1)} MiB`;
  }

  function keysOf(storage) {
    const keys = [];
    if (storage && typeof storage.length === "number" && typeof storage.key === "function") {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (typeof key === "string") keys.push(key);
      }
    } else if (storage) {
      keys.push(...Object.keys(storage));
    }
    return [...new Set(keys)];
  }

  function isSessionKey(key) {
    return typeof key === "string" && key.startsWith(SESSION_PREFIX) && SESSION_KEY_RE.test(key);
  }

  function isAllowedKey(key) {
    return BY_KEY.has(key) || isSessionKey(key);
  }

  function sessionDate(key) {
    const suffix = key.slice(SESSION_PREFIX.length);
    const stamp = Number(suffix);
    if (Number.isFinite(stamp) && stamp > 0) return new Date(stamp).toLocaleString();
    return suffix;
  }

  function metadataFor(key) {
    if (BY_KEY.has(key)) return BY_KEY.get(key);
    return { key, label: `Saved log session · ${sessionDate(key)}`, group: "Saved sessions", json: true };
  }

  function count(value) {
    if (Array.isArray(value)) return value.length;
    if (value && typeof value === "object") return Object.keys(value).length;
    return 0;
  }

  /* Best-effort, human-readable contents summary. Never used for validation:
   * the authoritative checks are the allowlist and the checksum. */
  function describe(key, raw) {
    if (key === "beeemuu.coldstart.v1") return raw === "armed" ? "Armed for the next cold start" : "Not armed";
    let value;
    try { value = JSON.parse(raw); } catch (_) { return "Unreadable JSON"; }
    switch (key) {
      case "beeemuu.garage.v1": return `${count(value && value.vehicles)} vehicle(s)`;
      case "beeemuu.cases.v1": return `${count(value && value.cases)} diagnostic case(s)`;
      case "beeemuu.cbs.v1": return `${count(value && value.snapshots)} CBS snapshot(s)`;
      case "beeemuu_service_history_v1": return `${count(value)} vehicle record(s)`;
      case "beeemuu_vehicle_dossiers_v2": return `${count(value)} dossier(s)`;
      case "beeemuu.repair.checks.v1": return `${count(value)} saved comparison(s)`;
      case "beeemuu.repair.pending.v1": return value ? "1 pending baseline" : "No baseline";
      case "beeemuu.drift.v1": return `${count(value && value.values)} drift session(s)`;
      case "beeemuu.hunt.v1": return `${count(value)} finding(s)`;
      case "beeemuu.triggers": return `${count(value)} trigger(s)`;
      case "beeemuu.mathChannels": return `${count(value)} channel(s)`;
      case "beeemuu.workspace": return `${count(value && value.gauges)} gauge(s)`;
      case "beeemuu.plugins.v1": return `${count(value)} installed plugin(s)`;
      case "beeemuu.plugins.marketplace.v1": return `${count(value)} marketplace plugin(s)`;
      default:
        if (isSessionKey(key)) {
          const channels = count(value && value.series);
          const samples = Array.isArray(value && value.series)
            ? value.series.reduce((sum, channel) => sum + count(channel && channel.data), 0)
            : 0;
          return `${channels} channel(s) · ${samples} sample(s)`;
        }
        return `${count(value)} item(s)`;
    }
  }

  function canonicalRecords(records) {
    return JSON.stringify(Object.keys(records).sort().map(key => [key, records[key]]));
  }

  function subtleCrypto() {
    if (root && root.crypto && root.crypto.subtle) return root.crypto.subtle;
    try {
      const nodeCrypto = require("node:crypto");
      return nodeCrypto && nodeCrypto.webcrypto ? nodeCrypto.webcrypto.subtle : null;
    } catch (_) {
      return null;
    }
  }

  async function sha256(text) {
    const subtle = subtleCrypto();
    if (!subtle || typeof TextEncoder === "undefined") return null;
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  }

  function itemFor(key, raw) {
    const meta = metadataFor(key);
    return {
      key,
      label: meta.label,
      group: meta.group,
      bytes: bytes(raw),
      summary: describe(key, raw),
    };
  }

  /* Build a backup envelope from a Storage-like object. */
  async function build(storage, options) {
    if (!storage || typeof storage.getItem !== "function") throw new Error("Workspace storage is unavailable.");
    const opts = options || {};
    const records = {};
    const items = [];
    let total = 0;

    for (const entry of CATALOG) {
      const raw = storage.getItem(entry.key);
      if (raw === null || raw === undefined) continue;
      if (typeof raw !== "string") throw new Error(`Saved record "${entry.label}" is not text and cannot be backed up.`);
      const size = bytes(raw);
      if (size > MAX_ENTRY_BYTES) throw new Error(`Saved record "${entry.label}" exceeds ${formatBytes(MAX_ENTRY_BYTES)} and was not included.`);
      total += size;
      records[entry.key] = raw;
      items.push(itemFor(entry.key, raw));
    }

    if (opts.includeSessions) {
      const sessions = keysOf(storage).filter(isSessionKey).sort().slice(0, MAX_SESSIONS);
      for (const key of sessions) {
        const raw = storage.getItem(key);
        if (typeof raw !== "string") continue;
        const size = bytes(raw);
        if (size > MAX_ENTRY_BYTES) throw new Error(`"${sessionDate(key)}" exceeds ${formatBytes(MAX_ENTRY_BYTES)} and was not included. Export it separately from the Logging tab.`);
        total += size;
        records[key] = raw;
        items.push(itemFor(key, raw));
      }
    }

    const recordCount = Object.keys(records).length;
    if (!recordCount) throw new Error("There are no local records to back up yet.");
    if (recordCount > MAX_RECORDS) throw new Error(`This workspace has more than ${MAX_RECORDS} records; remove saved log sessions before exporting.`);
    if (total > MAX_TOTAL_BYTES) throw new Error(`Workspace records exceed ${formatBytes(MAX_TOTAL_BYTES)}. Remove saved log sessions before exporting.`);

    const checksum = await sha256(canonicalRecords(records));
    const envelope = {
      format: FORMAT,
      version: VERSION,
      createdAt: opts.now || new Date().toISOString(),
      appVersion: String(opts.appVersion || "unknown"),
      scope: "local-records",
      records,
      items,
      integrity: checksum ? { algorithm: "SHA-256", value: checksum } : null,
    };
    return envelope;
  }

  /* Parse and validate a backup file. Returns {ok, backup, warnings, verified}
   * or {ok:false, error}. Nothing is written here. */
  async function inspect(text) {
    if (typeof text !== "string" || !text.trim()) return { ok: false, error: "The selected file is empty." };
    let parsed;
    try { parsed = JSON.parse(text); } catch (_) { return { ok: false, error: "The selected file is not valid JSON." }; }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "The selected file is not a BeeEmUu workspace backup." };
    }
    if (parsed.format !== FORMAT) return { ok: false, error: "The selected file is not a BeeEmUu workspace backup." };
    if (parsed.version !== VERSION) {
      return { ok: false, error: `Backup format version ${String(parsed.version)} is not supported by this app version.` };
    }
    if (!parsed.records || typeof parsed.records !== "object" || Array.isArray(parsed.records)) {
      return { ok: false, error: "The backup has no readable record set." };
    }

    const keys = Object.keys(parsed.records);
    if (!keys.length) return { ok: false, error: "The backup contains no records." };
    if (keys.length > MAX_RECORDS) return { ok: false, error: `The backup contains more than ${MAX_RECORDS} records.` };

    const records = {};
    const warnings = [];
    let total = 0;
    let sessions = 0;
    for (const key of keys) {
      if (!isAllowedKey(key)) {
        return { ok: false, error: `The backup contains an unsupported record key (${String(key).slice(0, 60)}).` };
      }
      if (isSessionKey(key)) {
        sessions += 1;
        if (sessions > MAX_SESSIONS) return { ok: false, error: `The backup contains more than ${MAX_SESSIONS} saved log sessions.` };
      }
      const raw = parsed.records[key];
      if (typeof raw !== "string") return { ok: false, error: `Backup record "${key}" is not text and cannot be restored.` };
      const size = bytes(raw);
      if (size > MAX_ENTRY_BYTES) return { ok: false, error: `Backup record "${key}" exceeds ${formatBytes(MAX_ENTRY_BYTES)}.` };
      total += size;
      if (total > MAX_TOTAL_BYTES) return { ok: false, error: `The backup exceeds ${formatBytes(MAX_TOTAL_BYTES)} of records.` };
      const meta = metadataFor(key);
      if (meta.json) {
        try { JSON.parse(raw); } catch (_) { return { ok: false, error: `Backup record "${meta.label}" is not valid JSON.` }; }
      }
      records[key] = raw;
    }

    let verified = false;
    const integrity = parsed.integrity;
    if (integrity && integrity.algorithm === "SHA-256" && typeof integrity.value === "string") {
      const actual = await sha256(canonicalRecords(records));
      if (actual) {
        if (actual !== integrity.value.toLowerCase()) {
          return { ok: false, error: "The backup checksum does not match its contents. The file may be truncated or edited; nothing was restored." };
        }
        verified = true;
      } else {
        warnings.push("This device cannot compute SHA-256, so the backup checksum was not verified.");
      }
    } else {
      warnings.push("This backup has no SHA-256 checksum; its integrity was not verified.");
    }

    const backup = {
      format: FORMAT,
      version: VERSION,
      createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : null,
      appVersion: typeof parsed.appVersion === "string" ? parsed.appVersion : "unknown",
      scope: "local-records",
      records,
    };
    return { ok: true, backup, warnings, verified };
  }

  /* Compare a validated backup against current storage without writing. */
  function preview(storage, backup) {
    if (!backup || !backup.records) throw new Error("Choose a validated backup before previewing a restore.");
    const rows = [];
    for (const key of Object.keys(backup.records)) {
      const meta = metadataFor(key);
      const local = storage.getItem(key);
      const status = local === null || local === undefined
        ? "new"
        : local === backup.records[key] ? "identical" : "changed";
      rows.push({
        key,
        label: meta.label,
        group: meta.group,
        status,
        localBytes: typeof local === "string" ? bytes(local) : 0,
        backupBytes: bytes(backup.records[key]),
        summary: describe(key, backup.records[key]),
        defaultChecked: status === "new",
      });
    }
    const rank = group => {
      const index = GROUP_ORDER.indexOf(group);
      return index === -1 ? GROUP_ORDER.length : index;
    };
    rows.sort((left, right) => rank(left.group) - rank(right.group) || left.label.localeCompare(right.label));
    return rows;
  }

  function selectedKeys(backup, keys) {
    const allowed = backup && backup.records ? backup.records : {};
    return [...new Set(keys || [])].filter(key => isAllowedKey(key) && Object.prototype.hasOwnProperty.call(allowed, key));
  }

  /* Restore selected raw records. Writes a pre-restore snapshot first, verifies
   * every write by reading it back, and rolls the whole batch back on failure. */
  function apply(storage, backup, keys) {
    if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
      throw new Error("Workspace storage is unavailable.");
    }
    if (!backup || !backup.records) throw new Error("Choose a validated backup before restoring.");
    const selected = selectedKeys(backup, keys);
    if (!selected.length) throw new Error("Select at least one record to restore.");

    const previous = {};
    for (const key of selected) previous[key] = storage.getItem(key);

    const snapshot = {
      version: 1,
      createdAt: new Date().toISOString(),
      note: "Written automatically before a workspace restore. One snapshot is kept; a later restore replaces it.",
      records: previous,
    };
    try {
      storage.setItem(PRE_RESTORE_KEY, JSON.stringify(snapshot));
    } catch (_) {
      throw new Error("Not enough local storage to save a pre-restore snapshot. Nothing was restored.");
    }

    const written = [];
    try {
      for (const key of selected) {
        storage.setItem(key, backup.records[key]);
        written.push(key);
        if (storage.getItem(key) !== backup.records[key]) throw new Error(`Restore verification failed for "${key}".`);
      }
    } catch (error) {
      for (const key of written) {
        try {
          if (previous[key] === null || previous[key] === undefined) storage.removeItem(key);
          else storage.setItem(key, previous[key]);
        } catch (_) { /* keep attempting the remaining rollback writes */ }
      }
      try { storage.removeItem(PRE_RESTORE_KEY); } catch (_) { /* best effort */ }
      throw new Error(`Restore failed and was rolled back: ${error.message}`);
    }

    return { restored: selected, preRestoreKey: PRE_RESTORE_KEY, snapshotCreatedAt: snapshot.createdAt };
  }

  const api = {
    FORMAT, VERSION, PRE_RESTORE_KEY, SESSION_PREFIX, MAX_ENTRY_BYTES, MAX_TOTAL_BYTES, MAX_RECORDS,
    CATALOG, build, inspect, preview, apply, describe, formatBytes, byteLength: bytes,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root && typeof window !== "undefined") root.BeemuuWorkspaceBackup = api;
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : null));
