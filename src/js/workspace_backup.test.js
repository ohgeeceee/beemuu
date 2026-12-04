"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const backupApi = require("./workspace_backup.js");

function storage(initial) {
  const values = new Map(Object.entries(initial || {}));
  let failure = null;
  return {
    values,
    failOn(predicate) { failure = predicate; },
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) {
      if (typeof value !== "string") throw new Error("storage only accepts strings");
      if (failure && failure(key, value)) throw new Error("QuotaExceededError");
      values.set(key, value);
    },
    removeItem(key) { values.delete(key); },
  };
}

function disk(initial) {
  const files = new Map(Object.entries(initial || {}));
  return {
    files,
    options: {
      readFile: async name => {
        if (!files.has(name)) throw new Error("file not found");
        return files.get(name);
      },
      writeFile: async (name, content) => { files.set(name, content); },
    },
  };
}

const GARAGE = JSON.stringify({ version: 1, activeId: "car-1", vehicles: [{ id: "car-1", label: "E90 335i", vin: "WBAWB73507P000001" }] });
const CASES = JSON.stringify({ version: 1, activeByVehicle: { "car-1": "case-1" }, cases: [{ id: "case-1", vehicleId: "car-1", title: "Hesitation", notes: "Cold only", createdAt: "2026-11-30T00:00:00Z", updatedAt: "2026-11-30T00:00:00Z", evidence: [] }] });
const PREFS = JSON.stringify({ version: 1, theme: "dark", mode: "advanced", activeTab: "info" });
const OLD_PREFS = JSON.stringify({ version: 1, theme: "light", mode: "basic" });

function workspace() {
  return storage({
    "beeemuu.garage.v1": GARAGE,
    "beeemuu.cases.v1": CASES,
    "beeemuu.coldstart.v1": "armed",
    "unrelated.key": "must not be exported",
  });
}

function legacyV1(records) {
  const canonical = JSON.stringify(Object.keys(records).sort().map(key => [key, records[key]]));
  return {
    format: backupApi.FORMAT,
    version: 1,
    createdAt: "2026-12-01T00:00:00Z",
    appVersion: "5.5.0",
    scope: "local-records",
    records,
    integrity: { algorithm: "SHA-256", value: createHash("sha256").update(canonical, "utf8").digest("hex") },
  };
}

test("build exports allowlisted records with a verifiable checksum and no sessions by default", async () => {
  const store = workspace();
  store.setItem("beeemuu-log-session-1700000000000", JSON.stringify({ series: [{ id: "rpm", data: [1, 2, 3] }] }));
  const built = await backupApi.build(store, { now: "2026-12-03T12:00:00Z", appVersion: "5.5.0" });

  assert.equal(built.format, "beeemuu.workspace.backup");
  assert.equal(built.version, 2);
  assert.equal(built.appVersion, "5.5.0");
  assert.equal(built.scope, "local-records");
  assert.deepEqual(Object.keys(built.records).sort(), ["beeemuu.cases.v1", "beeemuu.coldstart.v1", "beeemuu.garage.v1"]);
  assert.deepEqual(built.files, {});
  assert.equal(built.records["unrelated.key"], undefined);
  assert.equal(built.records["beeemuu-log-session-1700000000000"], undefined);
  assert.equal(built.integrity.algorithm, "SHA-256");

  const checked = await backupApi.inspect(JSON.stringify(built));
  assert.equal(checked.ok, true);
  assert.equal(checked.verified, true);
  assert.deepEqual(checked.warnings, []);
  assert.equal(checked.backup.records["beeemuu.garage.v1"], GARAGE);
});

test("saved log sessions are opt-in and described by channel and sample counts", async () => {
  const store = workspace();
  store.setItem("beeemuu-log-session-1700000000000", JSON.stringify({ series: [{ id: "rpm", data: [1, 2, 3] }, { id: "coolant", data: [90] }] }));
  const built = await backupApi.build(store, { includeSessions: true });
  assert.ok(built.records["beeemuu-log-session-1700000000000"]);
  const item = built.items.find(entry => entry.key === "beeemuu-log-session-1700000000000");
  assert.equal(item.group, "Saved sessions");
  assert.match(item.summary, /2 channel\(s\) · 4 sample\(s\)/);
});

