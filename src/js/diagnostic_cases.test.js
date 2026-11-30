"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const cases = require("./diagnostic_cases.js");

function storage() {
  const values = new Map();
  return {
    values,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

test("cases persist notes and evidence independently for each garage vehicle", () => {
  const store = storage();
  const first = cases.create(store, "car-1", "Cold-start hesitation");
  const caseId = first.activeByVehicle["car-1"];
  cases.updateNotes(store, caseId, "Only happens below 10 C");
  cases.addEvidence(store, caseId, "faults", { module: "DME", dtcs: [{ code: "2A82" }] });
  cases.create(store, "car-2", "Different vehicle");

  const reopened = cases.read(store);
  assert.equal(cases.active(reopened, "car-1").notes, "Only happens below 10 C");
  assert.equal(cases.active(reopened, "car-1").evidence[0].data.dtcs[0].code, "2A82");
  assert.equal(cases.active(reopened, "car-2").title, "Different vehicle");
  cases.select(store, "car-1", caseId);
  assert.equal(cases.active(cases.read(store), "car-1").id, caseId);
});

test("a corrupt case store is reported and never replaced by a write", () => {
  const store = storage();
  store.values.set(cases.STORAGE_KEY, "{truncated");
  assert.match(cases.read(store).error, /left untouched/);
  assert.throws(() => cases.create(store, "car-1", "New case"), /left untouched/);
  assert.throws(() => cases.addEvidence(store, "case-1", "faults", {}), /left untouched/);
  assert.equal(store.values.get(cases.STORAGE_KEY), "{truncated");
});

test("unsupported versions and cross-vehicle selection are refused", () => {
  const store = storage();
  store.values.set(cases.STORAGE_KEY, JSON.stringify({ version: 2, cases: [], activeByVehicle: {} }));
  assert.match(cases.read(store).error, /unsupported version/);
  const fresh = storage();
  const state = cases.create(fresh, "car-1", "One");
  assert.throws(() => cases.select(fresh, "car-2", state.cases[0].id), /selected vehicle/);
});

test("evidence is bounded and invalid entries leave the existing case intact", () => {
  const store = storage();
  const state = cases.create(store, "car-1", "Large capture");
  const id = state.cases[0].id;
  assert.throws(() => cases.addEvidence(store, id, "snapshot", { payload: Array(40).fill("x".repeat(4000)) }), /too large/);
  assert.throws(() => cases.addEvidence(store, id, "unknown", {}), /Unsupported/);
  assert.equal(cases.read(store).cases[0].evidence.length, 0);
});

test("removing a case clears only its selection and preserves other cases", () => {
  const store = storage();
  const first = cases.create(store, "car-1", "First");
  const second = cases.create(store, "car-1", "Second");
  cases.remove(store, second.activeByVehicle["car-1"]);
  const state = cases.read(store);
  assert.equal(state.cases.length, 1);
  assert.equal(state.cases[0].id, first.cases[0].id);
  assert.equal(cases.active(state, "car-1"), null);
});
