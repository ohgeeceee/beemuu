/* Registry signature verification (v5.4.0).
 *
 * plugins.beemuu.com publishes registry.json.sig next to registry.json:
 *   {"v":1, "keyId":"<16 hex>", "sig":"<base64 Ed25519 signature>"}
 * signed over the EXACT registry.json bytes with the marketplace's Ed25519
 * key (pure RFC 8032 Ed25519 — chosen over minisign's Ed25519ph so the app
 * can verify with WebCrypto alone, no vendored crypto).
 *
 * Verdicts:
 *   "verified"    — signature is valid for these bytes with the baked-in key
 *   "invalid"     — malformed document, wrong key id, or bad signature:
 *                   the registry must be REFUSED (cache fallback)
 *   "unsupported" — this platform cannot do Ed25519 WebCrypto: the caller
 *                   falls back to the unsigned-legacy notice, never to trust
 *
 * No DOM, no fetch: bytes in, verdict out. */
(function (root) {
  "use strict";

  /* Public half of the marketplace registry key. Private seed lives only in
   * the beemuu-plugins CI secret (+ owner's offline backup). */
  const REGISTRY_PUBLIC_KEY_B64 = "ZMXzUfpvByeMPf2EoPyHn6HJiTGbAuZUcvbftG6adiE=";
  /* First 8 bytes of sha256(pubkey), hex — must match the sig document. */
  const REGISTRY_KEY_ID = "da50dcde0619ce4b";

  function fromB64(text) {
    const bin = atob(text);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function parseSignatureDocument(text) {
    const doc = JSON.parse(text);
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error("not an object");
    if (doc.v !== 1) throw new Error("unsupported signature version");
    if (typeof doc.keyId !== "string" || !/^[0-9a-f]{16}$/.test(doc.keyId)) throw new Error("bad key id");
    if (typeof doc.sig !== "string") throw new Error("bad signature");
    const sig = fromB64(doc.sig);
    if (sig.length !== 64) throw new Error("bad signature length");
    return { keyId: doc.keyId, sig };
  }

  async function verifyRegistry(bytes, sigText) {
    const subtle = globalThis.crypto && globalThis.crypto.subtle;
    if (!subtle) return "unsupported";
    let key;
    try {
      key = await subtle.importKey("raw", fromB64(REGISTRY_PUBLIC_KEY_B64), "Ed25519", false, ["verify"]);
    } catch (_) {
      return "unsupported"; // platform has WebCrypto but no Ed25519
    }
    let doc;
    try {
      doc = parseSignatureDocument(sigText);
    } catch (_) {
      return "invalid";
    }
    if (doc.keyId !== REGISTRY_KEY_ID) return "invalid";
    try {
      return (await subtle.verify("Ed25519", key, doc.sig, bytes)) ? "verified" : "invalid";
    } catch (_) {
      return "invalid";
    }
  }

  function toHex(bytes) {
    return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  }

  function parseAuthorSignatureDocument(input) {
    const doc = typeof input === "string" ? JSON.parse(input) : input;
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error("not an object");
    if (doc.v !== 1) throw new Error("unsupported signature version");
    if (typeof doc.keyId !== "string" || !/^[0-9a-f]{16}$/.test(doc.keyId)) throw new Error("bad key id");
    if (typeof doc.publicKey !== "string") throw new Error("bad public key");
    const pub = fromB64(doc.publicKey);
    if (pub.length !== 32) throw new Error("bad public key length");
    if (typeof doc.sig !== "string") throw new Error("bad signature");
    const sig = fromB64(doc.sig);
    if (sig.length !== 64) throw new Error("bad signature length");
    return { keyId: doc.keyId, publicKeyBytes: pub, publicKey: doc.publicKey, sig };
  }

  async function verifyAuthorSignature(bytes, authorSigInput) {
    if (authorSigInput == null || authorSigInput === "") return "unsigned";
    const subtle = globalThis.crypto && globalThis.crypto.subtle;
    if (!subtle) return "unsupported";
    let doc;
    try {
      doc = parseAuthorSignatureDocument(authorSigInput);
    } catch (_) {
      return "invalid";
    }
    let key;
    try {
      key = await subtle.importKey("raw", doc.publicKeyBytes, "Ed25519", false, ["verify"]);
    } catch (_) {
      return "unsupported";
    }
    try {
      const digest = new Uint8Array(await subtle.digest("SHA-256", doc.publicKeyBytes));
      if (toHex(digest.slice(0, 8)) !== doc.keyId) return "invalid";
      return (await subtle.verify("Ed25519", key, doc.sig, bytes)) ? "verified" : "invalid";
    } catch (_) {
      return "invalid";
    }
  }

  const api = {
    REGISTRY_PUBLIC_KEY_B64,
    REGISTRY_KEY_ID,
    parseSignatureDocument,
    verifyRegistry,
    parseAuthorSignatureDocument,
    verifyAuthorSignature,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.BeemuuMarketplaceVerify = api;
})(typeof window !== "undefined" ? window : null);
