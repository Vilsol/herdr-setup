# herdr-setup — agent notes

Personal Herdr customizations layered on top of the shipped `main` layout.
The files here are symlinked into `~/.config/herdr-app/`; edits hot-reload in the running app.

## Layout

- `layouts/my-layout.json` — clone of `main` (Herdr 0.1.21), theme `vilsol`, `font_size: 13`, sidebar mod `my-side`.
- `mods/my-side/` — cloned `sheet-side` sidebar (spaces + agents lists, menus, done celebration + palette command `Celebrate`, context % chips from `herdr.context_pct` labels).
- `mods/claude-usage/` — Claude usage sidebar indicator above Spaces; reads the DMS `get-claude-usage` cache (`~/.claude/usage-cache.json`) and falls back to `get-claude-usage` when stale; shows 5h/weekly limits, pace marker, reset countdown.
- `mods/gopob/` — GoPoB right-sidebar panel fed by `~/.claude/hooks/gopob-observer.py` state; shows build, stats, resists, points, edit deltas and live tool state.
- `mods/sheet-tabs/` — repo-owned clone of shipped `sheet-tabs` with the dynamic GoPoB panel button/tab lifecycle.
- `themes/vilsol.json` — Warp Vilsol palette.
- `README.md` — what the user sees and the install steps.

## Setup / verify

```sh
ln -sf "$PWD/layouts/my-layout.json" ~/.config/herdr-app/layouts/my-layout.json
ln -sfn "$PWD/mods/my-side" ~/.config/herdr-app/mods/my-side
ln -sfn "$PWD/mods/claude-usage" ~/.config/herdr-app/mods/claude-usage
ln -sfn "$PWD/mods/gopob" ~/.config/herdr-app/mods/gopob
ln -sfn "$PWD/mods/sheet-tabs" ~/.config/herdr-app/mods/sheet-tabs
ln -sf "$PWD/themes/vilsol.json" ~/.config/herdr-app/themes/vilsol.json
herdr-app check ~/.config/herdr-app/mods/my-side
herdr-app check ~/.config/herdr-app/mods/claude-usage
herdr-app check ~/.config/herdr-app/mods/gopob
herdr-app check ~/.config/herdr-app/mods/sheet-tabs
herdr-app do layout.switch --name my-layout
herdr-app status
```

Settings live in `~/.config/herdr-app/settings.json` (not in this repo): `layouts.my-layout.sidebar_button: "rail"`; all other layout options at defaults.

## Rules

- Read `~/.config/herdr-app/AGENTS.md` before changing layouts or mods; `herdr.d.ts` / `gpui-kit.d.ts` are the API truth.
- Shipped layouts/mods referenced by `my-layout.json` (`sheet-pane`, `files`, `changes`) and `my-side` (`worktree`, `machine-add`, `workspace-chrome` assets, `frame/welcome/herdr.png`) are replaced on Herdr updates; recheck after updates. `mods/sheet-tabs/` is a repo-owned clone (not auto-replaced); diff it against a fresh Herdr `sheet-tabs` after updates.
- `herdr-app check <mod dir>` must pass after every mod change; check `herdr-app status` for `errors`.
