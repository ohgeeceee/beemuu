"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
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

const GARAGE = JSON.stringify({ version: 1, activeId: "car-1", vehicles: [{ id: "car-1", label: "E90 335i", vin: "WBAWB73507P000001" }] });
const CASES = JSON.stringify({ version: 1, activeByVehicle: { "car-1": "case-1" }, cases: [{ id: "case-1", vehicleId: "car-1", title: "Hesitation", notes: "Cold only", createdAt: "2026-11-30T00:00:00Z", updatedAt: "2026-11-30T00:00:00Z", evidence: [] }] });

function workspace() {
  return storage({
    "beeemuu.garage.v1": GARAGE,
    "beeemuu.cases.v1": CASES,
    "beeemuu.coldstart.v1": "armed",
    "unrelated.key": "must not be exported",
  });
}

test("build exports allowlisted records with a verifiable checksum and no sessions by default", async () => {
  const store = workspace();
  store.setItem("beeemuu-log-session-1700000000000", JSON.stringify({ series: [{ id: "rpm", data: [1, 2, 3] }] }));
  const built = await backupApi.build(store, { now: "2026-12-03T12:00:00Z", appVersion: "5.5.0" });

  assert.equal(built.format, "beeemuu.workspace.backup");
  assert.equal(built.version, 1);
  assert.equal(built.appVersion, "5.5.0");
  assert.deepEqual(Object.keys(built.records).sort(), ["beeemuu.cases.v1", "beeemuu.coldstart.v1", "beeemuu.garage.v1"]);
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
  const ok = await backupApi.inspect(JSON.stringify(built));
  assert.equal(ok.ok, true);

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

test("apply restores only selected records and keeps a pre-restore snapshot", async () => {
  const built = await backupApi.build(workspace());
  const localCases = JSON.stringify({ version: 1, activeByVehicle: {}, cases: [] });
  const target = storage({ "beeemuu.cases.v1": localCases });

  const result = backupApi.apply(target, built, ["beeemuu.garage.v1", "beeemuu.cases.v1"]);
  assert.deepEqual(result.restored, ["beeemuu.garage.v1", "beeemuu.cases.v1"]);
  assert.equal(target.getItem("beeemuu.garage.v1"), GARAGE);
  assert.equal(target.getItem("beeemuu.cases.v1"), CASES);
  assert.equal(target.getItem("beeemuu.coldstart.v1"), null);

  const snapshot = JSON.parse(target.getItem(backupApi.PRE_RESTORE_KEY));
  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.records["beeemuu.garage.v1"], null);
  assert.equal(snapshot.records["beeemuu.cases.v1"], localCases);
});

test("a failed write rolls the whole batch back and removes the pre-restore snapshot", async () => {
  const built = await backupApi.build(workspace());
  const originalGarage = "old garage";
  const target = storage({ "beeemuu.garage.v1": originalGarage });
  target.failOn((key, value) => key === "beeemuu.cases.v1" && value === CASES);

  assert.throws(
    () => backupApi.apply(target, built, ["beeemuu.garage.v1", "beeemuu.cases.v1"]),
    /rolled back/
  );
  assert.equal(target.getItem("beeemuu.garage.v1"), originalGarage);
  assert.equal(target.getItem("beeemuu.cases.v1"), null);
  assert.equal(target.getItem(backupApi.PRE_RESTORE_KEY), null);
});

test("a pre-restore snapshot that cannot be written aborts before any restore write", () => {
  const built = { records: { "beeemuu.garage.v1": GARAGE } };
  const target = storage({ "beeemuu.garage.v1": "old garage" });
  target.failOn(key => key === backupApi.PRE_RESTORE_KEY);

  assert.throws(() => backupApi.apply(target, built, ["beeemuu.garage.v1"]), /Nothing was restored/);
  assert.equal(target.getItem("beeemuu.garage.v1"), "old garage");
});

test("apply refuses empty selections and unknown keys", () => {
  const built = { records: { "beeemuu.garage.v1": GARAGE } };
  const target = storage();
  assert.throws(() => backupApi.apply(target, built, []), /Select at least one record/);
  assert.throws(() => backupApi.apply(target, built, ["unrelated.key"]), /Select at least one record/);
  assert.throws(() => backupApi.apply(target, built, ["beeemuu.evil"]), /Select at least one record/);
});
