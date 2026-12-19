// Theme color picker: edits the current themes/<name>.json file in place
// (following symlinks) and applies it live. Opened with `mod.open theme-editor`.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { appHome, checking, closeOverlay, exec, layout, layouts, props, readTextFile, run, settings, shared, theme, themes, writeTextFile } from "herdr";
import { hexOf, labelOf, normalizeHex, parseHex } from "./color.js";

const TERMINAL_TOKENS = ["background", "terminal_foreground", "selection", "cursor"];
const ANSI_TOKENS = Array.from({ length: 16 }, (_, i) => `ansi${i}`);
const UI_ORDER = [
  "foreground", "muted", "dim", "accent", "accent_foreground", "solid", "solid_foreground",
  "surface", "canvas", "chrome", "popover", "raised", "hover", "selected", "border", "input", "ring",
  "working", "blocked", "done", "idle", "unknown",
];
// Tokens that live at the top level of a theme file unless colors{} overrides them.
const TOP_LEVEL = {
  background: "background",
  terminal_foreground: "foreground",
  selection: "selection",
  cursor: "cursor",
};

const clone = (value) => JSON.parse(JSON.stringify(value));

// Keep the formatting of Herdr's theme files: ansi rows of 8, one color per line.
function serialize(raw) {
  const lines = ["{"];
  const keys = Object.keys(raw);
  keys.forEach((key, index) => {
    const comma = index < keys.length - 1 ? "," : "";
    const value = raw[key];
    if (key === "ansi" && Array.isArray(value)) {
      const rows = [];
      for (let i = 0; i < value.length; i += 8) {
        rows.push("    " + value.slice(i, i + 8).map((v) => JSON.stringify(v)).join(", "));
      }
      lines.push(`  "ansi": [`, ...rows.map((row, i) => `${row}${i < rows.length - 1 ? "," : ""}`), `  ]${comma}`);
    } else if (key === "colors" && value && typeof value === "object" && !Array.isArray(value)) {
      const entries = Object.entries(value);
      lines.push(`  "colors": {`);
      entries.forEach(([k, v], i) => lines.push(`    ${JSON.stringify(k)}: ${JSON.stringify(v)}${i < entries.length - 1 ? "," : ""}`));
      lines.push(`  }${comma}`);
    } else {
      lines.push(`  ${JSON.stringify(key)}: ${JSON.stringify(value)}${comma}`);
    }
  });
  lines.push("}");
  return lines.join("\n") + "\n";
}

function rawColor(raw, token) {
  if (raw?.colors && typeof raw.colors[token] === "string") return raw.colors[token];
  if (token.startsWith("ansi")) {
    const index = Number(token.slice(4));
    const value = raw?.ansi?.[index];
    return typeof value === "string" ? value : null;
  }
  const top = TOP_LEVEL[token];
  if (top && typeof raw?.[top] === "string") return raw[top];
  return null;
}

function setRawColor(raw, token, hex) {
  if (token.startsWith("ansi")) {
    const index = Number(token.slice(4));
    if (raw.colors && typeof raw.colors[token] === "string") raw.colors[token] = hex;
    else {
      if (!Array.isArray(raw.ansi)) raw.ansi = [];
      raw.ansi[index] = hex;
    }
    return;
  }
  const top = TOP_LEVEL[token];
  if (top && !(raw.colors && typeof raw.colors[token] === "string")) raw[top] = hex;
  else {
    if (!raw.colors || typeof raw.colors !== "object" || Array.isArray(raw.colors)) raw.colors = {};
    raw.colors[token] = hex;
  }
}

function currentThemeName(all) {
  const s = settings();
  const current = theme();
  const keys = Object.keys(current);
  const byColor = all.find((t) => keys.every((k) => current[k] === t.colors[k]))?.name;
  if (byColor) return byColor;
  const root = layout()?.theme;
  const fromRoot = typeof root === "string" ? root : root && typeof root === "object" ? (s.dark ? root.dark : root.light) : null;
  if (typeof fromRoot === "string" && all.some((t) => t.name === fromRoot)) return fromRoot;
  const chosen = s?.theme;
  if (typeof chosen === "string" && all.some((t) => t.name === chosen)) return chosen;
  if (chosen && typeof chosen === "object") {
    const name = s.dark ? chosen.dark : chosen.light;
    if (typeof name === "string" && all.some((t) => t.name === name)) return name;
  }
  return null;
}

