"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const { verifyAuthorSignature, parseAuthorSignatureDocument } = require("./marketplace_verify.js");
const trust = require("./marketplace_trust.js");

async function signBytes(bytes) {
  const { publicKey, privateKey } = await globalThis.crypto.subtle.generateKey(
    "Ed25519",
    true,
    ["sign", "verify"]
  );
  const rawPub = new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", publicKey));
  const digest = crypto.createHash("sha256").update(rawPub).digest("hex");
  const keyId = digest.slice(0, 16);
  const sig = new Uint8Array(await globalThis.crypto.subtle.sign("Ed25519", privateKey, bytes));
  return {
    v: 1,
    keyId,
    publicKey: Buffer.from(rawPub).toString("base64"),
    sig: Buffer.from(sig).toString("base64"),
  };
}

test("verifyAuthorSignature verifies valid Ed25519 signature and rejects tampering", async () => {
  const payload = new TextEncoder().encode("plugin archive bytes v1");
  const sigDoc = await signBytes(payload);

  assert.equal(parseAuthorSignatureDocument(sigDoc).keyId, sigDoc.keyId);
  assert.equal(await verifyAuthorSignature(payload, sigDoc), "verified");
  assert.equal(await verifyAuthorSignature(payload, null), "unsigned");

  const tampered = new TextEncoder().encode("plugin archive bytes v2");
  assert.equal(await verifyAuthorSignature(tampered, sigDoc), "invalid");

  const wrongKeyId = { ...sigDoc, keyId: "0000000000000000" };
  assert.equal(await verifyAuthorSignature(payload, wrongKeyId), "invalid");
});

test("marketplace_trust flags author-key-changed and author-key-dropped", () => {
  const baseInstalled = {
    manifest: { id: "demo-plugin", version: "1.0.0", author: "Alice", capabilities: ["read-vin"] },
    sha256: "a".repeat(64),
    authorKey: "1111222233334444",
  };

  const changedVerdict = trust.review(baseInstalled, {
    id: "demo-plugin",
    version: "1.1.0",
    author: "Alice",
    capabilities: ["read-vin"],
    sha256: "b".repeat(64),
    authorKey: "9999888877776666",
  });
  assert.equal(changedVerdict.level, "review");
  assert.ok(changedVerdict.changes.some((c) => c.kind === "author-key-changed"));

  const droppedVerdict = trust.review(baseInstalled, {
    id: "demo-plugin",
    version: "1.1.0",
    author: "Alice",
    capabilities: ["read-vin"],
    sha256: "b".repeat(64),
  });
  assert.equal(droppedVerdict.level, "review");
  assert.ok(droppedVerdict.changes.some((c) => c.kind === "author-key-dropped"));
});
