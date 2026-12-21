# herdr-setup — agent notes

Personal Herdr customizations layered on top of the shipped `main` layout.
The files here are symlinked into `~/.config/herdr-app/` (and hooks/extension into `~/.claude/` and `~/.omp/`); edits hot-reload in the running app where supported.

## Layout

- `layouts/my-layout.json` — clone of `main` (Herdr 0.1.21), theme `vilsol`, `font_size: 13`, sidebar mod `my-side`.
- `mods/my-side/` — cloned `sheet-side` sidebar (spaces + agents lists, menus, done celebration + palette command `Celebrate`, context % chips from `herdr.context_pct` labels).
- `mods/claude-usage/` — Claude usage sidebar indicator above Spaces; reads the DMS `get-claude-usage` cache (`~/.claude/usage-cache.json`) and falls back to `get-claude-usage` when stale; shows 5h/weekly limits, pace marker, reset countdown.
- `mods/gopob/` — GoPoB right-sidebar panel fed by `claude/hooks/gopob-observer.py` state; shows build, stats, resists, points, edit deltas and live tool state.
- `mods/my-tabs/` — repo-owned clone of shipped `sheet-tabs` (renamed to avoid the read-only shipped folder) with the dynamic GoPoB panel button/tab lifecycle.
- `mods/preview-plus/` — vendored third-party Preview Plus with fast Markdown renderer and external-link handling.
- `mods/preview-link/` — terminal file-link handler forwarding to Preview Plus (`preview-plus.open`).
- `claude/hooks/` — `herdr-subagents.py` and `gopob-observer.py` Claude Code hooks.
- `claude/settings.hooks.json` — hook entries to merge into `~/.claude/settings.json`.
- `omp/extensions/herdr-subagents.js` — omp extension for `herdr.subagents` and `herdr.context_pct` labels.
- `claude-usage/` + `claude-usage.nix` — Go `get-claude-usage` backend source/package.
- `themes/vilsol.json` — Warp Vilsol palette.
- `README.md` — what the user sees and the install steps.

## Setup / verify

```sh
ln -sf "$PWD/layouts/my-layout.json" ~/.config/herdr-app/layouts/my-layout.json
ln -sfn "$PWD/mods/my-side" ~/.config/herdr-app/mods/my-side
ln -sfn "$PWD/mods/claude-usage" ~/.config/herdr-app/mods/claude-usage
ln -sfn "$PWD/mods/gopob" ~/.config/herdr-app/mods/gopob
ln -sfn "$PWD/mods/preview-plus" ~/.config/herdr-app/mods/preview-plus
ln -sfn "$PWD/mods/preview-link" ~/.config/herdr-app/mods/preview-link
ln -sfn "$PWD/mods/my-tabs" ~/.config/herdr-app/mods/my-tabs
ln -sfn "$PWD/mods/theme-editor" ~/.config/herdr-app/mods/theme-editor
ln -sfn "$PWD/claude/hooks/herdr-subagents.py" ~/.claude/hooks/herdr-subagents.py
ln -sfn "$PWD/claude/hooks/gopob-observer.py" ~/.claude/hooks/gopob-observer.py
ln -sfn "$PWD/omp/extensions/herdr-subagents.js" ~/.omp/agent/extensions/herdr-subagents.js
ln -sf "$PWD/themes/vilsol.json" ~/.config/herdr-app/themes/vilsol.json
herdr-app check ~/.config/herdr-app/mods/my-side
herdr-app check ~/.config/herdr-app/mods/claude-usage
herdr-app check ~/.config/herdr-app/mods/gopob
herdr-app check ~/.config/herdr-app/mods/preview-plus
herdr-app check ~/.config/herdr-app/mods/preview-link
herdr-app check ~/.config/herdr-app/mods/my-tabs
herdr-app check ~/.config/herdr-app/mods/theme-editor
herdr-app do layout.switch --name my-layout
herdr-app status
```

Settings live in `~/.config/herdr-app/settings.json` (not in this repo): `layouts.my-layout.sidebar_button: "rail"`; all other layout options at defaults. Claude hook settings are merged from `claude/settings.hooks.json` into `~/.claude/settings.json`.

## Rules

- Read `~/.config/herdr-app/AGENTS.md` before changing layouts or mods; `herdr.d.ts` / `gpui-kit.d.ts` are the API truth.
- Shipped layouts/mods referenced by `my-layout.json` (`sheet-pane`, `changes`) and `my-side` (`worktree`, `machine-add`, `workspace-chrome` assets, `frame/welcome/herdr.png`) are replaced on Herdr updates; recheck after updates. `mods/my-tabs/` is a repo-owned clone of shipped `sheet-tabs` (not auto-replaced); diff it against a fresh Herdr `sheet-tabs` after updates. `mods/preview-plus/` is vendored source with its own license.
- `herdr-app check <mod dir>` must pass after every mod change; check `herdr-app status` for `errors`.
- Generated `.d.ts`/`jsconfig.json` files, `.cache/`, and `claude-usage/get-claude-usage` are ignored build outputs.
