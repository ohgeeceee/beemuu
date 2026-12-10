/* Contribution validator: a submission must be reproducible and traceable.
 * These tests build throwaway submission directories and prove each refusal. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { validate } = require("../../../scripts/validate-contribution.cjs");

const ROOT = path.resolve(__dirname, "../../..");
const COMMIT = "4ee07a540fc6dbc024f4c5384df2280f818ca3f2";

function sha(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function submission(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "beemuu-contribution-"));
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
  return dir;
}

function pluginFiles(overrides) {
  const capture = JSON.stringify({ result: [{ code: "2A82" }] });
  const contribution = {
    schema: 1,
    kind: "plugin",
    id: "example-plugin",
    version: "0.1.0",
    submittedBy: "contributor",
    sourceCommit: COMMIT,
    reproduce: { command: "node scripts/validate-contribution.cjs ." },
    captures: [{ path: "captures/scan.json", sha256: sha(capture) }],
    ...(overrides || {}),
  };
  return {
    "contribution.json": contribution,
    "plugin.json": { id: "example-plugin", name: "Example", version: "0.1.0", capabilities: [] },
    "captures/scan.json": capture,
  };
}

test("a complete plugin submission is accepted", () => {
  const result = validate(submission(pluginFiles()));
  assert.equal(result.ok, true, result.problems.join("; "));
  assert.equal(result.id, "example-plugin");
  assert.equal(result.captures, 1);
});

test("a complete data submission is accepted", () => {
  const payload = JSON.stringify({ entries: [{ code: "2A82" }] });
  const capture = JSON.stringify({ result: [] });
  const result = validate(submission({
    "contribution.json": {
      schema: 1, kind: "data", id: "example-pack", submittedBy: "contributor", sourceCommit: COMMIT,
      reproduce: { command: "node scripts/validate-contribution.cjs ." },
      payload: { path: "payload/dtc.json", sha256: sha(payload) },
      captures: [{ path: "captures/scan.json", sha256: sha(capture) }],
    },
    "payload/dtc.json": payload,
    "captures/scan.json": capture,
  }));
  assert.equal(result.ok, true, result.problems.join("; "));
  assert.equal(result.kind, "data");
});

test("a submission without contribution.json is refused", () => {
  const result = validate(submission({ "plugin.json": { id: "x", version: "1.0.0" } }));
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /contribution\.json is missing/);
});

test("an unknown top-level key is refused instead of ignored", () => {
  const result = validate(submission(pluginFiles({ context: "extra" })));
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /unknown key "context"/);
});

test("the schema version is pinned", () => {
  const result = validate(submission(pluginFiles({ schema: 2 })));
  assert.match(result.problems.join(" "), /schema must be 1/);
});

test("a short or missing source commit is refused", () => {
  const result = validate(submission(pluginFiles({ sourceCommit: "4ee07a5" })));
  assert.match(result.problems.join(" "), /40-character commit sha/);
});

test("a submission with no reproduce command is refused", () => {
  const result = validate(submission(pluginFiles({ reproduce: { tool: "node" } })));
  assert.match(result.problems.join(" "), /reproduce\.command is required/);
});

test("a submission with no captures is refused", () => {
  const result = validate(submission(pluginFiles({ captures: [] })));
  assert.match(result.problems.join(" "), /at least one file/);
});

test("a stale capture digest is refused", () => {
  const files = pluginFiles();
  files["captures/scan.json"] = JSON.stringify({ result: [{ code: "changed" }] });
  const result = validate(submission(files));
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /hashes to/);
});

test("a capture path that escapes the submission is refused", () => {
  const result = validate(submission(pluginFiles({
    captures: [{ path: "../outside.json", sha256: sha("x") }],
  })));
  assert.match(result.problems.join(" "), /escapes the submission directory/);
});

test("plugin.json must agree with the contribution record", () => {
  const files = pluginFiles();
  files["plugin.json"] = { id: "example-plugin", name: "Example", version: "9.9.9", capabilities: [] };
  const result = validate(submission(files));
  assert.match(result.problems.join(" "), /does not match the record/);
});

test("a plugin cannot declare a capability the app does not know", () => {
  const files = pluginFiles();
  files["plugin.json"] = { id: "example-plugin", name: "Example", version: "0.1.0", capabilities: ["root-shell"] };
  const result = validate(submission(files));
  assert.match(result.problems.join(" "), /unknown capability "root-shell"/);
});

test("a plugin may declare a real capability", () => {
  const files = pluginFiles();
  files["plugin.json"] = { id: "example-plugin", name: "Example", version: "0.1.0", capabilities: ["read-dtc"] };
  const result = validate(submission(files));
  assert.equal(result.ok, true, result.problems.join("; "));
});

test("a data submission without a payload is refused", () => {
  const capture = JSON.stringify({});
  const result = validate(submission({
    "contribution.json": {
      schema: 1, kind: "data", id: "pack", submittedBy: "c", sourceCommit: COMMIT,
      reproduce: { command: "node x" },
      captures: [{ path: "captures/scan.json", sha256: sha(capture) }],
    },
    "captures/scan.json": capture,
  }));
  assert.match(result.problems.join(" "), /needs a payload/);
});

test("a payload whose bytes do not match is refused", () => {
  const capture = JSON.stringify({});
  const result = validate(submission({
    "contribution.json": {
      schema: 1, kind: "data", id: "pack", submittedBy: "c", sourceCommit: COMMIT,
      reproduce: { command: "node x" },
      payload: { path: "payload/dtc.json", sha256: sha("not the file") },
      captures: [{ path: "captures/scan.json", sha256: sha(capture) }],
    },
    "captures/scan.json": capture,
    "payload/dtc.json": JSON.stringify({ entries: [] }),
  }));
  assert.match(result.problems.join(" "), /does not match its recorded digest/);
});

test("the templates shipped in the repo stay valid", () => {
  for (const template of ["templates/contribution/plugin", "templates/contribution/data"]) {
    const result = validate(path.join(ROOT, template));
    assert.equal(result.ok, true, `${template}: ${result.problems.join("; ")}`);
  }
});

test("a directory that does not exist is refused, not thrown", () => {
  const result = validate(path.join(os.tmpdir(), "beemuu-does-not-exist-" + Date.now()));
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /not a directory/);
});
