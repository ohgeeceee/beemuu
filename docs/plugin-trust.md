# Publisher and permission review

Update 9 of the approved sequence is *publisher trust*: verify signatures,
reject tampering, and let a person review changed publisher keys or permissions
before an update lands. This document records what is enforced today, what the
review shows, and what is still missing.

## What is enforced today

| Layer | Mechanism | Where |
|---|---|---|
| Registry authenticity | Ed25519 signature over the exact `registry.json` bytes | `src/js/marketplace_verify.js` |
| Author authenticity & key pinning | Per-plugin Ed25519 archive signature (`verifyAuthorSignature`) + pinned `authorKey` rotation/drop review | `src/js/marketplace_verify.js`, `marketplace_store.js`, `marketplace_trust.js` |
| Package integrity | SHA-256 of the archive compared to the registry entry **before** extraction | `marketplace_ui.js` → `downloadVerifiedPackage` |
| Package/registry agreement | the archive's `plugin.json` id, version and capabilities must equal the registry entry | `marketplace_ui.js` |
| Consent | every capability is classified as granted or refused with a reason before anything is stored | `marketplace_runner.js` → `grantsFor` |
| Vehicle access at run time | read-only session, re-derived grants, revocation, stop | `plugin_session.js` |

Per-plugin author Ed25519 verification (`verifyAuthorSignature`) and pinned
`authorKey` storage/review (`author-key-changed` / `author-key-dropped`) are
now implemented alongside registry signatures and SHA-256 digest checks. Unsigned
legacy packages still fall back to `"unsigned"` rather than silently claiming
author verification.

## What the review adds

`src/js/marketplace_trust.js` compares the installed record with the incoming
registry entry and returns a verdict plus a plain-language change list.

| Verdict | Meaning |
|---|---|
| `routine` | Nothing about trust changed: new install, or a same-publisher release that asks for no new permissions |
| `review` | Something a person should read before confirming |
| `refused` | Not an update of that package at all — nothing is offered |

| Change kind | Level | Why it matters |
|---|---|---|
| `publisher-changed` | review | The author name on the package changed; the bytes come from someone else |
| `capability-added` | review | The update asks for a permission the installed copy does not have |
| `official-dropped` | review | An official package became community-maintained |
| `downgrade` | review | The "update" is older than what is installed |
| `repackaged` | review | Same version, different bytes |
| `download-host-changed` | review | The archive now comes from a different host |
| `capability-removed` | note | Fewer permissions — reported, not a reason to block |
| `upgrade` | note | The version moved forward |

The model **names** capabilities and never classifies them: the caller owns the
grant table (`grantsFor`), so there is exactly one place that decides whether a
capability is grantable. Update 8's bug was two vocabularies for one concept;
this layer deliberately does not repeat it.

## Where it appears

- **Install / update consent** — under the installed-version line: a summary
  sentence, and when review is needed a collapsible "What changed (N to
  review)" list before the confirm button. A review is a warning, not a block:
  the confirm button stays available, because the user may have been told about
  the change by the publisher.
- **Update all** — each plugin gets its own summary and review lines, and an
  entry that is not that plugin is skipped with the reason shown. The confirm
  button counts only accepted entries.
- **Sideload** — the same diff runs, on top of the existing "unverified source"
  warning.
- **Refusal** — a different package id, or an entry missing its id/version,
  shows the reason and no install button at all.

## What gets stored

Installs now record `downloadUrl` beside the digest, so a later update can tell
you the download moved. Records written before this change do not carry it, and
the model does not invent a change from missing data — the host check is simply
skipped for them.

## How it is verified

- `src/js/marketplace_trust.test.js` — 17 tests: new install, byte-identical
  reinstall, routine upgrade, added permission, removed permission, publisher
  change, official drop, downgrade, repackaged same-version, moved download
  host, missing URL, different plugin, malformed candidate, `describe()`, the
  capability delta, numeric version ordering, and the flat/nested record shapes.
- `src/js/marketplace_ui.test.js` — consent renders "What changed (1 to
  review)" with the added capability named, and a renamed publisher names both
  publishers; the confirm button remains available.
- `src/js/marketplace_store.test.js` — installed entries keep their exact old
  shape when they never recorded a download URL.

## Known limits

- No per-author package signatures yet; trust in a package still runs through
  the registry's signature and digest.
- The publisher name is self-declared in the registry. A rename is surfaced,
  but a legitimately renamed author and an impostor look the same to the model;
  only a key-based identity can tell them apart.
- The review compares against the installed record, not against what the user
  originally approved. If both the manifest and the registry are replaced
  together on disk, the diff describes the current pair.