async function resolveRealPath(path) {
  try {
    const r = await exec("realpath", [path]);
    if (r.code === 0 && r.stdout.trim()) return r.stdout.trim();
  } catch {}
  return path;
}

export default class ThemeEditor extends View {
  init(_props, cx) {
    this.loading = true;
    this.error = "";
    this.status = "";
    this.saving = false;
    this.hexFocused = false;
    this.hexInvalid = false;
    this.saveTask = null;
    this.name = null;
    this.raw = null;
    this.colors = {};
    this.touched = new Set();
    this.rgb = { r: 0, g: 0, b: 0 };
    this.selected = null;
    this.editable = [];
    this.groups = { terminal: [], ansi: [], ui: [] };
    this.handle = cx.focus_handle();
    if (checking()) return;

    this.hexInput = InputState.new({ placeholder: "#rrggbb" });
    this.hexInput.on("change", (_e, cx) => this.hexChanged(cx));
    this.hexInput.on("submit", (_e, cx) => this.submitHex(cx));
    this.hexInput.on("focus", (_e, cx) => { this.hexFocused = true; cx.notify(); });
    this.hexInput.on("blur", (_e, cx) => { this.hexFocused = false; cx.notify(); });

    cx.timer.after(120, () => this.handle.focus());
    cx.spawn(async (cx) => { await this.load(cx); });
  }

  async load(cx) {
    this.loading = true;
    cx.notify();
    try {
      const all = themes();
      const layoutNames = layouts();
      const shownLayout = shared("layout");
      const editable = [];
      for (const t of all) {
        // A theme named like a layout belongs to that layout (e.g. win98).
        if (layoutNames.includes(t.name) && t.name !== shownLayout) continue;
        const path = `${appHome()}/themes/${t.name}.json`;
        const text = await readTextFile(path).catch(() => null);
        if (text !== null) editable.push({ name: t.name, path, text, colors: { ...t.colors } });
      }
      this.editable = editable;
      if (!editable.length) {
        this.error = "No editable themes found in themes/*.json.";
        this.loading = false;
        cx.notify();
        return;
      }
      const current = currentThemeName(all);
      const pick = editable.find((e) => e.name === current) ?? editable[0];
      await this.openTheme(pick, cx, false);
    } catch (e) {
      this.error = `Couldn't load themes: ${String(e)}`;
    }
    this.loading = false;
    cx.notify();
  }

  async openTheme(entry, cx, apply) {
    const name = typeof entry === "string" ? entry : entry.name;
    let file = typeof entry === "string" ? null : entry;
    if (!file) {
      const path = `${appHome()}/themes/${name}.json`;
      const text = await readTextFile(path).catch(() => null);
      if (text === null) { this.error = `themes/${name}.json no longer exists.`; cx.notify(); return; }
      const t = themes().find((x) => x.name === name);
      file = { name, path, text, colors: { ...(t?.colors ?? {}) } };
    }
    let raw;
    try {
      raw = JSON.parse(file.text);
    } catch (e) {
      this.error = `themes/${name}.json is not valid JSON: ${String(e)}`;
      cx.notify();
      return;
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      this.error = `themes/${name}.json must contain a JSON object.`;
      cx.notify();
      return;
    }
    this.saveTask?.cancel();
    this.saveTask = null;
    const realPath = await resolveRealPath(file.path);
    this.name = name;
    this.path = file.path;
    this.realPath = realPath;
    this.raw = raw;
    this.initial = { raw: clone(raw), colors: { ...file.colors } };
    this.expected = file.text;
    this.colors = { ...file.colors };
    this.touched = new Set();
    const keys = Object.keys(this.colors);
    const ui = [];
    for (const token of UI_ORDER) if (keys.includes(token)) ui.push(token);
    for (const token of keys) {
      if (TERMINAL_TOKENS.includes(token) || token.startsWith("ansi") || ui.includes(token)) continue;
      ui.push(token);
    }
    this.groups = {
      terminal: TERMINAL_TOKENS.filter((token) => keys.includes(token)),
      ansi: ANSI_TOKENS.filter((token) => keys.includes(token)),
      ui,
    };
    const available = [...this.groups.terminal, ...this.groups.ansi, ...this.groups.ui];
    const previous = this.selected;
    this.selected = available.includes(previous) ? previous : available.includes("accent") ? "accent" : available[0] ?? null;
    this.syncSelection();
    this.status = "";
    this.error = "";
    this.saving = false;
    if (apply) run("app.theme", { name });
    cx.notify();
  }

