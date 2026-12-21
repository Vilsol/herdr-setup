# herdr-setup

My Herdr customizations, layered on top of the shipped `main` layout. Only files here are mine; everything else stays Herdr's.

## Contents

- `layouts/my-layout.json` — clone of `main` with a custom sidebar mod, theme `vilsol`, Hack Nerd Font 13 (regular), terminal line height 1.2.
- `mods/my-side/` — cloned `sheet-side` sidebar mod:
  - agents list: only current space, two-line rows (topic + live omp activity scraped from the terminal / status fallback), space name removed, no sort toggle
  - spaces list: two-line rows with agent status counts (`needs you N · N working · N done · N idle`)
  - active subagents: the working agent row shows a `N sub` badge and the space row adds `N sub`; counts come from `herdr.subagents` terminal labels published by the omp extension (`~/.omp/agent/extensions/herdr-subagents.js`) and Claude Code hooks (`~/.claude/hooks/herdr-subagents.py` + `~/.claude/settings.json`), plus working child terminals started with `hc run`
  - Claude cache TTL: main Claude agent rows append `59m` (expires after 1h since the last main assistant message) and Claude spaces show the soonest `Nm` value; expiry timestamps come from the same Claude hooks (`herdr.cache_expires` label)
  - space agent icon: the space row's second line starts with the `program.icon` of the most common agent program among the live agents in that space (compact rail cells show it as the mark)
  - done celebration: a short native pulse and sparkles on a space row when an agent changes from working to idle/done; palette command **Celebrate** triggers it manually on the active space
  - context usage: agent and space rows show context `N%` (space = max among its agents; warning ≥70%, error ≥85%), joined to cache TTL as `52m · 48%` when both exist. Labels come from the omp extension (`~/.omp/agent/extensions/herdr-subagents.js`) and the Claude hook (`~/.claude/hooks/herdr-subagents.py`)
- `mods/theme-editor/` — "Theme colors" window: pick any theme color (swatches, hex field, RGB sliders). Edits save to `themes/<name>.json` (following symlinks) and apply live. Opens from the sidebar pencil button, the palette ("Theme colors"), or `herdr-app do mod.open --name theme-editor`.
- `mods/claude-usage/` — Claude usage indicator above Spaces: reads `~/.claude/usage-cache.json` written by the DMS `get-claude-usage` plugin (no statusline hook), shows the available 5h/weekly limit with pace marker and reset countdown, and refreshes via `get-claude-usage` on click or when the cache is stale.
- `mods/gopob/` — GoPoB right-sidebar panel: mirrors a Claude agent's active `mcp__gopob__*` session from `~/.claude/hooks/gopob-observer.py` state files (`~/.local/state/herdr-gopob/<terminal>.json`), showing the build, stats, resists, points, recent edit deltas and live tool activity.
- `mods/sheet-tabs/` — cloned shipped `sheet-tabs` with the dynamic **GoPoB** panel button: it appears for the focused agent when a GoPoB state exists, auto-opens on first use, and hides when focus moves to an agent without one.
- `themes/vilsol.json` — Warp Vilsol palette, accent `#ff6600`, background Herdr graphite `#17191d`.

## Install (symlink into Herdr's config home)

```sh
mkdir -p ~/.config/herdr-app/layouts ~/.config/herdr-app/mods ~/.config/herdr-app/themes
ln -sf "$PWD/layouts/my-layout.json" ~/.config/herdr-app/layouts/my-layout.json
ln -sfn "$PWD/mods/my-side" ~/.config/herdr-app/mods/my-side
ln -sfn "$PWD/mods/claude-usage" ~/.config/herdr-app/mods/claude-usage
ln -sfn "$PWD/mods/gopob" ~/.config/herdr-app/mods/gopob
ln -sfn "$PWD/mods/sheet-tabs" ~/.config/herdr-app/mods/sheet-tabs
ln -sfn "$PWD/mods/theme-editor" ~/.config/herdr-app/mods/theme-editor
ln -sf "$PWD/themes/vilsol.json" ~/.config/herdr-app/themes/vilsol.json
herdr-app check ~/.config/herdr-app/mods/my-side
herdr-app check ~/.config/herdr-app/mods/claude-usage
herdr-app check ~/.config/herdr-app/mods/gopob
herdr-app check ~/.config/herdr-app/mods/sheet-tabs
herdr-app check ~/.config/herdr-app/mods/theme-editor
herdr-app do layout.switch --name my-layout
```

Or copy the files instead of symlinking; editing them in this repo hot-reloads when symlinked.

Settings used (all defaults except `sidebar_button`): Settings > Look for `my-layout` — `pane_gaps: off`, `sidebar_button: rail`, `space_marks: color`, `helpers: show`.

## Shipped dependencies (replaced on every Herdr update — recheck after updates)

 - `layouts/my-layout.json` references shipped mods: `sheet-pane`, `files`, `changes`; `preview` uses `mods/sheet-tabs/preview.svg`. `mods/sheet-tabs/` is a repo-owned clone of the shipped module, updated by hand after Herdr updates.
- `mods/my-side/` opens shipped overlays: `worktree`, `machine-add`.
- `mods/my-side/` uses shipped assets: `mods/workspace-chrome/*.svg`, `frame/welcome/herdr.png`.
- `mods/theme-editor/` edits `themes/<name>.json` via `writeTextFile` after resolving symlinks with `realpath`; depends on the `theme()`/`themes()` color names.
- `mods/claude-usage/` reads `~/.claude/usage-cache.json` and falls back to `get-claude-usage`; depends on the DMS Claude Code Usage backend being installed.
- `mods/gopob/` depends on `~/.claude/hooks/gopob-observer.py` being wired into `~/.claude/settings.json` for `mcp__gopob__*` Pre/PostToolUse, PostToolUseFailure, Stop and session lifecycle events.
- Cloned against Herdr `0.1.21`.

After a Herdr update, check: sidebar top/search, space rows, pane headers, Files/Changes panel, space context menu, New worktree, machine warning, Theme colors window.
