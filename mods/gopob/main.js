import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, checking, focused, home, readTextFile, settings, theme, window } from "herdr";

const STATE_DIR = () => `${home()}/.local/state/herdr-gopob`;
const safe = value => String(value || "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 160) || "terminal";
const statePath = terminal => `${STATE_DIR()}/${safe(terminal)}.json`;

function selectedTerminal() {
  return agents().find(a => a.focused)?.address ?? focused()?.agent ?? focused()?.terminal ?? null;
}

function fmtNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(abs >= 10_000_000 ? 1 : 2)}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(abs >= 10_000 ? 1 : 2).replace(/\.0+$/, "")}K`;
  if (Number.isInteger(n)) return String(Math.round(n));
  return n.toFixed(abs >= 100 ? 0 : abs >= 10 ? 1 : 2).replace(/\.0+$/, "");
}

function fmtSigned(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  const sign = n > 0 ? "+" : n < 0 ? "−" : "";
  const abs = Math.abs(n);
  return `${sign}${abs >= 100 ? Math.round(abs) : abs >= 10 ? abs.toFixed(1) : abs.toFixed(2)}%`;
}

function ago(ms) {
  if (!Number.isFinite(ms)) return "";
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
}

function statLabel(key) {
  return ({
    FullDPS: "Full DPS", MainDPS: "Main DPS", TotalEHP: "Total EHP", Life: "Life",
    EnergyShield: "Energy Shield", Armour: "Armour", Evasion: "Evasion",
    FireResist: "Fire Res", ColdResist: "Cold Res", LightningResist: "Lightning Res", ChaosResist: "Chaos Res",
    Speed: "Speed", CritChance: "Crit Chance", Devotion: "Devotion",
  })[key] || key.replace(/([a-z])([A-Z])/g, "$1 $2");
}

const TOOL_META = {
  edit_tree: ["TREE", "ansi5"],
  edit_items: ["ITEMS", "ansi4"],
  edit_skills: ["SKILLS", "ansi3"],
  edit_build: ["BUILD", "ansi6"],
  new_build: ["NEW", "ansi2"],
  import_build: ["IMPORT", "ansi2"],
  optimize: ["OPTIMIZE", "ansi6"],
  scan_build: ["SCAN", "ansi5"],
  rank_candidates: ["RANK", "ansi4"],
  revert_build: ["REVERT", "ansi1"],
  export_build: ["EXPORT", "ansi2"],
  compare_builds: ["COMPARE", "ansi4"],
  price_build: ["PRICE", "ansi3"],
};

function toolMeta(tool, t) {
  const found = TOOL_META[tool];
  if (found) return { label: found[0], color: t[found[1]] ?? t.accent };
  return { label: String(tool || "EDIT").replace(/^edit_/, "").toUpperCase(), color: t.muted };
}

function prettyApplied(value) {
  let text = String(value || "").trim();
  text = text
    .replace(/^equip_text\s+/i, "Equip ")
    .replace(/^equip_unique\s+/i, "Equip unique ")
    .replace(/^allocate\s+/i, "Allocate ")
    .replace(/^deallocate\s+/i, "Deallocate ")
    .replace(/^set_gems\s+(\d+):\s*/i, "Set gems (group $1): ")
    .replace(/^set_gem_level\s+/i, "Set gem level ")
    .replace(/^set_main\s+(\d+):\s*/i, "Set main skill (group $1): ")
    .replace(/^set_config\s+/i, "Set config ")
    .replace(/^unset_config\s+/i, "Unset config ")
    .replace(/^set_level\s+/i, "Set level ")
    .replace(/^add_group\s+/i, "Add skill group ")
    .replace(/^remove_group\s+/i, "Remove skill group ")
    .replace(/^add_gem\s+/i, "Add gem ")
    .replace(/^remove_gem\s+/i, "Remove gem ")
    .replace(/^set_slot\s+/i, "Set slot ")
    .replace(/^set_part\s+/i, "Set part ")
    .replace(/_/g, " ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
}

function deltaPct(baseline, current) {
  if (!Number.isFinite(baseline) || baseline === 0 || !Number.isFinite(current)) return null;
  return ((current - baseline) / Math.abs(baseline)) * 100;
}

function resistsFor(state) {
  const map = state.resists && typeof state.resists === "object" ? state.resists : {};
  const stats = state.stats || {};
  const keys = [["Fire", "FireResist"], ["Cold", "ColdResist"], ["Lightning", "LightningResist"], ["Chaos", "ChaosResist"]];
  const out = [];
  for (const [name, statKey] of keys) {
    const row = map[name];
    const value = row?.resist ?? stats[statKey];
    if (!Number.isFinite(Number(value))) continue;
    out.push({ name, value: Number(value), headroom: row?.headroom, total: row?.total });
  }
  return out;
}

export default class GoPobPanel extends View {
  init(_props, cx) {
    this.state = null;
    this.terminal = null;
    this.key = "";
    this.reading = false;
    this.closed = false;
    if (checking()) return;
    this.poll(cx);
    cx.timer.every(400, cx => {
      if (window()?.visible === false || this.reading || this.closed) return;
      this.poll(cx);
    });
  }

  async close() {
    this.closed = true;
  }

  poll(cx) {
    const terminal = selectedTerminal();
    this.reading = true;
    cx.spawn(async cx => {
      let state = null;
      if (terminal) {
        try {
          const raw = await readTextFile(statePath(terminal));
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object") state = parsed;
          }
        } catch {}
      }
      this.reading = false;
      if (this.closed) return;
      const key = JSON.stringify([terminal, state]);
      if (key === this.key) return;
      this.key = key;
      this.terminal = terminal;
      this.state = state;
      cx.notify();
    });
  }

  header(t, state, mono) {
    const active = Boolean(state.active);
    const tool = state.tool || state.lastTool || "";
    return h_flex().id("gopob-header").h(40).flex_none().px(14).gap(7).items_center().border_b(1).border_color(t.border)
      .child(div().size(7).flex_none().rounded_full().bg(active ? t.working : t.dim).when(active, el => el.loop("opacity", { from: 0.3, to: 1, period: 900 })))
      .child(div().font_semibold().child("GoPoB"))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(active ? t.working : t.dim)
        .child(active ? `${tool || "working"}…` : state.error ? "error" : state.handle ? "session" : "starting…"))
      .when(Boolean(state.handle), el => el.child(div().flex_none().font_family(mono).text_size(10.5).text_color(t.dim)
        .tooltip(`GoPoB handle ${state.handle}`).child(`r${state.revision ?? 0} · ${state.handle}`)));
  }

  statCard(t, mono, label, key, stats, baseline, count) {
    const value = stats[key];
    const base = baseline[key];
    const delta = deltaPct(base, value);
    const hasValue = Number.isFinite(Number(value));
    return v_flex().flex_1().min_w(0).p(9).gap(2).rounded(7).bg(t.raised).border_1().border_color(t.border)
      .child(div().text_size(10.5).text_color(t.dim).truncate().child(label))
      .child(h_flex().items_center().gap(5)
        .child(div().font_family(mono).text_size(15).font_semibold().text_color(hasValue ? t.foreground : t.dim)
          .child(hasValue ? fmtNumber(value) : "—"))
        .when(delta !== null && Math.abs(delta) >= 0.05, el => el.child(div().font_family(mono).text_size(10.5)
          .text_color(delta >= 0 ? t.ansi2 : t.ansi1).child(fmtSigned(delta)))))
      .when(count < 2, el => el.child(div().text_size(10).text_color(t.dim).child(base !== undefined && Number.isFinite(Number(base)) ? `from ${fmtNumber(base)}` : " ")));
  }

  statsSection(t, mono, state) {
    const stats = state.stats || {};
    const baseline = state.baseline || {};
    const cards = [];
    const dpsKey = Number(stats.FullDPS) > 0 ? "FullDPS" : "MainDPS";
    cards.push([dpsKey, dpsKey === "FullDPS" ? "Full DPS" : "Main DPS"]);
    cards.push(["TotalEHP", "Total EHP"]);
    cards.push(["Life", "Life"]);
    const defence = Number(stats.EnergyShield) > 0 ? "EnergyShield"
      : Number(stats.Armour) > 0 ? "Armour" : Number(stats.Evasion) > 0 ? "Evasion" : null;
    if (defence) cards.push([defence, statLabel(defence)]);
    const rows = [];
    for (let i = 0; i < cards.length; i += 2) {
      const pair = cards.slice(i, i + 2);
      rows.push(h_flex().gap(8).items_stretch()
        .children(pair.map(([key, label], j) => this.statCard(t, mono, label, key, stats, baseline, i + j)))
        .when(pair.length === 1, el => el.child(div().flex_1())));
    }
    return v_flex().gap(8).children(rows);
  }

  resistsRow(t, state) {
    const resists = resistsFor(state);
    if (!resists.length) return null;
    return h_flex().gap(8).items_center().flex_wrap()
      .child(div().flex_none().text_size(11).text_color(t.dim).child("Resists"))
      .children(resists.map(r => div().flex_none().px(6).py(2).rounded(5).bg(t.raised).border_1().border_color(t.border)
        .text_size(11).font_family(settings().font_family ?? "monospace")
        .text_color(r.headroom !== undefined && r.headroom < 0 ? t.ansi1 : t.foreground)
        .tooltip(r.headroom !== undefined ? `${r.name} resist ${Math.round(r.value)} · total ${Math.round(r.total ?? r.value)} · headroom ${Math.round(r.headroom)}` : `${r.name} resist`)
        .child(`${r.name[0]} ${Math.round(r.value)}`)));
  }

  eventSummary(event) {
    const deltas = Array.isArray(event.delta) ? event.delta : [];
    const order = ["FullDPS", "MainDPS", "TotalEHP", "Life", "EnergyShield", "Armour", "Evasion"];
    const chosen = [];
    for (const key of order) {
      const row = deltas.find(d => d.stat === key);
      if (row) chosen.push(row);
    }
    for (const row of deltas) if (!chosen.includes(row) && chosen.length < 3) chosen.push(row);
    return chosen.slice(0, 3);
  }

  deltaRow(t, mono, row, dryRun) {
    const before = Number(row.before), after = Number(row.after);
    const change = after - before;
    const good = change >= 0;
    const pct = Number.isFinite(Number(row.pct)) ? fmtSigned(Number(row.pct)) : fmtSigned(deltaPct(before, after));
    const color = dryRun ? t.dim : good ? t.ansi2 : t.ansi1;
    return h_flex().w_full().min_w(0).gap(6).items_center().text_size(10.5)
      .child(div().w(10).flex_none().text_color(color).child(change === 0 ? "•" : good ? "▲" : "▼"))
      .child(div().w(86).flex_none().truncate().text_size(11).text_color(t.muted).tooltip(statLabel(row.stat)).child(statLabel(row.stat)))
      .child(div().flex_1().min_w(0).font_family(mono).text_color(dryRun ? t.dim : t.foreground).child(`${fmtNumber(before)} → ${fmtNumber(after)}`))
      .when(Boolean(pct), el => el.child(div().flex_none().px(4).py(1).rounded(4).bg(color + "1f")
        .font_family(mono).text_size(10).text_color(color).child(pct)));
  }

  changesSection(t, mono, state) {
    const events = Array.isArray(state.events) ? state.events.slice().reverse() : [];
    const header = h_flex().items_center().gap(7)
      .child(div().flex_1().text_size(12).font_medium().text_color(t.muted).child("Recent changes"))
      .when(events.length > 0, el => el.child(div().text_size(10.5).text_color(t.dim).child(String(events.length))));
    if (!events.length) return v_flex().gap(8).child(header)
      .child(div().text_size(11.5).text_color(t.dim).child("No edits recorded yet."));
    const rows = events.slice(0, 14).map(event => {
      const deltas = this.eventSummary(event);
      const totalDeltas = Array.isArray(event.delta) ? event.delta.length : 0;
      const applied = Array.isArray(event.applied) ? event.applied.filter(Boolean) : [];
      const preview = Boolean(event.dryRun);
      const meta = toolMeta(event.tool, t);
      const rev = event.revision !== undefined && event.revision !== null ? `r${event.revision}` : "";
      const metaText = [preview ? "PREVIEW" : null, rev].filter(Boolean).join(" · ");
      const card = v_flex().w_full().min_w(0).gap(5).p(8).rounded(7).bg(t.raised).border_1().border_color(t.border)
        .child(h_flex().items_center().gap(6)
          .child(div().flex_none().px(5).py(1).rounded(4).bg(meta.color + "1f").text_color(preview ? t.dim : meta.color)
            .text_size(9.5).font_medium().child(meta.label))
          .when(Boolean(metaText), el => el.child(div().font_family(mono).text_size(10).text_color(t.dim).child(metaText)))
          .child(div().flex_1())
          .when(event.at, el => el.child(div().flex_none().text_size(10).text_color(t.dim).child(ago(Date.now() - event.at)))));
      if (applied.length) {
        card.children(applied.slice(0, 4).map(item => h_flex().gap(5).items_start()
          .child(div().flex_none().text_size(11).text_color(t.dim).child("•"))
          .child(div().flex_1().min_w(0).text_size(11.5).line_height(1.35).text_color(preview ? t.dim : t.foreground)
            .tooltip(item).child(prettyApplied(item)))));
        if (applied.length > 4) card.child(div().text_size(10).text_color(t.dim).child(`+${applied.length - 4} more actions`));
      } else {
        card.child(div().text_size(11.5).text_color(t.dim).child(event.tool || "edit"));
      }
      if (deltas.length) card.child(v_flex().gap(3).pt(4).border_t(1).border_color(t.border)
        .children(deltas.map(row => this.deltaRow(t, mono, row, preview))));
      if (totalDeltas > deltas.length) card.child(div().text_size(10).text_color(t.dim).child(`+${totalDeltas - deltas.length} more changed stats`));
      if (Array.isArray(event.warningsAdded) && event.warningsAdded.length > 0) card.child(div().text_size(10.5).text_color(t.ansi3)
        .child(`Warnings: ${event.warningsAdded.join(" · ")}`).truncate().tooltip(event.warningsAdded.join("\n")));
      return card;
    });
    return v_flex().gap(8).child(header).children(rows);
  }

  render() {
    const t = theme();
    const mono = settings().font_family ?? "monospace";
    const state = this.state;
    const root = v_flex().id("gopob").size_full().min_h(0).min_w(0).overflow_hidden().rounded(10)
      .bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13);
    if (!state) {
      return root.child(h_flex().h(40).flex_none().px(14).gap(7).items_center().border_b(1).border_color(t.border)
        .child(svg("mods/gopob/gopob.svg").size(14).text_color(t.dim)).child(div().font_semibold().child("GoPoB")))
        .child(v_flex().flex_1().items_center().justify_center().p(20).gap(6)
          .child(div().text_size(12.5).text_color(t.muted).child("No GoPoB session for this agent."))
          .child(div().text_size(11).text_color(t.dim).child("It appears when Claude uses the gopob MCP.")));
    }
    const build = state.build || {};
    const stats = state.stats || {};
    const points = state.points || null;
    const subtitle = [build.game ? String(build.game).toUpperCase() : null, build.class, build.ascendancy, build.level !== undefined ? `Lv ${build.level}` : null]
      .filter(Boolean).join(" · ");
    const warnings = Array.isArray(state.warnings) ? state.warnings.length : 0;
    const body = v_flex().id("gopob-body").flex_1().min_h(0).overflow_y_scrollbar().p(14).gap(12);
    body.child(v_flex().gap(3)
      .child(div().text_size(16).font_semibold().truncate().tooltip(build.name || "GoPoB build").child(build.name || "Untitled build"))
      .when(Boolean(subtitle), el => el.child(div().text_size(11.5).text_color(t.muted).child(subtitle)))
      .when(Boolean(state.error), el => el.child(div().text_size(11).text_color(t.ansi1).child(state.error))));
    if (!state.handle && !Object.keys(stats).length) {
      body.child(div().text_size(11.5).text_color(t.dim).child(state.active ? "Importing build…" : "Waiting for a build handle…"));
    } else {
      body.child(this.statsSection(t, mono, state));
      const resists = this.resistsRow(t, state);
      if (resists) body.child(resists);
      if (points) body.child(div().text_size(11).text_color(t.dim)
        .child(`Points ${points.used ?? "—"} / ${points.max ?? "—"}` +
          (points.ascendancy_used !== undefined ? ` · Ascendancy ${points.ascendancy_used} / ${points.ascendancy_max ?? "—"}` : "")));
      if (warnings > 0) body.child(div().text_size(11).text_color(t.ansi3).child(`${warnings} audit warning${warnings === 1 ? "" : "s"}`));
      body.child(this.changesSection(t, mono, state));
    }
    const footer = h_flex().flex_none().h(28).px(14).items_center().gap(6).border_t(1).border_color(t.border).text_size(10.5).text_color(t.dim)
      .child(div().flex_1().min_w(0).truncate().child(state.active ? `${state.tool || "working"}…` : state.updatedAt ? `last active ${ago(Date.now() - state.updatedAt)}` : "idle"))
      .when(Boolean(state.lastExport?.path), el => el.child(div().flex_none().truncate().tooltip(state.lastExport.path).child("exported")));
    return root.child(this.header(t, state, mono)).child(body).child(footer);
  }
}