test("preference files are an explicit opt-in and their checksum covers both records and files", async () => {
  const built = await backupApi.build(workspace(), { files: { "workspace.json": PREFS } });
  assert.equal(built.scope, "local-records+preferences");
  assert.equal(built.files["workspace.json"], PREFS);
  const item = built.items.find(entry => entry.key === "file:workspace.json");
  assert.equal(item.group, "Preferences");
  assert.match(item.summary, /dark theme · advanced mode · 4 preference key/);

  const checked = await backupApi.inspect(JSON.stringify(built));
  assert.equal(checked.ok, true);
  assert.equal(checked.verified, true);
  assert.equal(checked.backup.files["workspace.json"], PREFS);

  const tampered = JSON.parse(JSON.stringify(built));
  tampered.files["workspace.json"] = JSON.stringify({ theme: "light" });
  const bad = await backupApi.inspect(JSON.stringify(tampered));
  assert.equal(bad.ok, false);
  assert.match(bad.error, /checksum does not match/);
});

test("build and inspect refuse unknown, malformed, and oversized preference files", async () => {
  await assert.rejects(
    () => backupApi.build(workspace(), { files: { "secrets.txt": "{}" } }),
    /not a preference file/
  );
  await assert.rejects(
    () => backupApi.build(workspace(), { files: { "workspace.json": "{truncated" } }),
    /not valid JSON/
  );
  await assert.rejects(
    () => backupApi.build(workspace(), { files: { "workspace.json": JSON.stringify({ blob: "x".repeat(backupApi.MAX_FILE_BYTES) }) } }),
    /exceeds/
  );

  const built = await backupApi.build(workspace(), { files: { "workspace.json": PREFS } });
  const injected = JSON.parse(JSON.stringify(built));
  injected.files["other.json"] = "{}";
  injected.integrity = null;
  const bad = await backupApi.inspect(JSON.stringify(injected));
  assert.equal(bad.ok, false);
  assert.match(bad.error, /unsupported preference file/);
});

test("inspect still accepts a version 1 backup but refuses preference files in it", async () => {
  const legacy = legacyV1({ "beeemuu.garage.v1": GARAGE });
  const checked = await backupApi.inspect(JSON.stringify(legacy));
  assert.equal(checked.ok, true);
  assert.equal(checked.backup.version, 1);
  assert.deepEqual(checked.backup.files, {});

  const withFiles = legacyV1({ "beeemuu.garage.v1": GARAGE });
  withFiles.files = { "workspace.json": PREFS };
  const bad = await backupApi.inspect(JSON.stringify(withFiles));
  assert.equal(bad.ok, false);
  assert.match(bad.error, /version 1 backup cannot contain/);
});

test("inspect refuses a tampered checksum, unknown keys, and unsupported versions", async () => {
  const built = await backupApi.build(workspace());
  const text = JSON.stringify(built);

  const tampered = JSON.parse(text);
  tampered.records["beeemuu.garage.v1"] = JSON.stringify({ version: 1, activeId: null, vehicles: [] });
  const badChecksum = await backupApi.inspect(JSON.stringify(tampered));
  assert.equal(badChecksum.ok, false);
  assert.match(badChecksum.error, /checksum does not match/);

  const unknown = JSON.parse(text);
  unknown.records["beeemuu.evil"] = "{}";
  const badKey = await backupApi.inspect(JSON.stringify(unknown));
  assert.equal(badKey.ok, false);
  assert.match(badKey.error, /unsupported record key/);

  const future = JSON.parse(text);
  future.version = 99;
  const badVersion = await backupApi.inspect(JSON.stringify(future));
  assert.equal(badVersion.ok, false);
  assert.match(badVersion.error, /version 99/);

  const notBackup = await backupApi.inspect(JSON.stringify({ hello: "world" }));
  assert.equal(notBackup.ok, false);
  assert.match(notBackup.error, /not a BeeEmUu workspace backup/);
});

test("a plain-string store such as cold-start arming is accepted, malformed JSON is refused", async () => {
  const built = await backupApi.build(workspace());
  const checked = await backupApi.inspect(JSON.stringify(built));
  assert.equal(checked.ok, true);

  const broken = JSON.parse(JSON.stringify(built));
  broken.records["beeemuu.cases.v1"] = "{truncated";
  const bad = await backupApi.inspect(JSON.stringify(broken));
  assert.equal(bad.ok, false);
  assert.match(bad.error, /not valid JSON/);
});

