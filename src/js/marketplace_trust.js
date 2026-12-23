/* Publisher and permission review for marketplace installs (update 9).
 *
 * A registry catalogue entry is signed as a whole (marketplace_verify.js) and
 * every archive is checked against the registry's SHA-256, but neither of those
 * says anything about the package you ALREADY have. This model answers the
 * question the user actually asks before an update:
 *
 *   "what is different about this package from the one installed?"
 *
 * It compares the installed record with the incoming registry entry and returns
 * a plain-language change list plus a verdict:
 *
 *   routine  — nothing about trust changed (new install, or a same-publisher
 *              release that only adds no permissions)
 *   review   — something a person should look at before confirming: the
 *              publisher name changed, official status was dropped, the update
 *              asks for more permissions, the version goes backwards, the same
 *              version arrives with different bytes, or the download host moved
 *   refused  — the entry is not an update of that package at all
 *
 * The model never decides whether a capability is grantable: it names the
 * capabilities that were added or removed and lets the caller (which owns the
 * grant table) describe them. Two vocabularies for one concept is what broke
 * plugin reads in update 8 — do not reintroduce it here.
 *
 * No DOM, no storage, no fetch: records in, verdict out.
 */
(function (root) {
  "use strict";

  const LEVELS = Object.freeze({ ROUTINE: "routine", REVIEW: "review", REFUSED: "refused" });

  const REFUSALS = Object.freeze({
    "different-plugin": "That package is not this plugin.",
    "not-an-update": "That package is not an update of the installed plugin.",
  });

  function compareVersions(a, b) {
    const pa = String(a || "").split(".").map(n => parseInt(n, 10));
    const pb = String(b || "").split(".").map(n => parseInt(n, 10));
    for (let i = 0; i < 3; i += 1) {
      const x = Number.isFinite(pa[i]) ? pa[i] : 0;
      const y = Number.isFinite(pb[i]) ? pb[i] : 0;
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  }

  function hostOf(url) {
    const text = String(url || "");
    const match = /^https?:\/\/([^/]+)/i.exec(text);
    return match ? match[1].toLowerCase() : "";
  }

  function capabilitiesOf(record) {
    if (!record) return [];
    if (Array.isArray(record.capabilities)) return record.capabilities.slice();
    if (record.manifest && Array.isArray(record.manifest.capabilities)) return record.manifest.capabilities.slice();
    return [];
  }

  function installedDigest(installed) {
    return installed && typeof installed.sha256 === "string" ? installed.sha256 : "";
  }

  function candidateDigest(candidate) {
    if (!candidate) return "";
    if (candidate.download && typeof candidate.download.sha256 === "string") return candidate.download.sha256;
    return typeof candidate.sha256 === "string" ? candidate.sha256 : "";
  }

  function authorOf(record) {
    if (!record) return "";
    if (typeof record.author === "string") return record.author.trim();
    if (record.manifest && typeof record.manifest.author === "string") return record.manifest.author.trim();
    return "";
  }

  function versionOf(record) {
    if (!record) return "";
    return String(record.version || (record.manifest && record.manifest.version) || "");
  }

  function idOf(record) {
    if (!record) return "";
    return String(record.id || (record.manifest && record.manifest.id) || "");
  }

  /* What this update adds that the installed copy could not do, and what it
   * gives up. Capability names only; the caller describes them. */
  function capabilityDelta(installed, candidate) {
    const before = capabilitiesOf(installed);
    const after = capabilitiesOf(candidate);
    return {
      added: after.filter(capability => !before.includes(capability)),
      removed: before.filter(capability => !after.includes(capability)),
      unchanged: after.filter((capability, index) => before.includes(capability) && after.indexOf(capability) === index),
    };
  }

  function review(current, next) {
    if (!candidateIsValid(next)) {
      return refuse("not-an-update", "That package is missing its id, version or digest, so it cannot be reviewed.");
    }
    const candidate = next;
    const changes = [];

    if (!current) {
      return {
        status: "install",
        level: LEVELS.ROUTINE,
        refusal: null,
        requiresReview: false,
        changes: [],
        summary: "A new install. Nothing is replaced, so there is no earlier copy to compare against.",
      };
    }

    if (idOf(current) !== idOf(candidate)) {
      return refuse("different-plugin", `That package is "${idOf(candidate)}", but the installed plugin is "${idOf(current)}".`);
    }

    const before = versionOf(current);
    const after = versionOf(candidate);
    const order = compareVersions(after, before);
    const currentDigest = installedDigest(current);
    const nextDigest = candidateDigest(candidate);

    if (order === 0 && currentDigest && nextDigest && currentDigest === nextDigest) {
      return {
        status: "same",
        level: LEVELS.ROUTINE,
        refusal: null,
        requiresReview: false,
        changes: [],
        summary: `${after} is already installed, byte for byte.`,
      };
    }

    if (order < 0) {
      changes.push({
        kind: "downgrade",
        review: true,
        from: before,
        to: after,
        message: `This is older than the installed ${before} — it is a downgrade to ${after}.`,
      });
    } else if (order === 0) {
      changes.push({
        kind: "repackaged",
        review: true,
        from: currentDigest.slice(0, 16),
        to: nextDigest.slice(0, 16),
        message: `Same version (${after}) with different bytes. A re-packaged release should be explained by its author.`,
      });
    } else {
      changes.push({ kind: "upgrade", review: false, from: before, to: after, message: `${before} → ${after}` });
    }

    const beforeAuthor = authorOf(current);
    const afterAuthor = authorOf(candidate);
    if (beforeAuthor && afterAuthor && beforeAuthor !== afterAuthor) {
      changes.push({
        kind: "publisher-changed",
        review: true,
        from: before,
        to: after,
        message: `Publisher changed from "${beforeAuthor || "unknown"}" to "${afterAuthor || "unknown"}". Confirm you trust the new name.`,
      });
    }

    const wasOfficial = current.manifest ? current.manifest.official === true : current.official === true;
    const isOfficial = candidate.official === true;
    if (wasOfficial && !isOfficial) {
      changes.push({
        kind: "official-dropped",
        review: true,
        message: "This package is no longer marked official. It is now maintained outside the project.",
      });
    }

    const delta = capabilityDelta(current, candidate);
    for (const capability of delta.added) {
      changes.push({
        kind: "capability-added",
        review: true,
        capability,
        message: `This update asks for "${capability}", which the installed copy does not have.`,
      });
    }
    for (const capability of delta.removed) {
      changes.push({
        kind: "capability-removed",
        review: false,
        capability,
        message: `This update no longer asks for "${capability}".`,
      });
    }

    const beforeHost = hostOf((current.download && current.download.url) || current.downloadUrl);
    const nextHost = hostOf((candidate.download && candidate.download.url) || candidate.downloadUrl);
    if (beforeHost && nextHost && beforeHost !== nextHost) {
      changes.push({
        kind: "download-host-changed",
        review: true,
        from: beforeHost,
        to: nextHost,
        message: `The download moves from ${beforeHost} to ${nextHost}.`,
      });
    }

    const beforeKey = String(current.authorKey || (current.authorSig && current.authorSig.keyId) || "").trim();
    const nextKey = String(candidate.authorKey || (candidate.authorSig && candidate.authorSig.keyId) || "").trim();
    if (beforeKey && nextKey && beforeKey !== nextKey) {
      changes.push({
        kind: "author-key-changed",
        review: true,
        from: beforeKey,
        to: nextKey,
        message: `Pinned author key changed (${beforeKey} → ${nextKey}). Confirm this key rotation with the author.`,
      });
    } else if (beforeKey && !nextKey) {
      changes.push({
        kind: "author-key-dropped",
        review: true,
        from: beforeKey,
        message: `Previously pinned author key (${beforeKey}) is missing on this update.`,
      });
    }

    const requiresReview = changes.some(change => change.review);
    return {
      status: order > 0 ? "update" : order < 0 ? "downgrade" : "repackaged",
      level: requiresReview ? LEVELS.REVIEW : LEVELS.ROUTINE,
      refusal: null,
      requiresReview,
      changes,
      summary: requiresReview
        ? `Review ${changes.filter(change => change.review).length} change${changes.filter(change => change.review).length === 1 ? "" : "s"} before replacing ${before}.`
        : `A routine update of ${before}: the publisher and the requested permissions are unchanged.`,
    };
  }

  function refuse(code, message) {
    return {
      status: "refused",
      level: LEVELS.REFUSED,
      refusal: { code, message: message || REFUSALS[code] || "This package cannot be accepted." },
      requiresReview: false,
      changes: [],
      summary: message || REFUSALS[code] || "This package cannot be accepted.",
    };
  }

  function candidateIsValid(candidate) {
    if (!candidate || typeof candidate !== "object") return false;
    return Boolean(idOf(candidate) && versionOf(candidate));
  }

  /* One line per change, for a consent panel. Plain text only. */
  function describe(verdict) {
    if (!verdict) return [];
    if (verdict.refusal) return [verdict.refusal.message];
    return verdict.changes.map(change => change.message);
  }

  const api = { LEVELS, REFUSALS, review, describe, capabilityDelta, compareVersions };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root && typeof window !== "undefined") root.BeemuuMarketplaceTrust = api;
})(typeof window !== "undefined" ? window : globalThis);
