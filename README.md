# herdr-setup

My Herdr customizations, layered on top of the shipped `main` layout. Only files here are mine; everything else stays Herdr's.

## Contents

- `layouts/my-layout.json` — clone of `main` with a custom sidebar mod, theme `vilsol`, Hack Nerd Font 13 (regular), terminal line height 1.2.
- `mods/my-side/` — cloned `sheet-side` sidebar mod:
  - agents list: only current space, two-line rows (topic + live omp activity scraped from the terminal / status fallback), space name removed, no sort toggle
  - spaces list: two-line rows with agent status counts (`needs you N · N working · N done · N idle`)
  - active subagents: the working agent row shows a `N sub` badge and the space row adds `N sub`; counts come from `herdr.subagents` terminal labels published by the omp extension (`omp/extensions/herdr-subagents.js`) and Claude Code hooks (`claude/hooks/herdr-subagents.py` + `claude/settings.hooks.json`), plus working child terminals started with `hc run`
  - Claude cache TTL: main Claude agent rows append `59m` (expires after 1h since the last main assistant message) and Claude spaces show the soonest `Nm` value; expiry timestamps come from the same Claude hooks (`herdr.cache_expires` label)
  - space agent icon: the space row's second line starts with the `program.icon` of the most common agent program among the live agents in that space (compact rail cells show it as the mark)
  - done celebration: a short native pulse and sparkles on a space row when an agent changes from working to idle/done; palette command **Celebrate** triggers it manually on the active space
  - context usage: agent and space rows show context `N%` (space = max among its agents; warning ≥70%, error ≥85%), joined to cache TTL as `52m · 48%` when both exist. Labels come from the omp extension (`omp/extensions/herdr-subagents.js`) and the Claude hook (`claude/hooks/herdr-subagents.py`)
- `mods/theme-editor/` — "Theme colors" window: pick any theme color (swatches, hex field, RGB sliders). Edits save to `themes/<name>.json` (following symlinks) and apply live. Opens from the sidebar pencil button, the palette ("Theme colors"), or `herdr-app do mod.open --name theme-editor`.
- `mods/claude-usage/` — Claude usage indicator above Spaces: reads `~/.claude/usage-cache.json` written by the DMS `get-claude-usage` plugin (no statusline hook), shows the available 5h/weekly limit with pace marker and reset countdown, and refreshes via `get-claude-usage` on click or when the cache is stale.
- `mods/gopob/` — GoPoB right-sidebar panel: mirrors a Claude agent's active `mcp__gopob__*` session from `claude/hooks/gopob-observer.py` state files (`~/.local/state/herdr-gopob/<terminal>.json`), showing the build, stats, resists, points, recent edit deltas and live tool activity.
- `mods/my-tabs/` — cloned shipped `sheet-tabs` (renamed to avoid the read-only shipped folder) with the dynamic **GoPoB** panel button: it appears for the focused agent when a GoPoB state exists, auto-opens on first use, and hides when focus moves to an agent without one.
- `mods/preview-plus/` — vendored copy of Preview Plus (see its `LICENSE` and `THIRD_PARTY.md`) with the fast virtualized Markdown renderer, scrollbar fixes and external-link handling used by `preview-link`.
- `mods/preview-link/` — terminal file-link handler: Ctrl/Cmd-clicking a file path opens it in the Preview Plus right-sidebar panel.
- `claude/hooks/` — Claude Code hooks: `herdr-subagents.py` (subagents, cache TTL, context %) and `gopob-observer.py` (GoPoB MCP build mirror).
- `claude/settings.hooks.json` — hook entries to merge into `~/.claude/settings.json`.
- `omp/extensions/herdr-subagents.js` — omp extension publishing subagent counts and context % terminal labels.
- `claude-usage/` and `claude-usage.nix` — source and Nix package for the Go `get-claude-usage` backend used by the DMS Claude Usage plugin and `mods/claude-usage`.
- `themes/vilsol.json` — Warp Vilsol palette, accent `#ff6600`, background Herdr graphite `#17191d`.

## Install (symlink into Herdr's config home)

```sh
mkdir -p ~/.config/herdr-app/layouts ~/.config/herdr-app/mods ~/.config/herdr-app/themes \
  ~/.claude/hooks ~/.omp/agent/extensions ~/.local/bin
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
```

Merge the hook entries from `claude/settings.hooks.json` into `~/.claude/settings.json` (adjust the interpreter path if `python3` is not on your shell PATH). Build the Claude usage backend with `cd claude-usage && mise run build`, then install `claude-usage/get-claude-usage` into a directory on Herdr's PATH such as `~/.local/bin`, or use `claude-usage.nix` with home-manager.

Or copy the files instead of symlinking; editing them in this repo hot-reloads when symlinked.

Settings used (all defaults except `sidebar_button`): Settings > Look for `my-layout` — `pane_gaps: off`, `sidebar_button: rail`, `space_marks: color`, `helpers: show`.

## Shipped dependencies (replaced on every Herdr update — recheck after updates)

- `layouts/my-layout.json` references shipped mods: `sheet-pane`, `changes`; `preview` uses `mods/my-tabs/preview.svg`. `mods/my-tabs/` is a repo-owned clone of the shipped `sheet-tabs` module, updated by hand after Herdr updates. `mods/preview-plus/` is a vendored third-party mod, not shipped by Herdr.
- `mods/my-side/` opens shipped overlays: `worktree`, `machine-add`.
- `mods/my-side/` uses shipped assets: `mods/workspace-chrome/*.svg`, `frame/welcome/herdr.png`.
- `mods/theme-editor/` edits `themes/<name>.json` via `writeTextFile` after resolving symlinks with `realpath`; depends on the `theme()`/`themes()` color names.
- `mods/claude-usage/` reads `~/.claude/usage-cache.json` and falls back to `get-claude-usage`; depends on the DMS Claude Code Usage backend (source in `claude-usage/`) being built and installed.
- `mods/gopob/` depends on `claude/hooks/gopob-observer.py` being installed and wired into `~/.claude/settings.json` for `mcp__gopob__*` Pre/PostToolUse, PostToolUseFailure, Stop and session lifecycle events.
- `claude-usage/get-claude-usage` is a build output and is ignored by git.
- Cloned against Herdr `0.1.21`.

After a Herdr update, check: sidebar top/search, space rows, pane headers, Files/Changes panel, space context menu, New worktree, machine warning, Theme colors window.
