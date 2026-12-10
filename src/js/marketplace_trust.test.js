/* Publisher and permission review — the verdicts a user sees before an update
 * replaces an installed package. Pure model, pure expectations. */
const test = require("node:test");
const assert = require("node:assert/strict");
const Trust = require("./marketplace_trust.js");

const DIGEST_A = "a".repeat(64);
const DIGEST_B = "b".repeat(64);

function installed(overrides) {
  return {
    manifest: {
      id: "com.example.dtc-reader",
      name: "Fault reader",
      version: "1.0.0",
      capabilities: ["read-dtc"],
      author: "Example Author",
      official: true,
    },
    source: "export function activate() {}",
    enabled: true,
    sha256: DIGEST_A,
    installedAt: "2026-12-01T00:00:00.000Z",
    ...(overrides || {}),
  };
}

function candidate(overrides) {
  return {
    id: "com.example.dtc-reader",
    name: "Fault reader",
    version: "1.1.0",
    author: "Example Author",
    official: true,
    capabilities: ["read-dtc"],
    download: { url: "https://github.com/example/releases/dtc.zip", sha256: DIGEST_B },
    ...(overrides || {}),
  };
}

test("a new install has nothing to review", () => {
  const verdict = Trust.review(null, candidate());
  assert.equal(verdict.status, "install");
  assert.equal(verdict.level, Trust.LEVELS.ROUTINE);
  assert.equal(verdict.requiresReview, false);
  assert.deepEqual(verdict.changes, []);
});

test("the same version and bytes is already installed", () => {
  const current = installed({ sha256: DIGEST_B });
  const verdict = Trust.review(current, candidate({ version: "1.0.0" }));
  assert.equal(verdict.status, "same");
  assert.equal(verdict.requiresReview, false);
  assert.match(verdict.summary, /already installed, byte for byte/);
});

test("a routine upgrade that keeps publisher and permissions needs no review", () => {
  const verdict = Trust.review(installed(), candidate());
  assert.equal(verdict.status, "update");
  assert.equal(verdict.level, Trust.LEVELS.ROUTINE);
  assert.equal(verdict.requiresReview, false);
  assert.match(verdict.summary, /routine update/i);
  const upgrade = verdict.changes.find(change => change.kind === "upgrade");
  assert.deepEqual([upgrade.from, upgrade.to], ["1.0.0", "1.1.0"]);
});

test("a new permission forces review and names the capability verbatim", () => {
  const verdict = Trust.review(installed(), candidate({ capabilities: ["read-dtc", "read-vin"] }));
  assert.equal(verdict.level, Trust.LEVELS.REVIEW);
  assert.equal(verdict.requiresReview, true);
  const added = verdict.changes.filter(change => change.kind === "capability-added");
  assert.deepEqual(added.map(change => change.capability), ["read-vin"]);
  assert.match(added[0].message, /"read-vin"/);
  /* The model reports names; it does not decide whether one is grantable. */
  assert.equal(Object.prototype.hasOwnProperty.call(added[0], "granted"), false);
});

test("dropping a permission is reported but is not a review item", () => {
  const current = installed();
  current.manifest.capabilities = ["read-dtc", "read-vin"];
  const verdict = Trust.review(current, candidate());
  assert.equal(verdict.requiresReview, false, "asking for less is not a reason to block");
  const removed = verdict.changes.find(change => change.kind === "capability-removed");
  assert.equal(removed.capability, "read-vin");
  assert.match(removed.message, /no longer asks/);
});

test("a changed publisher forces review and names both publishers", () => {
  const verdict = Trust.review(installed(), candidate({ author: "Someone Else" }));
  assert.equal(verdict.level, Trust.LEVELS.REVIEW);
  const change = verdict.changes.find(item => item.kind === "publisher-changed");
  assert.match(change.message, /Example Author/);
  assert.match(change.message, /Someone Else/);
});

test("losing official status forces review", () => {
  const verdict = Trust.review(installed(), candidate({ official: false }));
  assert.equal(verdict.requiresReview, true);
  assert.ok(verdict.changes.some(change => change.kind === "official-dropped"));
});

