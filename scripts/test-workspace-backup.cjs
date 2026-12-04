/* Real-browser smoke for workspace backup/restore (v5.6.0 update 7).
 * Tauri boundary is stubbed; no vehicle commands and no real files are touched.
 * Run: node scripts/test-workspace-backup.cjs
 */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");

const GARAGE_A = JSON.stringify({ version: 1, activeId: "car-a", vehicles: [{ id: "car-a", label: "E90 335i", vin: null, model: "", chassis: "", updatedAt: 1 }] });
const GARAGE_B = JSON.stringify({ version: 1, activeId: "car-b", vehicles: [{ id: "car-b", label: "F30 340i", vin: null, model: "", chassis: "", updatedAt: 2 }] });
const PREFS = JSON.stringify({ version: 1, theme: "dark", mode: "advanced", activeTab: "info" });
const OLD_PREFS = JSON.stringify({ version: 1, theme: "light", mode: "basic" });

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on("pageerror", error => console.error("APP:", error.message));
    page.on("dialog", dialog => dialog.accept());

    await page.addInitScript(() => {
      window.__testFiles = {};
      window.__lastBackup = null;
      window.__TAURI__ = {
        core: {
          invoke: async (command, args) => {
            if (command === "read_export_text") {
              if (!Object.prototype.hasOwnProperty.call(window.__testFiles, args.filename)) throw new Error("file not found");
              return window.__testFiles[args.filename];
            }
            if (command === "export_text") {
              if (args.filename.startsWith("beeemuu-workspace-")) window.__lastBackup = args;
              else window.__testFiles[args.filename] = args.content;
              return "C:/test/beeemuu-exports/" + args.filename;
            }
            if (command === "list_profiles") return [{ id: "sim", label: "Simulator" }];
            if (command === "list_ports") return [];
            if (command === "list_exports") return [];
            if (command === "list_service_functions") return [];
            if (command === "load_workspace") return {};
            return null;
          },
        },
        app: { getVersion: async () => "5.5.0" },
        event: { listen: async () => () => {} },
      };
    });

    await page.goto("file://" + path.resolve(__dirname, "../src/index.html"));
    await page.waitForSelector("#backup-panel", { state: "attached" });
    if (await page.locator("#modal-accept").isVisible()) await page.locator("#modal-accept").click();
    await page.locator('.tab[data-view="info"]').click();
    await page.waitForSelector("#backup-panel", { state: "visible" });

    await page.evaluate(({ garage, prefs }) => {
      localStorage.clear();
      localStorage.setItem("beeemuu.garage.v1", garage);
      window.__testFiles["workspace.json"] = prefs;
    }, { garage: GARAGE_A, prefs: PREFS });

    await page.locator("#backup-include-prefs").check();
    await page.locator("#backup-export").click();
    await page.waitForFunction(() => /Exported 1 record\(s\) and 1 preference file/.test(document.getElementById("backup-status").textContent));

    const backupText = await page.evaluate(() => {
      if (!window.__lastBackup) throw new Error("no backup export was captured");
      return window.__lastBackup.content;
    });
    const parsed = JSON.parse(backupText);
    assert.equal(parsed.version, 2, "backup format should be v2");
    assert.equal(parsed.files["workspace.json"], PREFS, "preferences should be in the backup");
    assert.equal(parsed.records["beeemuu.garage.v1"], GARAGE_A);

    // Diverge the local workspace, then preview and restore both items.
    await page.evaluate(({ garageB, oldPrefs, text }) => {
      localStorage.setItem("beeemuu.garage.v1", garageB);
      window.__testFiles["workspace.json"] = oldPrefs;
      const input = document.getElementById("backup-file");
      const transfer = new DataTransfer();
      transfer.items.add(new File([text], "beeemuu-workspace.json", { type: "application/json" }));
      input.files = transfer.files;
      input.dispatchEvent(new Event("change"));
    }, { garageB: GARAGE_B, oldPrefs: OLD_PREFS, text: backupText });

    await page.waitForSelector(".backup-table");
    const tableText = await page.locator(".backup-table").innerText();
    assert.match(tableText, /BeeEmUu preferences/);
    assert.match(tableText, /Changed/);
    assert.equal(await page.locator('#backup-preview input[data-key="file:workspace.json"]').isChecked(), false);

    await page.evaluate(() => {
      for (const key of ["beeemuu.garage.v1", "file:workspace.json"]) {
        const box = [...document.querySelectorAll(".backup-table input[type=checkbox]")].find(item => item.dataset.key === key);
        box.checked = true;
        box.dispatchEvent(new Event("change"));
      }
    });
    await page.locator("#backup-apply").click();
    await page.waitForFunction(() => /Restored 1 record\(s\) and 1 preference file/.test(document.getElementById("backup-status").textContent));

    const afterRestore = await page.evaluate(() => ({
      garage: localStorage.getItem("beeemuu.garage.v1"),
      prefs: window.__testFiles["workspace.json"],
      snapshot: !!localStorage.getItem("beeemuu.backup.pre-restore.v1"),
    }));
    assert.equal(afterRestore.garage, GARAGE_A);
    assert.equal(afterRestore.prefs, PREFS);
    assert.equal(afterRestore.snapshot, true);
    assert.equal(await page.locator("#backup-undo").isHidden(), false);

    await page.locator("#backup-undo").click();
    await page.waitForFunction(() => /Undo complete/.test(document.getElementById("backup-status").textContent));
    const afterUndo = await page.evaluate(() => ({
      garage: localStorage.getItem("beeemuu.garage.v1"),
      prefs: window.__testFiles["workspace.json"],
      snapshot: localStorage.getItem("beeemuu.backup.pre-restore.v1"),
    }));
    assert.equal(afterUndo.garage, GARAGE_B);
    assert.equal(afterUndo.prefs, OLD_PREFS);
    assert.equal(afterUndo.snapshot, null);
    assert.equal(await page.locator("#backup-undo").isHidden(), true);

    console.log("workspace backup smoke: export, preference preview, selective restore, and undo OK");
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
