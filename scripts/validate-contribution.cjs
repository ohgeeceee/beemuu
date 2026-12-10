#!/usr/bin/env node
/* Contribution validator (update 10).
 *
 * A contribution to the plugin or community-data programme has to be
 * reproducible and traceable: what it is, which commit it came from, how to
 * reproduce it, and which capture files back it up — with digests that still
 * match. This checks a submission directory against that contract.
 *
 *   node scripts/validate-contribution.cjs <dir> [<dir> ...]
 *
 * Exits 1 and prints one line per problem. It is intentionally strict and
 * fail-closed: unknown keys, paths that escape the directory, a stale digest,
 * or a capability the app does not know all refuse the submission.
 *
 * The capability vocabulary is read from src/js/plugin_capabilities.js rather
 * than copied, so a contribution cannot be validated against a different list
 * than the one the app enforces.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const REPO_ROOT = path.resolve(__dirname, "..");

const TOP_LEVEL_KEYS = [
  "schema", "kind", "id", "version", "submittedBy", "sourceCommit",
  "reproduce", "captures", "payload", "notes",
];
const REPRODUCE_KEYS = ["command", "tool", "notes"];
const CAPTURE_KEYS = ["path", "sha256", "chassis", "note"];
const PAYLOAD_KEYS = ["path", "sha256"];

const SLUG = /^[a-z0-9][a-z0-9-]{1,63}$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const SHA256 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;

function sha256Of(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/* Windows-safe containment check: resolve, then compare path segments. */
function safeJoin(root, declared) {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, String(declared || ""));
  const relativePath = path.relative(resolvedRoot, resolved);
  if (!relativePath || relativePath.startsWith("..") || path.isAbsolute(relativePath)) return null;
  return resolved;
}

function knownCapabilities() {
  const module = require(path.join(REPO_ROOT, "src", "js", "plugin_capabilities.js"));
  const sources = [module.GRANTABLE, module.RESERVED].filter(value => value && typeof value === "object");
  const names = sources.flatMap(value => (Array.isArray(value) ? value : Object.keys(value)));
  if (!names.length) throw new Error("plugin_capabilities.js exposes no capability list to validate against.");
  return new Set(names);
}

