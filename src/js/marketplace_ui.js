/* Marketplace UI — browse, install, run and manage plugins from
 * plugins.beemuu.com inside the existing Plugins tab.
 *
 * Flow: registry.json is fetched and validated; each card shows the plugin's
 * declared capabilities and (if installed) its state. Install downloads the
 * zip, verifies its sha256 against the registry entry BEFORE extraction,
 * checks the archive's plugin.json matches the registry entry, then shows a
 * consent preview — granted capabilities vs refused ones, with reasons —
 * before anything is stored. Installed plugins are enabled/disabled, run in
 * the sandboxed marketplace runner, updated when the registry is newer, and
 * removed. All package text is rendered with textContent.
 */
"use strict";
window.mountBeemuuMarketplace = async function ({ host, appVersion }) {
  const registryApi = window.BeemuuMarketplaceRegistry;
  const zipApi = window.BeemuuMarketplaceZip;
  const storeApi = window.BeemuuMarketplaceStore;
  const runnerApi = window.BeemuuMarketplaceRunner;
  const verifyApi = window.BeemuuMarketplaceVerify || null;
  if (!registryApi || !zipApi || !storeApi || !runnerApi) {
    throw new Error("Marketplace modules are not loaded.");
  }

  const byId = id => document.getElementById(id);
  const status = text => { byId("plugins-status").textContent = text; };
  const registryUrl = (window.BEEMUU_MARKETPLACE_URL || "https://plugins.beemuu.com").replace(/\/+$/, "");

  let installed = [];
  let registry = [];
  let running = null;      // { id, handle }
  let stagedInstall = null; // { entry, pkg, sha256 }
  let storageError = "";
  let offlineNotice = "";  // set when the listing comes from cache or is unavailable
  let filterText = "";
  let categoryFilter = "";
  let sortBy = "name";
  let stagedSideload = null; // { pkg, sha256, fileName }
  let registryTrust = "";    // "verified" | "unsigned" | "unsupported" | "" (offline/cache)
  const trustApi = window.BeemuuMarketplaceTrust || null;

  /* What changed between the installed copy and this registry entry (update 9).
   * Missing module degrades to "nothing to compare", never to silent trust. */
  function reviewFor(current, entry) {
    if (!trustApi) {
      return { status: "install", level: "routine", requiresReview: false, changes: [], summary: "", refusal: null };
    }
    return trustApi.review(current || null, entry);
  }

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function button(text, action) {
    const b = el("button", text, "btn btn-small");
    b.type = "button";
    b.addEventListener("click", async () => {
      b.disabled = true;
      try { await action(); } catch (e) { status(String(e.message || e)); }
      finally { b.disabled = false; }
    });
    return b;
  }

  function stopRunning() {
    if (!running) return;
    running.handle.stop();
    running = null;
  }

  function commit(entries) {
    storeApi.save(window.localStorage, entries);
    installed = entries;
    render();
  }

  /* ---- capability summary, shared by cards and the consent preview ---- */
  function capabilityNotes(manifest) {
    const { granted, refused } = runnerApi.grantsFor(manifest.capabilities);
    const notes = [];
    if (granted.length) notes.push(`Uses: ${granted.join(", ")}`);
    for (const r of refused) notes.push(`Refused: ${r.capability} (${r.reason})`);
    if (!manifest.capabilities.length) notes.push("Uses no host capabilities.");
    return { granted, refused, notes };
  }

  /* ---- install: download, verify, extract ----
   * Shared by single installs and Update all. Every package passes the same
   * checks: sha256 against the registry BEFORE unzip, then id/version match
   * between archive and listing. */
  async function downloadVerifiedPackage(entry) {
    const response = await fetch(entry.download.url);
    if (!response.ok) throw new Error(`Download failed (HTTP ${response.status}).`);
    const bytes = new Uint8Array(await response.arrayBuffer());

    /* Verify before parse — a tampered archive never reaches unzip. */
    const sha = await zipApi.sha256Hex(bytes);
    if (sha === null) throw new Error("This system has no WebCrypto, so the download cannot be verified. Install refused.");
    if (sha !== entry.download.sha256) {
      throw new Error(`sha256 mismatch for ${entry.id}: download does not match the registry. The package may be corrupt or tampered with; it was not installed.`);
    }

    const files = await zipApi.unzip(bytes);
    const pkg = zipApi.extractPackage(files);
    /* The archive must be the plugin the registry described — same id, same
     * version. A mismatch means the listing and the package disagree, which
     * is a refusal, not a merge. */
    if (pkg.descriptor.id !== entry.id) throw new Error(`Archive contains "${pkg.descriptor.id}" but the registry listed "${entry.id}". Install refused.`);
    if (pkg.descriptor.version !== entry.version) throw new Error(`Archive version ${pkg.descriptor.version} does not match registry version ${entry.version}. Install refused.`);
    return { pkg, sha256: sha };
  }

  /* Build the stored entry for a verified package. Updates keep the enabled
   * flag and per-plugin data; brand-new installs always start disabled. */
  function storedEntryFor(entry, pkg, sha256, current) {
    /* Keep where the bytes came from, so a later update can show a moved
     * download host instead of silently trusting a new one. */
    const downloadUrl = (entry.download && entry.download.url) || (current && current.downloadUrl) || null;
    return {
      manifest: {
        id: pkg.descriptor.id, name: pkg.descriptor.name, version: pkg.descriptor.version,
        capabilities: pkg.descriptor.capabilities, author: entry.author, description: entry.description,
        category: entry.category, official: entry.official, homepage: entry.homepage, license: entry.license,
      },
      source: pkg.source,
      readme: pkg.readme,
      enabled: current ? current.enabled : false,
      sha256,
      ...(downloadUrl ? { downloadUrl } : {}),
      installedAt: new Date().toISOString(),
      ...(current && current.data !== undefined ? { data: current.data } : {}),
    };
  }

  async function stageInstall(entry) {
    status(`Downloading ${entry.name}…`);
    const { pkg, sha256 } = await downloadVerifiedPackage(entry);
    stagedInstall = { entry, pkg, sha256 };
    renderConsent();
  }

  function renderConsent() {
    const detail = byId("plugins-marketplace-detail");
    detail.replaceChildren();
    if (!stagedInstall) return;
    stopRunning();
    const { entry, pkg, sha256 } = stagedInstall;
    const { notes } = capabilityNotes({ capabilities: pkg.descriptor.capabilities });
    const current = installed.find(e => e.manifest.id === entry.id);
    const trust = reviewFor(current, entry);

    if (trust.refusal) {
      const refused = el("section", undefined, "plugin-trust-detail");
      refused.append(el("h4", `${entry.name} ${entry.version}`), el("p", trust.refusal.message));
      refused.append(el("p", "Nothing was downloaded into your workspace and nothing was stored.", "muted"));
      detail.append(refused);
      detail.append(button("Close", () => {
        stagedInstall = null;
        detail.replaceChildren();
        status(`Install refused: ${trust.refusal.message}`);
      }));
      return;
    }
    if (trust.status === "same") {
      const same = el("section", undefined, "plugin-trust-detail");
      same.append(el("h4", `${entry.name} ${entry.version}`), el("p", trust.summary));
      detail.append(same);
      detail.append(button("Close", () => { stagedInstall = null; detail.replaceChildren(); status(trust.summary); }));
      return;
    }

    const box = el("section", undefined, "plugin-trust-detail");
    box.append(el("h4", `${entry.name} ${entry.version}`));
    box.append(el("p", entry.description));
    box.append(el("p", `Author: ${entry.author} (self-declared) · Category: ${entry.category}${entry.license ? ` · License: ${entry.license}` : ""}`));
    if (entry.changelog) {
      const changes = el("details");
      changes.append(el("summary", `What's new in ${entry.version}`), el("pre", entry.changelog, "plugin-output"));
      box.append(changes);
    }
    for (const note of notes) box.append(el("p", note));
    box.append(el("p", `SHA-256 verified against the registry: ${sha256.slice(0, 16)}…`));
    if (current) box.append(el("p", `Installed version: ${current.manifest.version} — this will replace it. Your enable/disable choice is kept.`));
    if (current) box.append(el("p", trust.summary, trust.requiresReview ? undefined : "muted"));
    if (current && trust.requiresReview) {
      const changed = el("details");
      changed.append(el("summary", `What changed (${trust.changes.filter(change => change.review).length} to review)`));
      for (const change of trust.changes) changed.append(el("p", `${change.review ? "Review: " : ""}${change.message}`));
      box.append(changed);
    } else if (current && trust.changes.length) {
      for (const change of trust.changes) box.append(el("p", change.message, "muted"));
    }
    box.append(el("p", current ? "A running copy is stopped before the update. Vehicle writes are never granted by this app." : "The plugin stays disabled until you enable it. Vehicle writes are never granted by this app."));
    detail.append(box);

    if (pkg.readme) {
      const readme = el("details");
      readme.append(el("summary", "Read the plugin's README"), el("pre", pkg.readme, "plugin-output"));
      detail.append(readme);
    }
    const source = el("details");
    source.append(el("summary", "Inspect plugin source"), el("pre", pkg.source, "plugin-output"));
    detail.append(source);

    detail.append(
      button(current ? "Confirm — replace installed plugin" : "Confirm install", () => {
        const { entry: e, pkg: p, sha256: digest } = stagedInstall;
        stagedInstall = null;
        if (current && running && running.id === e.id) stopRunning();
        commit([...installed.filter(x => x.manifest.id !== e.id), storedEntryFor(e, p, digest, current)]);
        detail.replaceChildren();
        status(current ? `${e.name} updated to ${p.descriptor.version}.` : `${e.name} installed and disabled. Enable it when you are ready.`);
      }),
      button("Cancel", () => { stagedInstall = null; detail.replaceChildren(); status("Install cancelled. Nothing was stored."); }),
    );
  }

  /* ---- update all: one consent, then the same verified pipeline per plugin ---- */
  function stageUpdateAll(updates) {
    stopRunning();
    const detail = byId("plugins-marketplace-detail");
    detail.replaceChildren();
    const box = el("section", undefined, "plugin-trust-detail");
    box.append(el("h4", `Update ${updates.length} plugins`));
    /* Update 9: each entry is diffed against the installed copy first; an entry
     * that is not this plugin is skipped and said so out loud. */
    const accepted = [];
    for (const entry of updates) {
      const current = installed.find(e => e.manifest.id === entry.id);
      const trust = reviewFor(current, entry);
      if (trust.refusal) {
        box.append(el("p", `${entry.name}: skipped — ${trust.refusal.message}`, "muted"));
        continue;
      }
      accepted.push(entry);
      box.append(el("p", `${entry.name}: ${current.manifest.version} → ${entry.version}`));
      box.append(el("p", trust.summary, trust.requiresReview ? undefined : "muted"));
      for (const change of trust.changes.filter(item => item.review)) box.append(el("p", `Review: ${change.message}`));
      if (entry.changelog) {
        const changes = el("details");
        changes.append(el("summary", `What's new in ${entry.version}`), el("pre", entry.changelog, "plugin-output"));
        box.append(changes);
      }
      const { notes } = capabilityNotes(entry);
      for (const note of notes) box.append(el("p", note, "muted"));
    }
    box.append(el("p", "Each package is SHA-256 verified against the registry before install. Enable/disable choices are kept; running plugins are stopped first. A plugin that fails to download is left at its current version."));
    detail.append(box);
    detail.append(
      ...(accepted.length
        ? [button(`Confirm — update ${accepted.length} plugin${accepted.length === 1 ? "" : "s"}`, () => runUpdateAll(accepted))]
        : []),
      button("Close", () => { detail.replaceChildren(); status(accepted.length ? "Update all cancelled. Nothing was changed." : "Nothing to update — every candidate was refused."); }),
    );
  }

  async function runUpdateAll(updates) {
    const detail = byId("plugins-marketplace-detail");
    detail.replaceChildren();
    const results = [];
    let next = [...installed];
    for (const entry of updates) {
      status(`Updating ${entry.name}…`);
      try {
        const { pkg, sha256 } = await downloadVerifiedPackage(entry);
        const current = next.find(e => e.manifest.id === entry.id);
        if (running && running.id === entry.id) stopRunning();
        next = [...next.filter(x => x.manifest.id !== entry.id), storedEntryFor(entry, pkg, sha256, current)];
        results.push({ name: entry.name, ok: true, version: pkg.descriptor.version });
      } catch (e) {
        results.push({ name: entry.name, ok: false, error: String(e.message || e) });
      }
    }
    commit(next); // one save + render after the batch, not one per plugin
    const failed = results.filter(r => !r.ok);
    for (const r of results) {
      detail.append(el("p", r.ok ? `${r.name}: updated to ${r.version}.` : `${r.name}: ${r.error}`, r.ok ? undefined : "plugin-update"));
    }
    status(failed.length
      ? `Updated ${results.length - failed.length} of ${results.length} plugins; ${failed.length} failed and kept the installed version.`
      : `All ${results.length} plugins updated.`);
  }

  /* ---- sideload: install a local .zip with NO registry digest ----
   * The archive is hashed so the user can compare the digest against wherever
   * they got the file, but there is no listing to verify against — the consent
   * dialog says that plainly instead of implying registry-level trust. */
  async function stageSideload(file) {
    status(`Reading ${file.name}…`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sha = await zipApi.sha256Hex(bytes);
    if (sha === null) throw new Error("This system has no WebCrypto, so the archive cannot be hashed. Install refused.");
    const files = await zipApi.unzip(bytes);
    const pkg = zipApi.extractPackage(files);
    stagedSideload = { pkg, sha256: sha, fileName: file.name };
    renderSideloadConsent();
  }

  function renderSideloadConsent() {
    const detail = byId("plugins-marketplace-detail");
    detail.replaceChildren();
    if (!stagedSideload) return;
    stopRunning();
    const { pkg, sha256, fileName } = stagedSideload;
    const d = pkg.descriptor;
    const current = installed.find(e => e.manifest.id === d.id);
    const { notes } = capabilityNotes({ capabilities: d.capabilities });

    const box = el("section", undefined, "plugin-trust-detail");
    box.append(el("h4", `${d.name} ${d.version} — sideloaded package`));
    box.append(el("p", `Source: local file ${fileName}. Unverified source — this archive did not come from plugins.beemuu.com, so there is no registry digest to compare. Install only if you trust where you obtained it.`));
    box.append(el("p", `SHA-256 of the file you selected: ${sha256}`));
    for (const note of notes) box.append(el("p", note));
    const sideloadTrust = reviewFor(current, d);
    if (current) box.append(el("p", `Installed version: ${current.manifest.version} — this will replace it. Your enable/disable choice is kept.`));
    if (current && sideloadTrust.requiresReview) {
      const changed = el("details");
      changed.append(el("summary", `What changed (${sideloadTrust.changes.filter(change => change.review).length} to review)`));
      for (const change of sideloadTrust.changes) changed.append(el("p", `${change.review ? "Review: " : ""}${change.message}`));
      box.append(changed);
    }
    box.append(el("p", current ? "A running copy is stopped before the replace. Vehicle writes are never granted by this app." : "The plugin stays disabled until you enable it. Vehicle writes are never granted by this app."));
    detail.append(box);

    if (pkg.readme) {
      const readme = el("details");
      readme.append(el("summary", "Read the plugin's README"), el("pre", pkg.readme, "plugin-output"));
      detail.append(readme);
    }
    const source = el("details");
    source.append(el("summary", "Inspect plugin source"), el("pre", pkg.source, "plugin-output"));
    detail.append(source);

    detail.append(
      button(current ? "Confirm — replace installed plugin" : "Confirm install", () => {
        const { pkg: p, sha256: digest } = stagedSideload;
        stagedSideload = null;
        if (current && running && running.id === d.id) stopRunning();
        commit([...installed.filter(x => x.manifest.id !== d.id), {
          manifest: {
            id: d.id, name: d.name, version: d.version,
            capabilities: d.capabilities, author: "Sideloaded (local archive)",
            description: "Installed from a local .zip; not registry-verified.",
            category: "tools", official: false, homepage: null, license: null,
          },
          source: p.source,
          readme: p.readme,
          enabled: current ? current.enabled : false,
          sha256: digest,
          installedAt: new Date().toISOString(),
          ...(current && current.data !== undefined ? { data: current.data } : {}),
        }]);
        detail.replaceChildren();
        status(`${d.name} installed${current ? " as an update" : " and disabled. Enable it when you are ready."}`);
      }),
      button("Cancel", () => { stagedSideload = null; detail.replaceChildren(); status("Sideload cancelled. Nothing was stored."); }),
    );
  }

  /* Host-mediated per-plugin storage. Each operation reloads the current entry
   * by id so an update/render cannot leave the runner writing to a stale row. */
  function storageFor(id) {
    const saveData = next => {
      storeApi.save(window.localStorage, next);
      installed = next;
      render();
    };
    return {
      async getItem(key) { return storeApi.getPluginData(installed, id, String(key)); },
      async setItem(key, value) {
        saveData(storeApi.setPluginData(installed, id, String(key), String(value)));
        return null;
      },
      async removeItem(key) {
        saveData(storeApi.removePluginData(installed, id, String(key)));
        return null;
      },
      async clear() { saveData(storeApi.clearPluginData(installed, id)); return null; },
    };
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  }

  function stageClearData(current) {
    if (running && running.id === current.manifest.id) stopRunning();
    const detail = byId("plugins-marketplace-detail");
    detail.replaceChildren();
    const sizes = storeApi.pluginSizes(current);
    const box = el("section", undefined, "plugin-trust-detail");
    box.append(el("h4", `Clear ${current.manifest.name} data?`));
    box.append(el("p", `This permanently deletes ${formatBytes(sizes.dataBytes)} saved by the plugin (${sizes.dataKeys} ${sizes.dataKeys === 1 ? "key" : "keys"}). The plugin, its package, and your enable/disable choice are kept.`));
    box.append(el("p", "This cannot be undone. A running copy has been stopped."));
    detail.append(box);
    detail.append(
      button("Confirm — clear plugin data", () => {
        commit(storeApi.clearPluginData(installed, current.manifest.id));
        detail.replaceChildren();
        status(`${current.manifest.name} data cleared. The plugin remains installed.`);
      }),
      button("Cancel", () => { detail.replaceChildren(); status("Clear data cancelled. Nothing was changed."); }),
    );
  }

  function appendStorage(card, current) {
    const sizes = storeApi.pluginSizes(current);
    card.append(el("p", `Stored locally: ${formatBytes(sizes.packageBytes)} package · ${formatBytes(sizes.dataBytes)} plugin data (${sizes.dataKeys} ${sizes.dataKeys === 1 ? "key" : "keys"}).`, "muted"));
    if (sizes.dataKeys) {
      const clear = button("Clear plugin data", () => stageClearData(current));
      clear.setAttribute("aria-label", `Clear saved data for ${current.manifest.name}`);
      card.append(clear);
    }
  }

  /* ---- run an installed, enabled plugin ---- */
  function openPlugin(installedEntry) {
    stopRunning();
    const detail = byId("plugins-marketplace-detail");
    detail.replaceChildren();
    const header = el("div");
    header.append(el("h3", installedEntry.manifest.name));
    detail.append(header);
    const frameBox = el("div");
    detail.append(frameBox);

    const handle = runnerApi.startPlugin({
      container: frameBox,
      entry: installedEntry,
      host,
      appVersion,
      storage: storageFor(installedEntry.manifest.id),
      notify: text => status(`${installedEntry.manifest.name}: ${text}`),
      onError: text => { status(`${installedEntry.manifest.name}: ${text}`); },
      onReady: () => status(`${installedEntry.manifest.name} is running.`),
    });
    running = { id: installedEntry.manifest.id, handle };
    header.append(button("Stop", () => { stopRunning(); detail.replaceChildren(); status("Plugin stopped."); }));
    const { refused } = handle;
    if (refused.length) {
      detail.append(el("p", refused.map(r => `${r.capability}: ${r.reason}`).join(" · "), "muted"));
    }
  }

  /* ---- cards ---- */
  function cardForInstalledOnly(current) {
    /* Installed but absent from the current listing (offline with no cache,
     * or unlisted upstream). Management must keep working regardless. */
    const m = current.manifest;
    const card = el("article", undefined, "plugin-card");
    card.append(el("h3", m.name));
    card.append(el("p", `${m.version} · ${m.author || "unknown author"} · ${m.category || "uncategorised"}`));
    card.append(el("p", m.description || "Installed plugin — not in the current registry listing."));
    const { notes } = capabilityNotes(m);
    card.append(el("p", notes.join(" · "), "muted"));
    appendStorage(card, current);
    card.append(el("p", "Not in the current registry listing; enable, open and remove still work.", "muted"));
    card.append(
      button(current.enabled ? "Disable" : "Enable", () => {
        if (running && running.id === m.id) stopRunning();
        commit(installed.map(e => e.manifest.id === m.id ? { ...e, enabled: !e.enabled } : e));
        status(`${m.name} ${current.enabled ? "disabled" : "enabled"}.`);
      }),
    );
    if (current.enabled) {
      card.append(button(running && running.id === m.id ? "Running — show" : "Open", () => openPlugin(current)));
    }
    card.append(button("Remove", () => {
      if (running && running.id === m.id) stopRunning();
      commit(installed.filter(e => e.manifest.id !== m.id));
      byId("plugins-marketplace-detail").replaceChildren();
      status(`${m.name} removed.`);
    }));
    return card;
  }

  function render() {
    const grid = byId("plugins-marketplace");
    grid.replaceChildren();
    if (storageError) {
      grid.append(el("p", `Marketplace plugin storage cannot be used: ${storageError}`, "muted"));
      return;
    }
    if (offlineNotice) grid.append(el("p", offlineNotice, "plugin-update"));
    if (registryTrust === "verified") {
      grid.append(el("p", "Registry signature verified.", "muted"));
    } else if (registryTrust === "unsigned" || registryTrust === "unsupported") {
      grid.append(el("p", registryTrust === "unsigned"
        ? "This registry has no signature yet (legacy unsigned mode). Downloads are still SHA-256 verified against the listing before install."
        : "This system cannot verify the registry signature (no Ed25519 support). Downloads are still SHA-256 verified against the listing before install.", "plugin-update"));
    }
    let updates = [];
    try { updates = registryApi.updatesAvailable(installed.map(e => e.manifest), registry); }
    catch (_) { updates = []; }
    const updateIds = new Set(updates.map(u => u.id));
    if (updates.length >= 2) {
      grid.append(button(`Update all (${updates.length})`, () => stageUpdateAll(updates)));
    }

    const filtered = registryApi.filterEntries(registry, filterText)
      .filter(entry => !categoryFilter || entry.category === categoryFilter);
    const listed = registryApi.sortEntries(filtered, sortBy);
    const listedIds = new Set(registry.map(e => e.id));
    for (const entry of listed) {
      const current = installed.find(e => e.manifest.id === entry.id);
      const card = el("article", undefined, "plugin-card");
      const title = el("h3", entry.name);
      if (entry.official) title.append(el("span", "official", "plugin-badge"));
      card.append(title);
      card.append(el("p", `${entry.version} · ${entry.author} · ${entry.category}${entry.minAppVersion ? ` · requires app ≥ ${entry.minAppVersion}` : ""}`));
      card.append(el("p", entry.description));
      const { notes } = capabilityNotes(entry);
      card.append(el("p", notes.join(" · "), "muted"));
      if (current) appendStorage(card, current);

      const tooNew = entry.minAppVersion && appVersion && registryApi.compareSemver(entry.minAppVersion, appVersion) > 0;
      if (tooNew) {
        card.append(el("p", `Requires Beemuu ${entry.minAppVersion} or newer; this build is ${appVersion}.`, "muted"));
      } else if (!current) {
        card.append(button("Install", () => stageInstall(entry)));
      } else {
        if (updateIds.has(entry.id)) {
          card.append(el("p", `Update available: ${current.manifest.version} → ${entry.version}`, "plugin-update"));
          card.append(button("Update", () => stageInstall(entry)));
        }
        card.append(
          button(current.enabled ? "Disable" : "Enable", () => {
            if (running && running.id === entry.id) stopRunning();
            commit(installed.map(e => e.manifest.id === entry.id ? { ...e, enabled: !e.enabled } : e));
            status(`${entry.name} ${current.enabled ? "disabled" : "enabled"}.`);
          }),
        );
        if (current.enabled) {
          card.append(button(running && running.id === entry.id ? "Running — show" : "Open", () => openPlugin(current)));
        }
        card.append(button("Remove", () => {
          if (running && running.id === entry.id) stopRunning();
          commit(installed.filter(e => e.manifest.id !== entry.id));
          byId("plugins-marketplace-detail").replaceChildren();
          status(`${entry.name} removed.`);
        }));
      }
      grid.append(card);
    }
    /* Installed plugins missing from the listing are always manageable —
     * filtered by the same query so search behaves consistently. */
    const unlisted = installed.filter(e => !listedIds.has(e.manifest.id));
    const unlistedManifests = registryApi.filterEntries(unlisted.map(e => e.manifest), filterText)
      .filter(manifest => !categoryFilter || manifest.category === categoryFilter);
    const visibleUnlisted = registryApi.sortEntries(unlistedManifests, sortBy);
    for (const manifest of visibleUnlisted) {
      const current = unlisted.find(e => e.manifest.id === manifest.id);
      grid.append(cardForInstalledOnly(current));
    }
    if (!listed.length && !visibleUnlisted.length) {
      grid.append(el("p", filterText ? "No plugins match your search." : categoryFilter ? "No plugins match this category." : "Marketplace is empty or unavailable. Try Refresh.", "muted"));
    }
  }

  async function refresh() {
    const grid = byId("plugins-marketplace");
    grid.replaceChildren(el("p", "Loading marketplace…", "muted"));
    try {
      const response = await fetch(`${registryUrl}/registry.json`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      /* Sign exactly the bytes we received — never a re-serialization. */
      const bytes = new Uint8Array(await response.arrayBuffer());

      /* Signature gate (v5.4.0): a present-but-invalid signature refuses the
       * listing outright (cache fallback). A missing signature is the legacy
       * unsigned path — allowed with a visible notice. */
      let sigText = null;
      try {
        const sigResponse = await fetch(`${registryUrl}/registry.json.sig`);
        if (sigResponse.ok) sigText = await sigResponse.text();
      } catch (_) { sigText = null; }
      if (sigText && verifyApi) {
        const verdict = await verifyApi.verifyRegistry(bytes, sigText);
        if (verdict === "invalid") throw new Error("registry signature verification failed — the listing was refused");
        registryTrust = verdict; // "verified" or "unsupported"
      } else {
        registryTrust = "unsigned";
      }

      registry = registryApi.validateRegistry(JSON.parse(new TextDecoder().decode(bytes)));
      offlineNotice = "";
      try { storeApi.saveRegistryCache(window.localStorage, registry, new Date().toISOString()); }
      catch (_) { /* A full or blocked cache must never break browsing. */ }
    } catch (e) {
      /* Offline path: fall back to the last-good registry (re-validated —
       * cached JSON is not inherently trustworthy), else to installed-only
       * cards. Management never depends on the network. */
      const cached = storeApi.loadRegistryCache(window.localStorage);
      let restored = null;
      if (cached) {
        try { restored = registryApi.validateRegistry({ plugins: cached.entries }); }
        catch (_) { restored = null; }
      }
      if (restored) {
        registry = restored;
        registryTrust = "";
        offlineNotice = `Marketplace could not be refreshed (${e.message}). Showing the listing cached ${cached.fetchedAt.slice(0, 10)}; downloads may fail, but installed plugins are fully manageable.`;
      } else {
        registry = [];
        registryTrust = "";
        offlineNotice = `Marketplace unavailable: ${e.message}. Showing installed plugins only — they remain fully manageable.`;
      }
    }
    render();
  }

  byId("plugins-marketplace-refresh").addEventListener("click", refresh);
  const filterInput = byId("plugins-marketplace-filter");
  if (filterInput) {
    filterInput.addEventListener("input", () => { filterText = filterInput.value; render(); });
  }
  const sortInput = byId("plugins-marketplace-sort");
  if (sortInput) {
    sortBy = sortInput.value;
    sortInput.addEventListener("change", () => { sortBy = sortInput.value; render(); });
  }
  document.querySelectorAll("#plugins-marketplace-categories [data-category]").forEach(categoryButton => {
    categoryButton.addEventListener("click", () => {
      categoryFilter = categoryButton.dataset.category;
      document.querySelectorAll("#plugins-marketplace-categories [data-category]").forEach(other => {
        const selected = other === categoryButton;
        other.setAttribute("aria-pressed", String(selected));
        other.classList.toggle("btn-primary", selected);
      });
      render();
    });
  });
  const sideloadInput = byId("plugins-marketplace-sideload");
  if (sideloadInput) {
    sideloadInput.addEventListener("change", async () => {
      const file = sideloadInput.files && sideloadInput.files[0];
      if (!file) return;
      try { await stageSideload(file); }
      catch (e) { status(`Sideload failed: ${e.message || e}`); }
      finally { sideloadInput.value = ""; } // allow picking the same file again
    });
  }
  document.querySelectorAll(".tab").forEach(tab => tab.addEventListener("click", () => {
    if (tab.dataset.view !== "plugins") stopRunning();
  }));

  try {
    installed = storeApi.load(window.localStorage);
  } catch (e) {
    storageError = e.message;
  }
  await refresh();
  if (storageError) render(); // surface the storage problem over the registry view
};
