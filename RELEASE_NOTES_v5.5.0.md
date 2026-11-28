# BeeEmUu v5.5.0 — Marketplace Polish

Released 2026-11-28.

v5.5.0 ships the three P2 items from the plugin-confidence plan: faster
marketplace browsing, useful private storage for plugins, and a complete starter
for community authors.

## What's new

- **Category tabs and sorting.** Combine the existing marketplace search with
  Diagnostics, Coding, Reporting, Data, UI, and Tools tabs. Sort by name,
  category, or official-first; installed-only plugins follow the same controls
  and remain manageable offline.
- **Private per-plugin storage.** Marketplace packages can asynchronously get,
  set, remove, and clear string values through `context.storage`. The parent app
  mediates every operation and enforces 100 keys, 80 UTF-8 bytes per key,
  16 KiB per value, and 64 KiB total per plugin. The opaque-origin iframe remains
  isolated, with no direct browser storage or network access.
- **Storage insight and control.** Installed-plugin cards show package size,
  saved-data size, and key count. Clearing data requires explicit confirmation,
  stops a running copy, and keeps the plugin and enabled choice. Updates preserve
  saved data; removing a plugin deletes it.
- **Plugin author starter.** The marketplace repository now includes a working
  `packages/template/`, a full `AUTHORING.md` guide, and a stdlib-only
  deterministic packager that prints the release archive's size and SHA-256.
  Contributor docs, the submission checklist, and CI all point authors through
  the same tested workflow.

Signed-registry verification, package SHA-256 checks, explicit capability
consent, disabled-by-default installation, and the prohibition on plugin
vehicle-write capabilities are unchanged.

## Under the hood

- `marketplace_registry.js` provides stable sorting without mutating registry
  data; the UI combines sorting, categories, and text search.
- `marketplace_store.js` validates and bounds private string data, while
  `marketplace_runner.js` exposes only promise-based host-mediated storage calls.
- Tests cover filtering and sorting, data quotas and invalid keys, clear-data
  consent and cancellation, update preservation, and a real harness
  postMessage storage round trip.
- The author starter packages exactly `plugin.json`, `main.js`, and `README.md`;
  its tests cover reproducibility, checksums, invalid descriptors, missing
  source, and oversized input.

## Upgrade

v5.1.0 and newer update themselves while no vehicle is connected — or use
About → Updates → Check for updates. Manual installers for Windows (MSI,
NSIS) and Linux (deb, AppImage) are attached, all signed.