  displayColors() {
    const entry = themes().find((t) => t.name === this.name);
    if (!entry) return this.colors;
    const next = { ...entry.colors };
    for (const token of this.touched) if (this.colors[token]) next[token] = this.colors[token];
    return next;
  }

  syncSelection() {
    const hex = this.selected ? this.colors[this.selected] ?? rawColor(this.raw, this.selected) ?? "#000000" : "#000000";
    this.rgb = parseHex(hex) ?? { r: 0, g: 0, b: 0 };
    this.hexInvalid = false;
    this.hexInput?.set_value(hex);
  }

  selectToken(token, cx) {
    if (this.selected === token) return;
    this.selected = token;
    this.syncSelection();
    cx.notify();
  }

  setChannel(channel, factor, cx) {
    if (!this.selected) return;
    const value = Math.max(0, Math.min(255, Math.round(factor * 255)));
    if (this.rgb[channel] === value) return;
    this.rgb = { ...this.rgb, [channel]: value };
    const hex = hexOf(this.rgb);
    this.hexInvalid = false;
    this.hexInput?.set_value(hex);
    this.applyToken(this.selected, hex, cx);
  }

  dragChannel(channel, event, cx) {
    const width = event.bounds?.width;
    const x = event.local_position?.x;
    if (!width || x === undefined) return;
    this.setChannel(channel, x / width, cx);
  }

  hexChanged(cx) {
    const text = this.hexInput.value();
    const hex = normalizeHex(text);
    if (!hex) {
      this.hexInvalid = text.trim().length > 0;
      cx.notify();
      return;
    }
    this.hexInvalid = false;
    if (!this.selected || hex === this.colors[this.selected]) { cx.notify(); return; }
    this.rgb = parseHex(hex);
    this.applyToken(this.selected, hex, cx);
  }

  submitHex(cx) {
    const hex = normalizeHex(this.hexInput.value());
    if (!hex) {
      this.hexInvalid = false;
      this.syncSelection();
      cx.notify();
      return;
    }
    if (this.selected && hex !== this.colors[this.selected]) {
      this.rgb = parseHex(hex);
      this.hexInput.set_value(hex);
      this.applyToken(this.selected, hex, cx);
      return;
    }
    this.hexInput.set_value(hex);
    cx.notify();
  }

  applyToken(token, hex, cx) {
    if (!this.raw || !token) return;
    setRawColor(this.raw, token, hex);
    this.colors[token] = hex;
    this.touched.add(token);
    this.status = "";
    this.error = "";
    this.scheduleSave(cx);
    cx.notify();
  }

  scheduleSave(cx) {
    this.saveTask?.cancel();
    this.saveTask = cx.timer.after(160, (cx) => {
      this.saveTask = null;
      this.save(cx);
    });
  }

  async save(cx) {
    if (!this.raw || !this.realPath) return;
    if (this.saving) return;
    const text = serialize(this.raw);
    if (text === this.expected) {
      if (this.status === "saving") { this.status = "saved"; cx.notify(); }
      return;
    }
    const name = this.name;
    const path = this.realPath;
    const expected = this.expected;
    this.saving = true;
    this.status = "saving";
    this.error = "";
    cx.notify();
    try {
      await writeTextFile(path, text, expected);
      if (this.name !== name) return;
      this.expected = text;
      this.status = "saved";
      run("app.theme", { name });
    } catch (e) {
      if (this.name !== name) return;
      this.status = "error";
      this.error = `Couldn't save themes/${name}.json: ${String(e)}`;
    } finally {
      this.saving = false;
      if (this.name === name) {
        if (this.status !== "error" && serialize(this.raw) !== this.expected) this.scheduleSave(cx);
        cx.notify();
      }
    }
  }

