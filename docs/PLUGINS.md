# Community plugins (package API 1 & 2)

The desktop **Plugins** tab supports install, explicit replacement, enable,
disable, removal, export, and local package import. The bundled catalog works
offline. Packages are stored in this webview's local storage; clearing webview
data may remove them. Export packages to keep a copy. Installation and replacement
leave a package disabled. No tool runs at startup.

## Marketplace browsing and private storage (v5.5.0)

**Plugins → Marketplace** supports text search, category tabs, and deterministic
sorting by name, category, or official-first. Installed-only packages remain
searchable and manageable offline. Installed plugin cards show package size,
private-data size, and key count. **Clear plugin data** requires confirmation,
stops a running copy, and preserves the package and enabled choice; removing a
plugin also deletes its data. Registry updates and local-package replacement
preserve saved data.

Marketplace packages receive an asynchronous, host-mediated `context.storage`
API with `getItem(key)`, `setItem(key, value)`, `removeItem(key)`, and `clear()`.
Keys and values are strings. Each plugin is limited to 100 keys, 80 UTF-8 bytes
per key, 16 KiB per value, and 64 KiB total. Invalid input and quota failures
reject the promise. Data remains behind the existing opaque-origin iframe
sandbox: packages receive no direct browser storage or network access.

Authors can start from the working template, deterministic packager, and full
instructions in the [marketplace authoring guide](https://github.com/ohgeeceee/beemuu-plugins/blob/main/AUTHORING.md).
Packages using storage must declare `minAppVersion: "5.5.0"` or newer.

## v5.0.0 capability module status

`src/js/plugin_capability_bridge.js` implements manifest validation,
capability classification, grant evaluation and guarded injected host calls.
The Diagnostics capability-review panel exercises that decision model.
It does **not** mean installed API 1/2 packages receive vehicle access:
`plugin_runner.js` runs JSON tools in a worker, and `plugins_ui.js` does not
wire that runner to the capability module or a vehicle host. No automatic
transfer of VINs, faults or live data is available through that runtime.

The full install → consent → sandbox → guarded host → revocation workflow
still needs integration and end-to-end verification. Package signatures and
publisher verification also remain planned. The existing local package digest
detects changes; it is not a publisher signature.

## Package API 2 (multi-file tools)

API 2 keeps everything from API 1 and adds **bundled tools**: instead of a single
`code` string, a tool may ship a `files` map (filename → source) plus an `entry`
file. The loader compiles the bundle down to the same runnable body the API 1
runner executes, so the sandbox, permissions, and UI behavior are identical.

```json
{
  "schemaVersion": 2,
  "id": "author.speed-converter",
  "name": "Speed unit converter",
  "version": "1.0.0",
  "author": "Author Name",
  "description": "Converts kph to mph using a shared helper file.",
  "license": "GPL-3.0-or-later",
  "kind": "tool",
  "permissions": [],
  "exampleInput": { "kph": 120 },
  "entry": "src/main.js",
  "files": {
    "src/units.js": "function kphToMph(k) { return Math.round(k * 0.621371 * 10) / 10; }",
    "src/main.js": "if (typeof input.kph !== 'number' || !Number.isFinite(input.kph)) throw new Error('Expected a numeric kph value');\nreturn { kph: input.kph, mph: kphToMph(input.kph) };"
  }
}
```

Rules:

- A bundled tool must declare `files` (a map, up to 50 files, each up to
  200 000 characters) and a string `entry` naming one of the files.
- Non-entry files are concatenated first so shared `function`/`const`
  declarations stay in scope for the entry file, which returns the result.
- Provide either `code` (API 1) **or** `files` + `entry` (API 2). If both are
  present the compiled bundle must match `code`; a mismatch is rejected so a
  stale `code` can never diverge from the shipped source.
- API 2 packages still pass through the exact same worker sandbox: no host
  permissions, no network, fresh worker per run, 2-second execution timer.
- `schemaVersion: 2` is required for bundles; `schemaVersion: 1` packages
  continue to work unchanged.

See the `beemuu.speed-units` example in `src/plugins/catalog.json`.

## Author and publish

1. In Plugins → Discover, download either authoring example. Examples also live
   in `src/plugins/catalog.json`.
2. Choose a unique namespaced `id`, such as `yourname.log-summary`. Fill in
   `name`, `author`, `description`, `license`, and a numeric `major.minor.patch`
   version. Keep `schemaVersion: 1` and `permissions: []`.
3. Edit the data or JavaScript, import the JSON, review its identity, install,
   enable, and test it. Export the resulting `.beemuu-plugin.json` package.
4. Publish that file in a release of your own repository. Users download and
   import it. This does not require inclusion in the bundled catalog.
5. For discovery in future Beemuu builds, submit a pull request to
   [ohgeeceee/beemuu](https://github.com/ohgeeceee/beemuu) adding your package to
   `src/plugins/catalog.json`. Include source provenance, license, supported
   vehicles if applicable, and test results. Run
   `node --test src/js/plugins.test.js` before submitting.

Catalog inclusion follows normal PR review and CI. API 1 has no hosted upload
service, automatic updates, publisher verification, or package signatures.
Author names are self-declared. Replacing an ID replaces the entire installed
package, including code; inspect changes before installing.
Limits: 256 KiB per package, 20 installed packages, 2 MiB serialized storage.

## Community registry

The desktop **Plugins → Discover from the community registry** section lists
reviewed packages served by the read-only Beemuu API (`/api/plugins`). Selecting
a package fetches its full manifest and stages it for review before install —
the same review/install flow as a local file, so nothing runs until you enable
it. The registry URL defaults to `https://api.beemuu.com` and can be overridden
with `window.BEEMUU_PLUGIN_REGISTRY_URL` (useful for staging or a local backend).

To publish a package to the registry, add its JSON file to
`src/plugins/registry/` in a pull request (one file per package, named
`<author>.<name>.json`). The backend validates it structurally before serving;
the desktop re-validates fully on install. Registry entries are reviewed like
catalog entries.

## Data packs

Set `kind: "data"` and provide `content.articles`, an array of up to 100 objects
with `title` and `body` strings. Text is displayed literally, never as HTML.
Optionally add `content.profilesToml`, containing the existing
[community profile format](../community/README.md). Articles may be empty if
the pack contains profiles. Unknown fields are rejected.

Users explicitly import profiles for the current session. Rust validates them
through the existing `import_profiles` command and the Live Data selectors
refresh. Matching profile IDs may be replaced. Packages do not auto-activate
vehicle reads. Disable/remove affects the package, not already imported runtime
profiles; restart to clear those profiles. Articles display inside Plugins,
not the core DTC database. Follow existing contributor validation for vehicles.

## Executable tools

Set `kind: "tool"`, provide JSON `exampleInput`, and put an async JavaScript
function **body** in `code`. The function receives `input` and returns JSON:

```javascript
return { fahrenheit: input.celsius.map(c => c * 9 / 5 + 32) };
```

Users edit input JSON and click Run. Input is limited to 32 KiB, output to 64 KiB.
Each invocation gets a fresh worker with a two-second execution timer and a
separate five-second host watchdog. Stop, disable, remove, replacement, or leaving
Plugins destroys the runner. Results and source are plain text. Custom HTML
dashboards are not part of this API.

The worker is created by a trusted runner in an opaque-origin iframe with only
`sandbox="allow-scripts"`. No same-origin, popup, form, top-navigation, or download
exceptions are granted. Runner CSP blocks connections, frames, images, and objects.
The host accepts messages only from that frame with an opaque origin. There is
no message-to-Tauri forwarding and no automatic transfer of VINs, fault records,
files, or live data. See [MDN sandbox documentation](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox).

This is a browser worker boundary, not operating-system resource isolation.
Timers cannot guarantee a memory ceiling. Install code from sources you trust.
Hardware commands, custom UI, native libraries, external dependencies, and network
permissions require a future API design and review.

## Browser regression checks

`scripts/test-plugins-browser.cjs` serves the real plugin manager and runner with
the shipping CSP. CI installs pinned Playwright and Chromium and runs it. Locally,
install Playwright and its Chromium browser, then run the script with Node. Set
`PLUGIN_TEST_BROWSER=msedge` to use installed Edge instead. It checks persistence,
replacement, execution, network denial, absence of host globals, timeout, literal
rendering, and the profile-import bridge. Native Tauri/real-car validation remains
separate; browser tests do not exercise vehicle hardware.