test("preview marks new, identical, and changed records and only pre-checks new ones", async () => {
  const source = workspace();
  const built = await backupApi.build(source);

  const target = storage({
    "beeemuu.garage.v1": GARAGE,
    "beeemuu.cases.v1": JSON.stringify({ version: 1, activeByVehicle: {}, cases: [] }),
  });
  const rows = backupApi.preview(target, built);
  const byKey = Object.fromEntries(rows.map(row => [row.key, row]));

  assert.equal(byKey["beeemuu.garage.v1"].status, "identical");
  assert.equal(byKey["beeemuu.garage.v1"].defaultChecked, false);
  assert.equal(byKey["beeemuu.cases.v1"].status, "changed");
  assert.equal(byKey["beeemuu.cases.v1"].defaultChecked, false);
  assert.equal(byKey["beeemuu.coldstart.v1"].status, "new");
  assert.equal(byKey["beeemuu.coldstart.v1"].defaultChecked, true);
  assert.match(byKey["beeemuu.garage.v1"].summary, /1 vehicle/);
});

test("preview file rows stay unknown without a file reader and classify when one is supplied", async () => {
  const built = await backupApi.build(workspace(), { files: { "workspace.json": PREFS } });
  const target = storage({ "beeemuu.garage.v1": GARAGE });

  const unknownRow = backupApi.preview(target, built).find(row => row.key === "file:workspace.json");
  assert.equal(unknownRow.status, "unknown");
  assert.equal(unknownRow.defaultChecked, false);

  const newRow = backupApi.preview(target, built, { localFiles: {} }).find(row => row.key === "file:workspace.json");
  assert.equal(newRow.status, "new");
  assert.equal(newRow.defaultChecked, true);

  const sameRow = backupApi.preview(target, built, { localFiles: { "workspace.json": PREFS } }).find(row => row.key === "file:workspace.json");
  assert.equal(sameRow.status, "identical");

  const changedRow = backupApi.preview(target, built, { localFiles: { "workspace.json": OLD_PREFS } }).find(row => row.key === "file:workspace.json");
  assert.equal(changedRow.status, "changed");
  assert.equal(changedRow.defaultChecked, false);
});

test("apply restores only selected records and keeps a pre-restore snapshot", async () => {
  const built = await backupApi.build(workspace());
  const localCases = JSON.stringify({ version: 1, activeByVehicle: {}, cases: [] });
  const target = storage({ "beeemuu.cases.v1": localCases });

  const result = await backupApi.apply(target, built, ["beeemuu.garage.v1", "beeemuu.cases.v1"]);
  assert.deepEqual(result.restored, ["beeemuu.garage.v1", "beeemuu.cases.v1"]);
  assert.equal(target.getItem("beeemuu.garage.v1"), GARAGE);
  assert.equal(target.getItem("beeemuu.cases.v1"), CASES);
  assert.equal(target.getItem("beeemuu.coldstart.v1"), null);

  const snapshot = JSON.parse(target.getItem(backupApi.PRE_RESTORE_KEY));
  assert.equal(snapshot.version, 2);
  assert.equal(snapshot.records["beeemuu.garage.v1"], null);
  assert.equal(snapshot.records["beeemuu.cases.v1"], localCases);
});

test("a failed write rolls the whole batch back and removes the pre-restore snapshot", async () => {
  const built = await backupApi.build(workspace());
  const originalGarage = "old garage";
  const target = storage({ "beeemuu.garage.v1": originalGarage });
  target.failOn((key, value) => key === "beeemuu.cases.v1" && value === CASES);

  await assert.rejects(
    () => backupApi.apply(target, built, ["beeemuu.garage.v1", "beeemuu.cases.v1"]),
    /rolled back/
  );
  assert.equal(target.getItem("beeemuu.garage.v1"), originalGarage);
  assert.equal(target.getItem("beeemuu.cases.v1"), null);
  assert.equal(target.getItem(backupApi.PRE_RESTORE_KEY), null);
});

test("a pre-restore snapshot that cannot be written aborts before any restore write", async () => {
  const built = { records: { "beeemuu.garage.v1": GARAGE }, files: {} };
  const target = storage({ "beeemuu.garage.v1": "old garage" });
  target.failOn(key => key === backupApi.PRE_RESTORE_KEY);

  await assert.rejects(() => backupApi.apply(target, built, ["beeemuu.garage.v1"]), /Nothing was restored/);
  assert.equal(target.getItem("beeemuu.garage.v1"), "old garage");
});

