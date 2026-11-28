# BeeEmUu v5.4.0 — Verified Registry

Released 2026-11-28.

v5.4.0 ships the two P1 items from the plugin-confidence plan: cryptographic
verification of marketplace listings and per-version release notes before a
plugin is installed or replaced.

## What's new

- **Signed plugin registry.** `plugins.beemuu.com` now publishes an Ed25519
  signature over the exact bytes of `registry.json`. BeeEmUu verifies that
  signature with a pinned public key before accepting or caching a fresh
  listing. Tampered content, malformed signatures, and signatures from the
  wrong key are refused; cached listings and installed-plugin management stay
  available.
- **Clear transition behavior.** A registry without a signature remains
  readable during the legacy transition, with a visible unsigned-registry
  notice. Systems without Ed25519 WebCrypto support also receive an explicit
  notice. Offline cache use never claims fresh signature verification.
- **Release notes on consent.** Plugin manifests can now include up to 4,000
  characters of plain-text `changelog` notes. The single install/update and
  Update-all consent dialogs show those notes before replacing a working
  plugin. Notes render as text, never HTML.

Package SHA-256 verification, explicit capability consent, disabled-by-default
installation, and the prohibition on plugin vehicle-write capabilities are
unchanged.

## Under the hood

- `marketplace_verify.js` validates the signature document and verifies pure
  RFC 8032 Ed25519 through WebCrypto without a vendored cryptography library.
- `marketplace_ui.js` verifies exact response bytes, refuses invalid listings
  before caching, exposes trust status, and renders optional release notes.
- The plugins repository validates `changelog`, signs the tested Pages artifact
  with PyNaCl, and fails deployment if signing cannot complete.
- Tests cover genuine and tampered signatures, malformed documents, key
  identity, unsigned fallback, invalid-signature cache/management behavior,
  changelog validation, and a full update that preserves enabled state.

## Upgrade

v5.1.0 and newer update themselves while no vehicle is connected — or use
About → Updates → Check for updates. Manual installers for Windows (MSI,
NSIS) and Linux (deb, AppImage) are attached, all signed.
