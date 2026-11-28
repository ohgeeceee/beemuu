"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("./marketplace_verify.js");

/* Real interop vector: this signature was produced by PyNaCl (libsodium)
 * over the exact message bytes with the marketplace registry key. It proves
 * the WebCrypto verifier is wire-compatible with the CI signer. */
const MESSAGE = new TextEncoder().encode('{"plugins":[]}');
const SIG_B64 = "pr9KGIhjJKWXtZFZ3ByaGAUwLDzbmbKmXDLxjaUZePGi0Pl2cwui/M0OPTOESIkC8ptLyK7jzP6UcI6S1+rEDQ==";
const doc = (patch = {}) => JSON.stringify({ v: 1, keyId: api.REGISTRY_KEY_ID, sig: SIG_B64, ...patch });

test("a genuine CI signature verifies", async () => {
  assert.equal(await api.verifyRegistry(MESSAGE, doc()), "verified");
});

test("any change to the registry bytes invalidates the signature", async () => {
  const tampered = new TextEncoder().encode('{"plugins":[1]}');
  assert.equal(await api.verifyRegistry(tampered, doc()), "invalid");
  // Even an appended newline is a different byte stream.
  const withNewline = new TextEncoder().encode('{"plugins":[]}\n');
  assert.equal(await api.verifyRegistry(withNewline, doc()), "invalid");
});

test("wrong key id, other versions and malformed documents are invalid", async () => {
  assert.equal(await api.verifyRegistry(MESSAGE, doc({ keyId: "0000000000000000" })), "invalid");
  assert.equal(await api.verifyRegistry(MESSAGE, doc({ keyId: "FFFFFFFF" })), "invalid");
  assert.equal(await api.verifyRegistry(MESSAGE, doc({ v: 2 })), "invalid");
  assert.equal(await api.verifyRegistry(MESSAGE, "not json"), "invalid");
  assert.equal(await api.verifyRegistry(MESSAGE, doc({ sig: "AAAA" })), "invalid");
  assert.equal(await api.verifyRegistry(MESSAGE, JSON.stringify([1, 2])), "invalid");
});

test("signature document parser enforces shape", () => {
  const parsed = api.parseSignatureDocument(doc());
  assert.equal(parsed.keyId, api.REGISTRY_KEY_ID);
  assert.equal(parsed.sig.length, 64);
  assert.throws(() => api.parseSignatureDocument(doc({ keyId: "xyz" })));
  assert.throws(() => api.parseSignatureDocument(doc({ sig: 42 })));
  assert.throws(() => api.parseSignatureDocument("{}"));
});

test("the baked-in key id is really the pubkey fingerprint", async () => {
  const { createHash } = require("node:crypto");
  const pk = Buffer.from(api.REGISTRY_PUBLIC_KEY_B64, "base64");
  assert.equal(pk.length, 32);
  assert.equal(createHash("sha256").update(pk).digest().subarray(0, 8).toString("hex"), api.REGISTRY_KEY_ID);
});