test("apply refuses empty selections and unknown keys", async () => {
  const built = { records: { "beeemuu.garage.v1": GARAGE }, files: {} };
  const target = storage();
  await assert.rejects(() => backupApi.apply(target, built, []), /Select at least one record/);
  await assert.rejects(() => backupApi.apply(target, built, ["unrelated.key"]), /Select at least one record/);
  await assert.rejects(() => backupApi.apply(target, built, ["beeemuu.evil"]), /Select at least one record/);
});

test("restoring a preference file snapshots the old file and undo puts records and preferences back", async () => {
  const built = await backupApi.build(workspace(), { files: { "workspace.json": PREFS } });
  const target = storage({ "beeemuu.garage.v1": "old garage" });
  const files = disk({ "workspace.json": OLD_PREFS });

  const result = await backupApi.apply(
    target,
    built,
    ["beeemuu.garage.v1", "file:workspace.json"],
    files.options
  );
  assert.deepEqual(result.restored, ["beeemuu.garage.v1"]);
  assert.deepEqual(result.restoredFiles, ["workspace.json"]);
  assert.equal(target.getItem("beeemuu.garage.v1"), GARAGE);
  assert.equal(files.files.get("workspace.json"), PREFS);

  const snapshot = JSON.parse(target.getItem(backupApi.PRE_RESTORE_KEY));
  assert.equal(snapshot.files["workspace.json"], OLD_PREFS);

  const point = backupApi.getRestorePoint(target);
  assert.equal(point.recordCount, 1);
  assert.equal(point.fileCount, 1);

  await backupApi.restorePreRestore(target, files.options);
  assert.equal(target.getItem("beeemuu.garage.v1"), "old garage");
  assert.equal(files.files.get("workspace.json"), OLD_PREFS);
  assert.equal(target.getItem(backupApi.PRE_RESTORE_KEY), null);
  assert.equal(backupApi.getRestorePoint(target), null);
});

test("a preference-file write failure rolls back both records and the file", async () => {
  const built = await backupApi.build(workspace(), { files: { "workspace.json": PREFS } });
  const target = storage({ "beeemuu.garage.v1": "old garage" });
  const files = disk({ "workspace.json": OLD_PREFS });
  const options = {
    readFile: files.options.readFile,
    writeFile: async () => { throw new Error("disk full"); },
  };

  await assert.rejects(
    () => backupApi.apply(target, built, ["beeemuu.garage.v1", "file:workspace.json"], options),
    /rolled back/
  );
  assert.equal(target.getItem("beeemuu.garage.v1"), "old garage");
  assert.equal(files.files.get("workspace.json"), OLD_PREFS);
  assert.equal(target.getItem(backupApi.PRE_RESTORE_KEY), null);
});

test("undo refuses an absent, corrupt, or unknown-key snapshot", async () => {
  const empty = storage();
  await assert.rejects(() => backupApi.restorePreRestore(empty), /no restore to undo/);

  const corrupt = storage({ [backupApi.PRE_RESTORE_KEY]: "{truncated" });
  await assert.rejects(() => backupApi.restorePreRestore(corrupt), /unreadable/);
  assert.equal(corrupt.getItem(backupApi.PRE_RESTORE_KEY), "{truncated");

  const unknown = storage({
    [backupApi.PRE_RESTORE_KEY]: JSON.stringify({ version: 2, records: { "beeemuu.evil": "{}" }, files: {} }),
  });
  await assert.rejects(() => backupApi.restorePreRestore(unknown), /unsupported record key/);
  assert.ok(unknown.getItem(backupApi.PRE_RESTORE_KEY));
});

test("the shell preference store travels with a backup and reads back summarised", async () => {
  const store = storage({
    "beeemuu.shell.v1": JSON.stringify({ navCollapsed: true, density: "compact", paletteSeen: true }),
  });
  const built = await backupApi.build(store);
  assert.equal(built.records["beeemuu.shell.v1"], store.getItem("beeemuu.shell.v1"));

  const item = built.items.find(entry => entry.key === "beeemuu.shell.v1");
  assert.equal(item.group, "Layout");
  assert.equal(item.label, "Shell preferences");
  assert.match(item.summary, /compact density · rail hidden/);

  const checked = await backupApi.inspect(JSON.stringify(built));
  assert.equal(checked.ok, true);
  assert.equal(checked.verified, true);

  const rows = backupApi.preview(storage(), built);
  assert.equal(rows.find(row => row.key === "beeemuu.shell.v1").status, "new");
});
