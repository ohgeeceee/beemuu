"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("./marketplace_store.js");

const storage = () => {
  const map = new Map();
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: key => map.delete(key) };
};
const entry = (patch = {}) => ({
  manifest: {
    id: "dtc-explainer", name: "DTC Explainer", version: "1.0.0",
    capabilities: ["read-dtc"], author: "ohgeeceee", description: "Explain codes.",
    category: "diagnostics", official: true, homepage: null, license: "GPL-3.0-only",
  },
  source: "export function activate() {}",
  readme: "# hi",
  enabled: false,
  sha256: "b".repeat(64),
  installedAt: "2026-11-27T00:00:00.000Z",
  ...patch,
});

test("round-trips installed entries without running code", () => {
  const s = storage();
  assert.deepEqual(api.load(s), []);
  const entries = [entry(), entry({ manifest: { ...entry().manifest, id: "other-plugin" }, enabled: true })];
  api.save(s, entries);
  assert.deepEqual(api.load(s), entries);
});

test("rejects corruption, duplicates and invalid shapes on load", () => {
  const s = storage();
  s.setItem(api.STORAGE_KEY, "not json");
  assert.throws(() => api.load(s));
  s.setItem(api.STORAGE_KEY, JSON.stringify([entry(), entry()]));
  assert.throws(() => api.load(s), /Duplicate/);
  s.setItem(api.STORAGE_KEY, JSON.stringify([entry({ sha256: "zz" })]));
  assert.throws(() => api.load(s), /digest/);
  s.setItem(api.STORAGE_KEY, JSON.stringify([entry({ source: "" })]));
  assert.throws(() => api.load(s), /source/);
});

test("caps count, entry size and total size; quota errors surface", () => {
  const s = storage();
  assert.throws(() => api.save(s, Array(21).fill(0).map((_, i) => entry({ manifest: { ...entry().manifest, id: `p-${i}` } }))), /full/);
  assert.throws(() => api.load({
    getItem: () => JSON.stringify([entry({ source: "x".repeat(120001) })]),
  }), /cap/);
  assert.throws(() => api.save({ setItem() { throw new Error("quota"); } }, []), /quota/);
});


test("registry cache round-trips and stays separate from installed storage", () => {
  const s = storage();
  assert.equal(api.loadRegistryCache(s), null); // nothing cached yet
  const entries = [{ id: "dtc-explainer", version: "1.0.0" }];
  api.saveRegistryCache(s, entries, "2026-11-27T10:00:00.000Z");
  assert.deepEqual(api.loadRegistryCache(s), { fetchedAt: "2026-11-27T10:00:00.000Z", entries });
  assert.equal(s.getItem(api.STORAGE_KEY), null); // installed store untouched
  assert.deepEqual(api.load(s), []);
});

test("registry cache load discards corruption instead of throwing", () => {
  const s = storage();
  s.setItem(api.REGISTRY_CACHE_KEY, "not json");
  assert.equal(api.loadRegistryCache(s), null);
  s.setItem(api.REGISTRY_CACHE_KEY, JSON.stringify({ fetchedAt: "2026-11-27T10:00:00.000Z" })); // no entries
  assert.equal(api.loadRegistryCache(s), null);
  s.setItem(api.REGISTRY_CACHE_KEY, JSON.stringify({ entries: [] })); // no timestamp
  assert.equal(api.loadRegistryCache(s), null);
  s.setItem(api.REGISTRY_CACHE_KEY, JSON.stringify([1, 2])); // wrong top-level shape
  assert.equal(api.loadRegistryCache(s), null);
  s.setItem(api.REGISTRY_CACHE_KEY, "x".repeat(256 * 1024 + 1)); // oversized
  assert.equal(api.loadRegistryCache(s), null);
});

test("registry cache save rejects invalid input and surfaces quota errors", () => {
  const s = storage();
  assert.throws(() => api.saveRegistryCache(s, "nope", "2026-11-27T10:00:00.000Z"), /array/);
  assert.throws(() => api.saveRegistryCache(s, [], ""), /timestamp/);
  assert.throws(() => api.saveRegistryCache(s, [{ blob: "x".repeat(300 * 1024) }], "2026-11-27T10:00:00.000Z"), /too large/);
  assert.throws(() => api.saveRegistryCache({ setItem() { throw new Error("quota"); } }, [], "2026-11-27T10:00:00.000Z"), /quota/);
});


test("per-plugin string data round-trips, measures and clears independently", () => {
  const s = storage();
  let entries = [entry({ data: { theme: "dark" } })];
  api.save(s, entries);
  assert.deepEqual(api.load(s), entries);
  assert.equal(api.getPluginData(entries, "dtc-explainer", "theme"), "dark");
  assert.equal(api.getPluginData(entries, "dtc-explainer", "missing"), null);

  entries = api.setPluginData(entries, "dtc-explainer", "note", "hello 🚗");
  assert.equal(api.getPluginData(entries, "dtc-explainer", "note"), "hello 🚗");
  const sizes = api.pluginSizes(entries[0]);
  assert.equal(sizes.dataKeys, 2);
  assert.ok(sizes.packageBytes > 0 && sizes.dataBytes > 0);

  entries = api.removePluginData(entries, "dtc-explainer", "theme");
  assert.equal(api.getPluginData(entries, "dtc-explainer", "theme"), null);
  assert.equal(api.getPluginData(entries, "dtc-explainer", "note"), "hello 🚗");
  entries = api.clearPluginData(entries, "dtc-explainer");
  assert.equal(entries[0].data, undefined);
  assert.equal(api.pluginSizes(entries[0]).dataBytes, 0);
  api.save(s, entries);
  assert.deepEqual(api.load(s), entries);
});

test("plugin data rejects pollution, invalid values and every size bound", () => {
  const entries = [entry()];
  for (const key of ["", "__proto__", "constructor", "prototype", "x".repeat(81)]) {
    assert.throws(() => api.setPluginData(entries, "dtc-explainer", key, "value"), String(key));
  }
  assert.throws(() => api.setPluginData(entries, "dtc-explainer", "key", "x".repeat(16 * 1024 + 1)), /16 KiB/);
  const hundred = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, "v"]));
  assert.throws(() => api.setPluginData([entry({ data: hundred })], "dtc-explainer", "overflow", "v"), /100 keys/);
  const bulky = Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`k${i}`, "x".repeat(16 * 1024)]));
  assert.throws(() => api.setPluginData([entry({ data: bulky })], "dtc-explainer", "overflow", "v"), /64 KiB/);
  assert.throws(() => api.setPluginData(entries, "missing", "key", "value"), /no longer installed/);

  const s = storage();
  s.setItem(api.STORAGE_KEY, JSON.stringify([entry({ data: { key: 42 } })]));
  assert.throws(() => api.load(s), /values must be strings/);
  s.setItem(api.STORAGE_KEY, JSON.stringify([entry({ data: [] })]));
  assert.throws(() => api.load(s), /must be an object/);
});
