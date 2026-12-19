# herdr-setup

My Herdr customizations, layered on top of the shipped `main` layout. Only files here are mine; everything else stays Herdr's.

## Contents

- `layouts/my-layout.json` — clone of `main` with a custom sidebar mod, theme `vilsol`, font size 13.
- `mods/my-side/` — cloned `sheet-side` sidebar mod:
  - agents list: only current space, two-line rows (topic + live omp activity scraped from the terminal / status fallback), space name removed, no sort toggle
  - spaces list: two-line rows with agent status counts (`needs you N · N working · N done · N idle`)
- `themes/vilsol.json` — Warp Vilsol palette, accent `#ff6600`, background Herdr graphite `#17191d`.

## Install (symlink into Herdr's config home)

```sh
mkdir -p ~/.config/herdr-app/layouts ~/.config/herdr-app/mods ~/.config/herdr-app/themes
ln -sf "$PWD/layouts/my-layout.json" ~/.config/herdr-app/layouts/my-layout.json
ln -sfn "$PWD/mods/my-side" ~/.config/herdr-app/mods/my-side
ln -sf "$PWD/themes/vilsol.json" ~/.config/herdr-app/themes/vilsol.json
herdr-app check ~/.config/herdr-app/mods/my-side
herdr-app do layout.switch --name my-layout
```

Or copy the files instead of symlinking; editing them in this repo hot-reloads when symlinked.

Settings used (all defaults except `sidebar_button`): Settings > Look for `my-layout` — `pane_gaps: off`, `sidebar_button: rail`, `space_marks: color`, `helpers: show`.

## Shipped dependencies (replaced on every Herdr update — recheck after updates)

- `layouts/my-layout.json` references shipped mods: `sheet-tabs`, `sheet-pane`, `files`, `changes`; `preview` uses `mods/sheet-tabs/preview.svg`.
- `mods/my-side/` opens shipped overlays: `worktree`, `machine-add`.
- `mods/my-side/` uses shipped assets: `mods/workspace-chrome/*.svg`, `frame/welcome/herdr.png`.
- Cloned against Herdr `0.1.21`.

After a Herdr update, check: sidebar top/search, space rows, pane headers, Files/Changes panel, space context menu, New worktree, machine warning.
