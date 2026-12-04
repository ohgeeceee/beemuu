"use strict";

/*
 * Workspace backup and restore — v5.6.0 update 7.
 *
 * One versioned JSON file carries the local records a BeeEmUu installation
 * builds up over time: Garage vehicles, diagnostic cases, repair evidence,
 * service history, investigation stores, gauge layout and installed plugins.
 * Format v2 can also carry the device-local workspace.json preferences as an
 * explicit opt-in.
 *
 * Design rules:
 *  - Restore writes raw, previously validated strings back to the exact
 *    allowlisted storage key or the one allowlisted preference file. It never
 *    merges parsed objects, so no backup can inject properties into live state.
 *  - Allowlist-only keys and filenames; an unknown one refuses the whole file.
 *  - A changed local record defaults to "keep local". Replacing it is an
 *    explicit per-row choice, and every restore writes a pre-restore snapshot
 *    first so it can be undone.
 *  - Exported log files in ~/beeemuu-exports/ stay outside this format.
 *
 * Pure helpers, no DOM. Dual export: CommonJS for node --test, window for
 * the Tauri webview.
 */

(function (root) {
  const FORMAT = "beeemuu.workspace.backup";
  const VERSION = 2;
  const READABLE_VERSIONS = new Set([1, 2]);
  const PRE_RESTORE_KEY = "beeemuu.backup.pre-restore.v1";
  const SESSION_PREFIX = "beeemuu-log-session-";
  const SESSION_KEY_RE = /^beeemuu-log-session-[A-Za-z0-9._:-]{1,64}$/;
  const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
  const MAX_RECORDS = 250;
  const MAX_SESSIONS = 40;
  const MAX_FILES = 4;
  const MAX_FILE_BYTES = 256 * 1024;

  const GROUP_ORDER = [
    "Vehicle workspace",
    "Repair evidence",
    "Investigation data",
    "Layout",
    "Plugins",
    "Preferences",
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
    { key: "beeemuu.shell.v1", label: "Shell preferences", group: "Layout", json: true },
    { key: "beeemuu.plugins.v1", label: "Installed plugins", group: "Plugins", json: true },
    { key: "beeemuu.plugins.marketplace.v1", label: "Marketplace plugins and private data", group: "Plugins", json: true },
  ]);

  const BY_KEY = new Map(CATALOG.map(entry => [entry.key, entry]));

  /* Only the preference file the app already owns. Everything else in
   * ~/beeemuu-exports/ is user data with its own export workflow. */
  const FILES = Object.freeze([
    { name: "workspace.json", label: "BeeEmUu preferences (workspace.json)", group: "Preferences" },
  ]);
  const BY_FILE = new Map(FILES.map(entry => [entry.name, entry]));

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

  function isAllowedFile(name) {
    return BY_FILE.has(name);
  }

  function fileKey(name) {
    return `file:${name}`;
  }

  function isFileKey(key) {
    return typeof key === "string" && key.startsWith("file:") && isAllowedFile(key.slice(5));
  }

  function fileName(key) {
    return key.slice(5);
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
      case "beeemuu.shell.v1":
        return `${value && value.density === "compact" ? "compact" : "comfortable"} density · ${value && value.navCollapsed ? "rail hidden" : "rail shown"}`;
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

  function describeFile(name, raw) {
    if (name !== "workspace.json") return `${bytes(raw)} of text`;
    let value;
    try { value = JSON.parse(raw); } catch (_) { return "Unreadable preferences"; }
    if (!value || typeof value !== "object" || Array.isArray(value)) return "Unreadable preferences";
    const facts = [];
    if (typeof value.theme === "string") facts.push(`${value.theme} theme`);
    if (typeof value.mode === "string") facts.push(`${value.mode} mode`);
    facts.push(`${count(value)} preference key(s)`);
    return facts.join(" · ");
  }

  function canonicalRecords(records) {
    return JSON.stringify(Object.keys(records).sort().map(key => [key, records[key]]));
  }

  function canonicalBundle(records, files, version) {
    if (version === 1) return canonicalRecords(records);
    return JSON.stringify({
      records: Object.keys(records).sort().map(key => [key, records[key]]),
      files: Object.keys(files).sort().map(name => [name, files[name]]),
    });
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

  function fileItemFor(name, raw) {
    const meta = BY_FILE.get(name);
    return {
      key: fileKey(name),
      label: meta.label,
      group: meta.group,
      bytes: bytes(raw),
      summary: describeFile(name, raw),
    };
  }

  /* Build a backup envelope from a Storage-like object. */
  async function build(storage, options) {
    if (!storage || typeof storage.getItem !== "function") throw new Error("Workspace storage is unavailable.");
    const opts = options || {};
    const records = {};
    const files = {};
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

    const suppliedFiles = opts.files || {};
    const fileNames = Object.keys(suppliedFiles);
    if (fileNames.length > MAX_FILES) throw new Error(`A backup carries at most ${MAX_FILES} preference files.`);
    for (const name of fileNames) {
      if (!isAllowedFile(name)) throw new Error(`"${name}" is not a preference file this backup can carry.`);
      const raw = suppliedFiles[name];
      if (typeof raw !== "string") throw new Error(`Preference file "${name}" is not text and cannot be backed up.`);
      const size = bytes(raw);
      if (size > MAX_FILE_BYTES) throw new Error(`Preference file "${name}" exceeds ${formatBytes(MAX_FILE_BYTES)}.`);
      let parsed;
      try { parsed = JSON.parse(raw); } catch (_) { throw new Error(`Preference file "${name}" is not valid JSON.`); }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`Preference file "${name}" is not a JSON object.`);
      }
      total += size;
      files[name] = raw;
      items.push(fileItemFor(name, raw));
    }

    if (!recordCount && !fileNames.length) throw new Error("There are no local records to back up yet.");
    if (recordCount > MAX_RECORDS) throw new Error(`This workspace has more than ${MAX_RECORDS} records; remove saved log sessions before exporting.`);
    if (total > MAX_TOTAL_BYTES) throw new Error(`Workspace records exceed ${formatBytes(MAX_TOTAL_BYTES)}. Remove saved log sessions before exporting.`);

    const checksum = await sha256(canonicalBundle(records, files, VERSION));
    const envelope = {
      format: FORMAT,
      version: VERSION,
      createdAt: opts.now || new Date().toISOString(),
      appVersion: String(opts.appVersion || "unknown"),
      scope: fileNames.length ? "local-records+preferences" : "local-records",
      records,
      files,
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
    if (!READABLE_VERSIONS.has(parsed.version)) {
      return { ok: false, error: `Backup format version ${String(parsed.version)} is not supported by this app version.` };
    }
    if (!parsed.records || typeof parsed.records !== "object" || Array.isArray(parsed.records)) {
      return { ok: false, error: "The backup has no readable record set." };
    }

    const keys = Object.keys(parsed.records);
    if (keys.length > MAX_RECORDS) return { ok: false, error: `The backup contains more than ${MAX_RECORDS} records.` };

    const records = {};
    const files = {};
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

    if (parsed.version === 1) {
      if (parsed.files && typeof parsed.files === "object" && Object.keys(parsed.files).length) {
        return { ok: false, error: "A version 1 backup cannot contain preference files." };
      }
    } else {
      if (parsed.files !== undefined && (parsed.files === null || typeof parsed.files !== "object" || Array.isArray(parsed.files))) {
        return { ok: false, error: "The backup has an unreadable preference-file set." };
      }
      const fileNames = Object.keys(parsed.files || {});
      if (fileNames.length > MAX_FILES) return { ok: false, error: `The backup contains more than ${MAX_FILES} preference files.` };
      for (const name of fileNames) {
        if (!isAllowedFile(name)) return { ok: false, error: `The backup contains an unsupported preference file (${String(name).slice(0, 60)}).` };
        const raw = parsed.files[name];
        if (typeof raw !== "string") return { ok: false, error: `Preference file "${name}" is not text and cannot be restored.` };
        const size = bytes(raw);
        if (size > MAX_FILE_BYTES) return { ok: false, error: `Preference file "${name}" exceeds ${formatBytes(MAX_FILE_BYTES)}.` };
        total += size;
        if (total > MAX_TOTAL_BYTES) return { ok: false, error: `The backup exceeds ${formatBytes(MAX_TOTAL_BYTES)} of records and preferences.` };
        let value;
        try { value = JSON.parse(raw); } catch (_) { return { ok: false, error: `Preference file "${name}" is not valid JSON.` }; }
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          return { ok: false, error: `Preference file "${name}" is not a JSON object.` };
        }
        files[name] = raw;
      }
    }

    if (!Object.keys(records).length && !Object.keys(files).length) {
      return { ok: false, error: "The backup contains no records." };
    }

    let verified = false;
    const integrity = parsed.integrity;
    if (integrity && integrity.algorithm === "SHA-256" && typeof integrity.value === "string") {
      const actual = await sha256(canonicalBundle(records, files, parsed.version));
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
      version: parsed.version,
      createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : null,
      appVersion: typeof parsed.appVersion === "string" ? parsed.appVersion : "unknown",
      scope: Object.keys(files).length ? "local-records+preferences" : "local-records",
      records,
      files,
    };
    return { ok: true, backup, warnings, verified };
  }

  /* Compare a validated backup against current state without writing.
   * options.localFiles maps a preference name to its current text, or to null
   * when the caller confirmed the file is absent. Omit localFiles entirely
   * when the caller cannot read files: those rows stay "unknown". */
  function preview(storage, backup, options) {
    if (!backup || !backup.records) throw new Error("Choose a validated backup before previewing a restore.");
    const opts = options || {};
    const rows = [];
    for (const key of Object.keys(backup.records)) {
      const meta = metadataFor(key);
      const local = storage.getItem(key);
      const status = local === null || local === undefined
        ? "new"
        : local === backup.records[key] ? "identical" : "changed";
      rows.push({
        key,
        kind: "record",
        label: meta.label,
        group: meta.group,
        status,
        localBytes: typeof local === "string" ? bytes(local) : 0,
        backupBytes: bytes(backup.records[key]),
        summary: describe(key, backup.records[key]),
        defaultChecked: status === "new",
      });
    }

    for (const name of Object.keys(backup.files || {})) {
      const meta = BY_FILE.get(name);
      let status = "unknown";
      let localBytes = 0;
      if (opts.localFiles && typeof opts.localFiles === "object") {
        const local = Object.prototype.hasOwnProperty.call(opts.localFiles, name) ? opts.localFiles[name] : null;
        localBytes = typeof local === "string" ? bytes(local) : 0;
        status = local === null || local === undefined
          ? "new"
          : local === backup.files[name] ? "identical" : "changed";
      }
      rows.push({
        key: fileKey(name),
        kind: "file",
        name,
        label: meta.label,
        group: meta.group,
        status,
        localBytes,
        backupBytes: bytes(backup.files[name]),
        summary: describeFile(name, backup.files[name]),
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

  function selectedEntries(backup, keys) {
    const recordKeys = [];
    const fileNames = [];
    const seen = new Set();
    for (const key of keys || []) {
      if (seen.has(key)) continue;
      seen.add(key);
      if (isAllowedKey(key) && backup && backup.records && Object.prototype.hasOwnProperty.call(backup.records, key)) {
        recordKeys.push(key);
      } else if (isFileKey(key) && backup && backup.files && Object.prototype.hasOwnProperty.call(backup.files, fileName(key))) {
        fileNames.push(fileName(key));
      }
    }
    return { records: recordKeys, files: fileNames };
  }

  async function readFileSafe(options, name) {
    if (!options || typeof options.readFile !== "function") throw new Error("Preference files can only be restored in the desktop app.");
    try { return await options.readFile(name); } catch (_) { return null; }
  }

  async function writeFileChecked(options, name, content) {
    if (!options || typeof options.writeFile !== "function") throw new Error("Preference files can only be restored in the desktop app.");
    await options.writeFile(name, content);
    if (typeof options.readFile === "function") {
      const check = await readFileSafe(options, name);
      if (check !== content) throw new Error(`Restore verification failed for "${name}".`);
    }
  }

  /* Restore selected records and preference files. Writes a pre-restore
   * snapshot first, verifies every write, and rolls the whole batch back on
   * failure. */
  async function apply(storage, backup, keys, options) {
    if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
      throw new Error("Workspace storage is unavailable.");
    }
    if (!backup || !backup.records) throw new Error("Choose a validated backup before restoring.");
    const selected = selectedEntries(backup, keys);
    if (!selected.records.length && !selected.files.length) throw new Error("Select at least one record to restore.");
    const opts = options || {};
    if (selected.files.length && typeof opts.writeFile !== "function") {
      throw new Error("Preference files can only be restored in the desktop app.");
    }

    const previousRecords = {};
    for (const key of selected.records) previousRecords[key] = storage.getItem(key);
    const previousFiles = {};
    for (const name of selected.files) previousFiles[name] = await readFileSafe(opts, name);

    const snapshot = {
      version: 2,
      createdAt: new Date().toISOString(),
      note: "Written automatically before a workspace restore. One snapshot is kept; a later restore replaces it.",
      records: previousRecords,
      files: previousFiles,
    };
    try {
      storage.setItem(PRE_RESTORE_KEY, JSON.stringify(snapshot));
    } catch (_) {
      throw new Error("Not enough local storage to save a pre-restore snapshot. Nothing was restored.");
    }

    const writtenRecords = [];
    const writtenFiles = [];
    try {
      for (const key of selected.records) {
        storage.setItem(key, backup.records[key]);
        writtenRecords.push(key);
        if (storage.getItem(key) !== backup.records[key]) throw new Error(`Restore verification failed for "${key}".`);
      }
      for (const name of selected.files) {
        await writeFileChecked(opts, name, backup.files[name]);
        writtenFiles.push(name);
      }
    } catch (error) {
      for (const key of writtenRecords) {
        try {
          if (previousRecords[key] === null || previousRecords[key] === undefined) storage.removeItem(key);
          else storage.setItem(key, previousRecords[key]);
        } catch (_) { /* keep attempting the remaining rollback writes */ }
      }
      for (const name of writtenFiles) {
        try { if (typeof opts.writeFile === "function") await opts.writeFile(name, previousFiles[name] === null || previousFiles[name] === undefined ? "" : previousFiles[name]); }
        catch (_) { /* best effort */ }
      }
      try { storage.removeItem(PRE_RESTORE_KEY); } catch (_) { /* best effort */ }
      throw new Error(`Restore failed and was rolled back: ${error.message}`);
    }

    return {
      restored: selected.records,
      restoredFiles: selected.files,
      preRestoreKey: PRE_RESTORE_KEY,
      snapshotCreatedAt: snapshot.createdAt,
    };
  }

  /* Metadata for the undo affordance; null when no restore has run. */
  function getRestorePoint(storage) {
    try {
      const raw = storage.getItem(PRE_RESTORE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || ![1, 2].includes(parsed.version) || typeof parsed.records !== "object" || parsed.records === null
          || Array.isArray(parsed.records)) return null;
      if (parsed.files !== undefined && (parsed.files === null || typeof parsed.files !== "object" || Array.isArray(parsed.files))) return null;
      return {
        createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : null,
        recordCount: Object.keys(parsed.records).length,
        fileCount: Object.keys(parsed.files || {}).length,
      };
    } catch (_) {
      return null;
    }
  }

  /* Undo the last restore from the pre-restore snapshot. Records that did not
   * exist before are removed again; preference files that did not exist are
   * written empty (the export command cannot delete files). */
  async function restorePreRestore(storage, options) {
    const raw = storage.getItem(PRE_RESTORE_KEY);
    if (!raw) throw new Error("There is no restore to undo.");
    let snapshot;
    try { snapshot = JSON.parse(raw); } catch (_) { throw new Error("The pre-restore snapshot is unreadable and was left untouched."); }
    if (!snapshot || ![1, 2].includes(snapshot.version) || typeof snapshot.records !== "object" || snapshot.records === null
        || Array.isArray(snapshot.records)) {
      throw new Error("The pre-restore snapshot is invalid and was left untouched.");
    }
    const fileSnapshots = snapshot.files || {};
    if (fileSnapshots === null || typeof fileSnapshots !== "object" || Array.isArray(fileSnapshots)) {
      throw new Error("The pre-restore snapshot is invalid and was left untouched.");
    }

    const recordNames = Object.keys(snapshot.records);
    const snapshotFileNames = Object.keys(fileSnapshots);
    for (const key of recordNames) {
      if (!isAllowedKey(key)) throw new Error("The pre-restore snapshot contains an unsupported record key and was left untouched.");
      const value = snapshot.records[key];
      if (value !== null && typeof value !== "string") throw new Error("The pre-restore snapshot contains a non-text record and was left untouched.");
    }
    for (const name of snapshotFileNames) {
      if (!isAllowedFile(name)) throw new Error("The pre-restore snapshot contains an unsupported preference file and was left untouched.");
      const value = fileSnapshots[name];
      if (value !== null && typeof value !== "string") throw new Error("The pre-restore snapshot contains a non-text preference file and was left untouched.");
    }
    if (snapshotFileNames.length && (!options || typeof options.writeFile !== "function")) {
      throw new Error("Preference files can only be restored in the desktop app.");
    }

    /* Capture the current state so a failed undo can put it back. */
    const currentRecords = {};
    for (const key of recordNames) currentRecords[key] = storage.getItem(key);
    const currentFiles = {};
    for (const name of snapshotFileNames) currentFiles[name] = await readFileSafe(options, name);

    const writtenRecords = [];
    const writtenFiles = [];
    try {
      for (const key of recordNames) {
        const value = snapshot.records[key];
        if (value === null) {
          if (typeof storage.removeItem === "function") storage.removeItem(key);
        } else {
          storage.setItem(key, value);
        }
        writtenRecords.push(key);
        if ((storage.getItem(key) ?? null) !== value) throw new Error(`Undo verification failed for "${key}".`);
      }
      for (const name of snapshotFileNames) {
        const value = fileSnapshots[name];
        await writeFileChecked(options, name, value === null ? "" : value);
        writtenFiles.push(name);
      }
    } catch (error) {
      for (const key of writtenRecords) {
        try {
          if (currentRecords[key] === null || currentRecords[key] === undefined) storage.removeItem(key);
          else storage.setItem(key, currentRecords[key]);
        } catch (_) { /* best effort */ }
      }
      for (const name of writtenFiles) {
        try { if (typeof options.writeFile === "function") await options.writeFile(name, currentFiles[name] == null ? "" : currentFiles[name]); }
        catch (_) { /* best effort */ }
      }
      throw new Error(`Undo failed and was rolled back: ${error.message}`);
    }

    try { storage.removeItem(PRE_RESTORE_KEY); } catch (_) { /* best effort */ }
    return { restoredRecords: recordNames, restoredFiles: snapshotFileNames };
  }

  const api = {
    FORMAT, VERSION, READABLE_VERSIONS, PRE_RESTORE_KEY, SESSION_PREFIX,
    MAX_ENTRY_BYTES, MAX_TOTAL_BYTES, MAX_RECORDS, MAX_FILE_BYTES,
    CATALOG, FILES, fileKey,
    build, inspect, preview, apply, getRestorePoint, restorePreRestore,
    describe, describeFile, formatBytes, byteLength: bytes,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root && typeof window !== "undefined") root.BeemuuWorkspaceBackup = api;
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : null));