test("a downgrade forces review and says so", () => {
  const current = installed();
  current.manifest.version = "2.0.0";
  const verdict = Trust.review(current, candidate({ version: "1.9.9" }));
  assert.equal(verdict.status, "downgrade");
  assert.equal(verdict.requiresReview, true);
  const change = verdict.changes.find(item => item.kind === "downgrade");
  assert.match(change.message, /downgrade/);
});

test("the same version with different bytes forces review", () => {
  const verdict = Trust.review(installed(), candidate({ version: "1.0.0" }));
  assert.equal(verdict.status, "repackaged");
  assert.equal(verdict.requiresReview, true);
  assert.ok(verdict.changes.some(change => change.kind === "repackaged"));
});

test("a moved download host forces review", () => {
  const current = installed({ downloadUrl: "https://github.com/example/releases/dtc.zip" });
  const verdict = Trust.review(current, candidate({
    download: { url: "https://cdn.somewhere-else.example/dtc.zip", sha256: DIGEST_B },
  }));
  assert.equal(verdict.requiresReview, true);
  const change = verdict.changes.find(item => item.kind === "download-host-changed");
  assert.match(change.message, /cdn\.somewhere-else\.example/);
});

test("a host change is invisible when the installed copy never recorded its URL", () => {
  /* Older installed records carry no download URL; the model must not invent
   * a change from missing data. */
  const verdict = Trust.review(installed(), candidate({
    download: { url: "https://cdn.somewhere-else.example/dtc.zip", sha256: DIGEST_B },
  }));
  assert.equal(verdict.changes.some(change => change.kind === "download-host-changed"), false);
});

test("a package for a different plugin is refused, not reviewed", () => {
  const verdict = Trust.review(installed(), candidate({ id: "com.example.other" }));
  assert.equal(verdict.status, "refused");
  assert.equal(verdict.level, Trust.LEVELS.REFUSED);
  assert.equal(verdict.refusal.code, "different-plugin");
  assert.deepEqual(Trust.describe(verdict), [verdict.refusal.message]);
});

test("a malformed candidate is refused instead of compared", () => {
  for (const bad of [null, undefined, {}, { id: "x" }, { version: "1.0.0" }]) {
    const verdict = Trust.review(candidate(), bad);
    assert.equal(verdict.level, Trust.LEVELS.REFUSED, `expected a refusal for ${JSON.stringify(bad)}`);
    assert.equal(verdict.refusal.code, "not-an-update");
  }
});

test("describe() returns one plain-text line per change", () => {
  const verdict = Trust.review(installed(), candidate({ capabilities: ["read-dtc", "read-vin"], author: "New Owner" }));
  const lines = Trust.describe(verdict);
  assert.equal(lines.length, verdict.changes.length);
  assert.ok(lines.every(line => typeof line === "string" && line.length > 10));
});

test("capabilityDelta reports added, removed and unchanged", () => {
  const delta = Trust.capabilityDelta(
    { capabilities: ["read-dtc", "read-vin"] },
    { capabilities: ["read-dtc", "live-data"] },
  );
  assert.deepEqual(delta.added, ["live-data"]);
  assert.deepEqual(delta.removed, ["read-vin"]);
  assert.deepEqual(delta.unchanged, ["read-dtc"]);
});

test("compareVersions orders numerically, not lexically", () => {
  assert.equal(Trust.compareVersions("1.10.0", "1.9.0"), 1);
  assert.equal(Trust.compareVersions("1.0.0", "1.0.0"), 0);
  assert.equal(Trust.compareVersions("0.9.9", "1.0.0"), -1);
});

test("the installed record may be passed in either shape", () => {
  const flat = { id: "com.example.dtc-reader", version: "1.0.0", author: "Example Author", capabilities: ["read-dtc"], sha256: DIGEST_A };
  const verdict = Trust.review(flat, candidate());
  assert.equal(verdict.status, "update");
  assert.equal(verdict.requiresReview, false);
});