  reset(cx) {
    if (!this.initial) return;
    this.saveTask?.cancel();
    this.saveTask = null;
    this.raw = clone(this.initial.raw);
    this.colors = { ...this.initial.colors };
    this.touched = new Set();
    this.status = "";
    this.error = "";
    this.syncSelection();
    this.scheduleSave(cx);
    cx.notify();
  }

  reload(cx) {
    if (!this.name) return;
    this.saveTask?.cancel();
    this.saveTask = null;
    cx.spawn(async (cx) => { await this.openTheme(this.name, cx, false); });
  }

  switchTheme(name, cx) {
    if (name === this.name) return;
    this.saveTask?.cancel();
    this.saveTask = null;
    cx.spawn(async (cx) => {
      if (this.raw && serialize(this.raw) !== this.expected) await this.save(cx);
      if (this.status === "error") return;
      await this.openTheme(name, cx, true);
    });
  }

  done(cx) {
    this.saveTask?.cancel();
    this.saveTask = null;
    cx.spawn(async (cx) => {
      if (this.raw && this.realPath && serialize(this.raw) !== this.expected) await this.save(cx);
      const overlay = props()?.overlay;
      if (overlay) closeOverlay(overlay);
    });
  }

  async close(cx) {
    this.saveTask?.cancel();
    this.saveTask = null;
    if (this.raw && this.realPath && serialize(this.raw) !== this.expected) {
      try { await this.save(cx); } catch {}
    }
  }

