# BeeEmUu v6.0.0 — Cockpit

Released 2026-12-03.

v6.0.0 is the shell release: navigation, the command surface and the preference
layer were rebuilt around the panels. The work proposed for 5.7–5.9 was absorbed
into this release instead of shipping as three thin chrome minors —
[docs/v5.7_to_v6.0_plan.md](docs/v5.7_to_v6.0_plan.md) records that decision.

## What's new

- **Grouped navigation rail.** The flat tab strip becomes a left rail grouped
  into Diagnose, Data, Vehicle and Extend, each with a hint. A group's label
  disappears when the current mode hides every tab in it.
- **Command palette (`Ctrl+K`).** Fuzzy search over every view and over the
  controls the shell may reach: connect, export a backup, restore a backup,
  discover ENET vehicles, refresh the marketplace, open Share / Export, About.
  Enter runs the highlighted command, switching to the owning view first for
  actions.
- **Keyboard-first shell.** `Ctrl+B` hides or shows the rail, `Ctrl+1…9` jumps
  to the nth visible view, `Ctrl+Shift+D` switches density, `?` opens the
  shortcut reference, `Esc` closes overlays.
- **Density.** Comfortable / compact tightens the content and panel chrome.
- **Shell preferences.** Rail state, density and palette use live in
  `beeemuu.shell.v1` and travel inside workspace backups.

## Under the hood

- `shell_nav.js` — pure model (groups, command builder, ranking, shortcuts,
  preference shape); `shell_boot.js` — DOM layer. 22 new tests between them,
  plus the chrome/theme audit and the backup pass.
- The rail is the existing `.tab` strip, restyled and reordered, so `main.js`
  handlers, mode filtering and saved-tab restore all still apply.
- Layout is a CSS grid on `<body>`; collapsed navigation zeroes the rail column
  and `≤860px` collapses it whatever the saved state.
- A corrupt or partial shell store degrades to defaults; the store is capped at
  512 bytes and a failed save is swallowed.

## Known limits

- Panels keep their interiors; this release changes the shell around them.
- No touch/mobile shell yet.
- Light and dark themes only.

## Upgrade

v5.1.0 and newer update themselves while no vehicle is connected — or use
About → Updates → Check for updates. Manual installers for Windows (MSI,
NSIS) and Linux (deb, AppImage) are attached, all signed.
