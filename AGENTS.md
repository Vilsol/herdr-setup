# herdr-setup — agent notes

Personal Herdr customizations layered on top of the shipped `main` layout.
The files here are symlinked into `~/.config/herdr-app/`; edits hot-reload in the running app.

## Layout

- `layouts/my-layout.json` — clone of `main` (Herdr 0.1.21), theme `vilsol`, `font_size: 13`, sidebar mod `my-side`.
- `mods/my-side/` — cloned `sheet-side` sidebar (spaces + agents lists, menus).
- `themes/vilsol.json` — Warp Vilsol palette.
- `README.md` — what the user sees and the install steps.

## Setup / verify

```sh
ln -sf "$PWD/layouts/my-layout.json" ~/.config/herdr-app/layouts/my-layout.json
ln -sfn "$PWD/mods/my-side" ~/.config/herdr-app/mods/my-side
ln -sf "$PWD/themes/vilsol.json" ~/.config/herdr-app/themes/vilsol.json
herdr-app check ~/.config/herdr-app/mods/my-side
herdr-app do layout.switch --name my-layout
herdr-app status
```

Settings live in `~/.config/herdr-app/settings.json` (not in this repo): `layouts.my-layout.sidebar_button: "rail"`; all other layout options at defaults.

## Rules

- Read `~/.config/herdr-app/AGENTS.md` before changing layouts or mods; `herdr.d.ts` / `gpui-kit.d.ts` are the API truth.
- Shipped layouts/mods referenced by `my-layout.json` (`sheet-tabs`, `sheet-pane`, `files`, `changes`) and `my-side` (`worktree`, `machine-add`, `workspace-chrome` assets, `frame/welcome/herdr.png`) are replaced on Herdr updates; recheck after updates.
- `herdr-app check <mod dir>` must pass after every mod change; check `herdr-app status` for `errors`.