  button(t, id, label, primary, action) {
    return h_flex().id(id).h(28).px(12).items_center().rounded(7).border_1()
      .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12).font_medium().cursor_pointer()
      .hover((s) => s.opacity(0.88))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => action(cx)).child(label);
  }

  renderHeader(t, cx) {
    const chips = this.editable.map((entry) => {
      const active = entry.name === this.name;
      return h_flex().id(`te-theme-${entry.name}`).h(24).px(9).items_center().rounded(6).cursor_pointer()
        .border_1().border_color(active ? t.accent : t.input).bg(active ? t.selected : t.raised)
        .text_size(11.5).text_color(active ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => this.switchTheme(entry.name, cx)).child(entry.name);
    });
    return v_flex().flex_none().gap(10)
      .child(h_flex().items_center().gap(10)
        .child(div().text_size(15).font_semibold().child("Theme colors"))
        .child(div().text_size(11).text_color(t.dim).child(`themes/${this.name}.json`))
        .child(div().flex_1())
        .child(h_flex().id("te-close").size(24).items_center().justify_center().rounded(6).cursor_pointer()
          .text_size(15).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => this.done(cx)).child("×")))
      .child(h_flex().gap(6).children(chips));
  }

  renderList(t, cx) {
    const colors = this.displayColors();
    const row = (token) => {
      const selected = token === this.selected;
      const hex = colors[token] ?? "#000000";
      return h_flex().id(`te-token-${token}`).h(28).flex_none().items_center().gap(8).px(7).rounded(6).cursor_pointer()
        .when(selected, (el) => el.bg(t.selected))
        .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => this.selectToken(token, cx))
        .child(div().size(16).flex_none().rounded(4).border_1().border_color(t.border).bg(hex))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(selected ? t.foreground : t.muted).child(labelOf(token)))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(hex));
    };
    const group = (title, tokens) => tokens.length
      ? [div().flex_none().pt(8).pb(2).px(7).text_size(10.5).font_medium().text_color(t.dim).child(title), ...tokens.map(row)]
      : [];
    return v_flex().id("te-list").flex_1().min_w(0).min_h(0).overflow_y_scrollbar().mode("hover")
      .children([
        ...group("Terminal", this.groups.terminal),
        ...group("ANSI", this.groups.ansi),
        ...group("Interface", this.groups.ui),
      ]);
  }

  channelStrip(t, channel, cx) {
    const segments = [];
    for (let i = 0; i < 16; i++) {
      const value = Math.round((i / 15) * 255);
      const rgb = channel === "r" ? { r: value, g: 0, b: 0 } : channel === "g" ? { r: 0, g: value, b: 0 } : { r: 0, g: 0, b: value };
      segments.push(div().flex_1().h_full().bg(hexOf(rgb)));
    }
    const value = this.rgb[channel];
    const pct = Math.min(99, Math.max(0, (value / 255) * 100));
    return h_flex().items_center().gap(8)
      .child(div().w(14).text_size(11).text_color(t.dim).child(channel.toUpperCase()))
      .child(div().id(`te-track-${channel}`).relative().flex_1().h(16).rounded(4).border_1().border_color(t.border).cursor_pointer()
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.dragChannel(channel, e, cx); })
        .on_mouse_move((e, cx) => { if (e.pressed_button === "left") this.dragChannel(channel, e, cx); })
        .child(h_flex().size_full().rounded(4).overflow_hidden().children(segments))
        .child(div().absolute().top(0).bottom(0).left(`${pct}%`).w(2).bg(t.foreground)))
      .child(div().w(28).text_size(11).text_color(t.foreground).child(String(value)));
  }

  renderPicker(t, cx) {
    const token = this.selected;
    const hex = token ? this.colors[token] ?? "#000000" : "#000000";
    return v_flex().w(238).flex_none().min_h(0).p(12).gap(10).rounded(10).bg(t.raised).border_1().border_color(t.border)
      .child(div().h(64).w_full().rounded(8).border_1().border_color(t.input).bg(hex))
      .child(v_flex().gap(2)
        .child(div().text_size(13).font_medium().child(token ? labelOf(token) : ""))
        .child(div().text_size(10.5).text_color(t.dim).child(token ?? "")))
      .child(v_flex().gap(4)
        .child(div().text_size(10.5).text_color(t.dim).child("Hex"))
        .child(Input.new(this.hexInput).h(30).px(8).rounded(6).border_1()
          .border_color(this.hexInvalid ? t.blocked : this.hexFocused ? t.accent : t.input)
          .bg(t.background).text_color(t.foreground).on_mouse_down("left", (_e, cx) => cx.stop_propagation())))
      .child(v_flex().gap(8)
        .child(div().text_size(10.5).text_color(t.dim).child("RGB"))
        .child(this.channelStrip(t, "r", cx))
        .child(this.channelStrip(t, "g", cx))
        .child(this.channelStrip(t, "b", cx)))
      .when(this.hexInvalid, (el) => el.child(div().text_size(10.5).text_color(t.blocked).child("Use 6 hex digits, like #ff6600.")))
      .child(div().flex_1())
      .child(div().text_size(10.5).text_color(t.dim).line_height("15px")
        .child("Changes save and apply live. Reset returns to the file as it was opened."));
  }

  renderFooter(t, cx) {
    const status = this.status === "error" ? this.error
      : this.status === "saving" ? "Saving…"
      : this.status === "saved" ? "Saved"
      : "Changes apply live.";
    return h_flex().flex_none().items_center().gap(8)
      .child(div().flex_1().min_w(0).truncate().text_size(11)
        .text_color(this.status === "error" ? t.blocked : t.dim).child(status))
      .child(this.button(t, "te-reload", "Reload", false, (cx) => this.reload(cx)))
      .child(this.button(t, "te-reset", "Reset", false, (cx) => this.reset(cx)))
      .child(this.button(t, "te-done", "Done", true, (cx) => this.done(cx)));
  }

  render(cx) {
    const t = theme();
    if (this.loading) {
      return v_flex().size_full().items_center().justify_center().bg(t.popover).text_size(12.5).text_color(t.muted)
        .child("Loading theme colors…");
    }
    if (!this.name || !this.raw) {
      return v_flex().id("theme-editor").size_full().p(16).gap(12).bg(t.popover).text_color(t.foreground)
        .child(div().text_size(15).font_semibold().child("Theme colors"))
        .child(div().text_color(t.blocked).child(this.error || "No editable theme is open."))
        .child(div().flex_1())
        .child(h_flex().justify_end().child(this.button(t, "te-done", "Close", true, () => {
          const overlay = props()?.overlay;
          if (overlay) closeOverlay(overlay);
        })));
    }
    return v_flex().id("theme-editor").size_full().track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { cx.stop_propagation(); this.done(cx); }
      })
      .p(14).gap(10).bg(t.popover).text_color(t.foreground).text_size(12.5)
      .child(this.renderHeader(t, cx))
      .child(h_flex().flex_1().min_h(0).gap(12).child(this.renderList(t, cx)).child(this.renderPicker(t, cx)))
      .child(this.renderFooter(t, cx));
  }
}