function validate(dirPath, options) {
  const opts = options || {};
  const problems = [];
  const fail = message => problems.push(message);
  const root = path.resolve(dirPath);

  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return { ok: false, id: null, problems: [`${dirPath}: not a directory`] };
  }

  const contributionPath = path.join(root, "contribution.json");
  if (!fs.existsSync(contributionPath)) {
    return { ok: false, id: null, problems: [`${dirPath}: contribution.json is missing`] };
  }

  let record;
  try {
    record = JSON.parse(fs.readFileSync(contributionPath, "utf8"));
  } catch (error) {
    return { ok: false, id: null, problems: [`${dirPath}: contribution.json does not parse (${error.message})`] };
  }
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    return { ok: false, id: null, problems: [`${dirPath}: contribution.json must be an object`] };
  }

  for (const key of Object.keys(record)) {
    if (!TOP_LEVEL_KEYS.includes(key)) fail(`unknown key "${key}" — a submission may only carry the documented fields`);
  }

  if (record.schema !== 1) fail("schema must be 1");
  if (record.kind !== "plugin" && record.kind !== "data") fail('kind must be "plugin" or "data"');
  if (typeof record.id !== "string" || !SLUG.test(record.id)) fail("id must be a lowercase slug (a-z, 0-9, -)");
  if (typeof record.submittedBy !== "string" || !record.submittedBy.trim()) fail("submittedBy is required");
  if (typeof record.sourceCommit !== "string" || !COMMIT.test(record.sourceCommit)) {
    fail("sourceCommit must be the full 40-character commit sha the submission was built from");
  }
  if (record.notes !== undefined && typeof record.notes !== "string") fail("notes must be a string when present");

  const reproduce = record.reproduce;
  if (!reproduce || typeof reproduce !== "object" || Array.isArray(reproduce)) {
    fail("reproduce is required — say how a reviewer can re-run this");
  } else {
    for (const key of Object.keys(reproduce)) {
      if (!REPRODUCE_KEYS.includes(key)) fail(`unknown key "reproduce.${key}"`);
    }
    if (typeof reproduce.command !== "string" || !reproduce.command.trim()) fail("reproduce.command is required");
    if (reproduce.tool !== undefined && typeof reproduce.tool !== "string") fail("reproduce.tool must be a string");
    if (reproduce.notes !== undefined && typeof reproduce.notes !== "string") fail("reproduce.notes must be a string");
  }

  /* Every capture must be inside the submission and its digest must still
   * match — that is what makes the claim traceable rather than asserted. */
  if (!Array.isArray(record.captures) || !record.captures.length) {
    fail("captures must list at least one file backing the submission");
  } else {
    record.captures.forEach((capture, index) => {
      const where = `captures[${index}]`;
      if (!capture || typeof capture !== "object" || Array.isArray(capture)) return fail(`${where} must be an object`);
      for (const key of Object.keys(capture)) {
        if (!CAPTURE_KEYS.includes(key)) fail(`${where}: unknown key "${key}"`);
      }
      if (typeof capture.path !== "string" || !capture.path.trim()) return fail(`${where}: path is required`);
      if (typeof capture.sha256 !== "string" || !SHA256.test(capture.sha256)) {
        return fail(`${where}: sha256 must be 64 lowercase hex characters`);
      }
      const file = safeJoin(root, capture.path);
      if (!file) return fail(`${where}: path "${capture.path}" escapes the submission directory`);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return fail(`${where}: "${capture.path}" does not exist`);
      const actual = sha256Of(file);
      if (actual !== capture.sha256) {
        return fail(`${where}: "${capture.path}" hashes to ${actual.slice(0, 16)}… but the record claims ${capture.sha256.slice(0, 16)}…`);
      }
      if (capture.chassis !== undefined && typeof capture.chassis !== "string") fail(`${where}: chassis must be a string`);
      if (capture.note !== undefined && typeof capture.note !== "string") fail(`${where}: note must be a string`);
    });
  }

  if (record.kind === "plugin") {
    if (typeof record.version !== "string" || !SEMVER.test(record.version)) fail('a plugin submission needs its version (X.Y.Z)');
    const manifestPath = path.join(root, "plugin.json");
    if (!fs.existsSync(manifestPath)) {
      fail("a plugin submission needs plugin.json");
    } else {
      let manifest = null;
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      } catch (error) {
        fail(`plugin.json does not parse (${error.message})`);
      }
      if (manifest && typeof manifest === "object" && !Array.isArray(manifest)) {
        if (manifest.id !== record.id) fail(`plugin.json id "${manifest.id}" does not match the contribution id "${record.id}"`);
        if (manifest.version !== record.version) fail(`plugin.json version ${manifest.version} does not match the record's ${record.version}`);
        if (!Array.isArray(manifest.capabilities)) {
          fail("plugin.json must declare a capabilities array (empty is fine)");
        } else if (!opts.skipCapabilities) {
          let known = null;
          try {
            known = knownCapabilities();
          } catch (error) {
            fail(error.message);
          }
          if (known) {
            for (const capability of manifest.capabilities) {
              if (!known.has(capability)) fail(`plugin.json declares unknown capability "${capability}"`);
            }
          }
        }
      } else if (manifest !== null) {
        fail("plugin.json must be an object");
      }
    }
  }

  if (record.kind === "data") {
    if (!record.payload || typeof record.payload !== "object" || Array.isArray(record.payload)) {
      fail("a data submission needs a payload { path, sha256 }");
    } else {
      for (const key of Object.keys(record.payload)) {
        if (!PAYLOAD_KEYS.includes(key)) fail(`unknown key "payload.${key}"`);
      }
      const file = safeJoin(root, record.payload.path);
      if (!file) {
        fail("payload.path escapes the submission directory");
      } else if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        fail(`payload.path "${record.payload.path}" does not exist`);
      } else if (!SHA256.test(String(record.payload.sha256 || ""))) {
        fail("payload.sha256 must be 64 lowercase hex characters");
      } else if (sha256Of(file) !== record.payload.sha256) {
        fail(`payload "${record.payload.path}" does not match its recorded digest`);
      }
    }
  }

  return {
    ok: problems.length === 0,
    id: typeof record.id === "string" ? record.id : null,
    version: typeof record.version === "string" ? record.version : null,
    kind: record.kind || null,
    captures: Array.isArray(record.captures) ? record.captures.length : 0,
    problems,
    record,
  };
}

function main(argv) {
  const dirs = argv.slice(2).filter(arg => !arg.startsWith("-"));
  if (!dirs.length) {
    console.error("usage: node scripts/validate-contribution.cjs <dir> [<dir> ...]");
    return 2;
  }
  let failed = 0;
  for (const dir of dirs) {
    const result = validate(dir);
    if (result.ok) {
      console.log(`contribution OK: ${result.id}${result.version ? "@" + result.version : ""} (${result.kind}, ${result.captures} capture${result.captures === 1 ? "" : "s"} verified)`);
    } else {
      failed += 1;
      console.error(`contribution REFUSED: ${dir}`);
      for (const problem of result.problems) console.error(`  - ${problem}`);
    }
  }
  return failed ? 1 : 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv);
}

module.exports = { validate, safeJoin, TOP_LEVEL_KEYS };
