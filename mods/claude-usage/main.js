import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, exec, home, layout, readTextFile, settings, theme, window } from "herdr";

const CACHE_PATH = () => `${home()}/.claude/usage-cache.json`;
const FIVE_HOUR_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAY_MS = 7 * 24 * 60 * 60 * 1000;
const STALE_MS = 5 * 60 * 1000;

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function sidebarWidth() {
  const node = findNode(layout(), "sidebar");
  return node?.size?.px ?? 268;
}

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function countdown(ms) {
  if (!(ms > 0)) return "now";
  const totalMinutes = Math.floor(ms / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  return `${Math.max(1, minutes)}m`;
}

function fullCountdown(ms) {
  if (!(ms > 0)) return "now";
  const totalMinutes = Math.floor(ms / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${Math.max(1, minutes)}m`;
}

function ago(ms) {
  if (ms < 60000) return "just now";
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function paceInfo(pct, reset, windowMs, now) {
  if (!reset) return { remaining: null, progress: 0, delta: 0, status: "unknown" };
  const resetMs = Date.parse(reset);
  if (!Number.isFinite(resetMs)) return { remaining: null, progress: 0, delta: 0, status: "unknown" };
  const remaining = Math.max(0, resetMs - now);
  const progress = clamp((windowMs - remaining) / windowMs, 0, 1);
  const delta = pct - progress * 100;
  const status = remaining <= 0 ? "awaiting"
    : pct >= 100 ? "over_quota"
    : delta >= 5 ? "over"
    : delta <= -5 ? "under" : "on";
  return { remaining, progress, delta, status };
}

function paceText(x) {
  if (x.status === "over_quota") return "over quota";
  if (x.status === "over") return `${Math.round(x.delta)}% over pace`;
  if (x.status === "under") return `${Math.round(-x.delta)}% under pace`;
  if (x.status === "on") return "on pace";
  return "";
}

function paceColor(t, x) {
  if (x.status === "over_quota") return t.ansi1;
  if (x.status === "over") return t.ansi3;
  return t.dim;
}

function levelColor(t, pct) {
  if (pct >= 80) return t.ansi1;
  if (pct > 50) return t.ansi3;
  return t.accent;
}

function authNotice(state) {
  switch (state) {
    case "missing": return "No Claude Code CLI login found. Run `claude /login`.";
    case "expired": return "Claude Code login expired. Run `claude` to refresh it.";
    case "rate_limited": return "Claude usage API is rate limiting; showing last known values.";
    case "stale": return "Could not reach Claude usage API; showing last known values.";
    default: return "";
  }
}

function authShort(state) {
  switch (state) {
    case "missing": return "No login";
    case "expired": return "Login expired";
    case "rate_limited": return "Rate limited";
    case "stale": return "Last known";
    default: return "";
  }
}

function entryFromCache(name, label, value, windowMs) {
  if (!value) return null;
  const utilization = value.utilization ?? value.utilization_precise;
  if (utilization === undefined || utilization === null || utilization === "") return null;
  return { key: name, label, pct: Number(utilization) || 0, reset: value.resets_at || "", windowMs };
}

export default class ClaudeUsage extends View {
  init(_props, cx) {
    this.entries = [];
    this.auth = "";
    this.readAt = 0;
    this.cachedAt = 0;
    this.lastCollectAt = 0;
    this.loaded = false;
    this.error = null;
    this.busy = false;
    this.refreshing = false;
    this.closed = false;
    if (checking()) return;
    this.poll(cx, false);
    cx.timer.every(30000, cx => {
      if (window()?.visible === false || this.busy) return;
      this.poll(cx, false);
    });
  }

  async close() {
    this.closed = true;
  }

  applyCache(raw) {
    const data = raw?.data || {};
    const cachedAt = Number(raw?.cached_at) || 0;
    if ((Number(raw?.retry_at) || 0) * 1000 > Date.now()) this.auth = "rate_limited";
    else if (cachedAt > this.cachedAt) this.auth = "ok";
    // The file can lag behind a refresh when the backend couldn't update it.
    if (cachedAt < this.cachedAt) return;
    this.entries = [
      entryFromCache("5h", "Claude 5h", data.five_hour, FIVE_HOUR_MS),
      entryFromCache("week", "Claude weekly", data.seven_day, SEVEN_DAY_MS),
    ].filter(Boolean);
    this.cachedAt = cachedAt;
    this.readAt = this.cachedAt ? this.cachedAt * 1000 : Date.now();
    this.error = null;
  }

  async loadCache() {
    try {
      const text = await readTextFile(CACHE_PATH());
      if (!text) return false;
      this.applyCache(JSON.parse(text));
      return true;
    } catch {
      return false;
    }
  }

  applyOutput(stdout) {
    const kv = {};
    for (const line of String(stdout || "").split(/\r?\n/)) {
      const index = line.indexOf("=");
      if (index > 0) kv[line.slice(0, index)] = line.slice(index + 1);
    }
    this.auth = kv.AUTH_STATE || "";
    this.error = null;
    const fresh = !this.auth || this.auth === "ok";
    // Any other state repeats the last known values, which the cache file already gave us.
    if (!fresh && this.entries.length) return;
    const entries = [];
    if (kv.FIVE_HOUR_UTIL !== undefined && kv.FIVE_HOUR_UTIL !== "")
      entries.push({ key: "5h", label: "Claude 5h", pct: Number(kv.FIVE_HOUR_UTIL) || 0,
        reset: kv.FIVE_HOUR_RESET || "", windowMs: FIVE_HOUR_MS });
    if (kv.SEVEN_DAY_UTIL !== undefined && kv.SEVEN_DAY_UTIL !== "")
      entries.push({ key: "week", label: "Claude weekly", pct: Number(kv.SEVEN_DAY_UTIL) || 0,
        reset: kv.SEVEN_DAY_RESET || "", windowMs: SEVEN_DAY_MS });
    this.entries = entries;
    if (!fresh) return;
    this.readAt = Date.now();
    this.cachedAt = Math.floor(this.readAt / 1000);
  }

  poll(cx, manual = false) {
    if (this.busy || this.closed) return;
    this.busy = true;
    this.refreshing = manual;
    cx.spawn(async cx => {
      try {
        await this.loadCache();
        const now = Date.now();
        const age = this.cachedAt ? now - this.cachedAt * 1000 : Infinity;
        const empty = this.entries.length === 0;
        if ((manual || empty || age > STALE_MS) && (manual || now - this.lastCollectAt > STALE_MS)) {
          this.lastCollectAt = now;
          try {
            const result = await exec("get-claude-usage", [], { timeout: 120000 });
            if (result.code !== 0) throw new Error(result.stderr || result.stdout || `get-claude-usage exited ${result.code}`);
            this.applyOutput(result.stdout);
          } catch (error) {
            if (!this.entries.length) this.error = String(error.message || error);
          }
        }
      } finally {
        this.loaded = true;
        this.busy = false;
        this.refreshing = false;
        if (!this.closed) cx.notify();
      }
    });
  }

  tooltip(entries, now) {
    const lines = entries.map(x => {
      const reset = x.remaining > 0 ? `resets in ${fullCountdown(x.remaining)}` : x.status === "awaiting" ? "awaiting next reading" : "no reset time";
      const pace = paceText(x);
      return `${x.label}: ${Math.round(x.pct)}% used · ${reset}${pace ? ` · ${pace}` : ""}`;
    });
    if (!lines.length) lines.push(this.auth === "missing" ? authNotice("missing") : this.error || "No Claude reading yet.");
    if (this.auth && this.auth !== "ok") lines.push(authNotice(this.auth));
    if (this.error && lines.length && !lines.includes(this.error)) lines.push(this.error);
    if (this.readAt) lines.push(`Reading cached ${ago(Math.max(0, now - this.readAt))}`);
    lines.push("Click to refresh");
    return lines.filter(Boolean).join("\n");
  }

  refreshButton(t) {
    const button = div().id("claude-usage-refresh").size(18).flex_none().flex().items_center().justify_center().rounded(4)
      .cursor_pointer().text_color(t.muted)
      .on_click((_event, cx) => { cx.stop_propagation(); this.poll(cx, true); })
      .tooltip("Refresh Claude usage");
    if (this.refreshing) return button.child(svg("mods/claude-usage/refresh.svg").size(12).spin(900));
    return button.hover(s => s.bg(t.hover).text_color(t.foreground))
      .child(svg("mods/claude-usage/refresh.svg").size(12));
  }

  track(t, x, color, height, tickHeight) {
    return div().relative().w_full().h(height).flex_none().rounded(height / 2).bg(t.hover)
      .child(div().absolute().left(0).top(0).h_full().w(`${clamp(x.pct, 0, 100)}%`).rounded(height / 2).bg(color))
      .when(tickHeight > 0 && x.remaining !== null, el => el.child(div().absolute().left(`${clamp(x.progress * 100, 0, 100)}%`)
        .top((height - tickHeight) / 2).w(2).h(tickHeight).ml(-1).bg(t.foreground)));
  }

  emptyText() {
    if (!this.loaded) return "Loading…";
    if (this.auth === "missing") return "No Claude login";
    if (this.auth === "expired") return "Claude login expired";
    if (this.error) return "Claude usage unavailable";
    return "No reading yet";
  }

  renderRail(t, mono, entries, now) {
    const tip = this.tooltip(entries, now);
    const el = v_flex().id("claude-usage-side").size_full().items_center().justify_center().gap(3)
      .cursor_pointer().hover(s => s.bg(t.hover)).on_click((_event, cx) => this.poll(cx, true)).tooltip(tip);
    if (!entries.length) return el.child(div().text_size(11.5).text_color(t.dim).child("—"));
    for (const x of entries.slice(0, 2)) {
      const stale = this.auth && this.auth !== "ok";
      const color = stale ? t.dim : levelColor(t, x.pct);
      const arrow = x.status === "over" || x.status === "over_quota" ? "↑" : x.status === "under" ? "↓" : "";
      el.child(v_flex().items_center().gap(1)
        .child(h_flex().h(14).gap(2).items_center()
          .child(svg("mods/claude-usage/claude.svg").size(10).flex_none().text_color(color))
          .child(div().font_family(mono).text_size(10.5).font_semibold().text_color(stale ? t.dim : t.foreground).child(`${Math.round(x.pct)}%${arrow}`)))
        .child(div().w(28).child(this.track(t, x, color, 2, 0))));
    }
    return el;
  }

  render() {
    const t = theme();
    const mono = settings().font_family || "monospace";
    const width = sidebarWidth();
    const narrow = width < 160;
    const now = Date.now();
    const entries = (this.entries || []).map(x => ({ ...x, ...paceInfo(x.pct, x.reset, x.windowMs, now) }));
    if (narrow) return this.renderRail(t, mono, entries, now);

    const tip = this.tooltip(entries, now);
    const stale = Boolean(this.auth && this.auth !== "ok");
    const root = v_flex().id("claude-usage-side").size_full().px(16).justify_center().gap(3)
      .cursor_pointer().hover(s => s.bg(t.hover)).tooltip(tip);

    if (!entries.length) {
      return root.on_click((_event, cx) => this.poll(cx, true)).child(h_flex().items_center().gap(4)
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(this.emptyText()))
        .child(this.refreshButton(t)));
    }

    if (entries.length === 1) {
      const x = entries[0];
      const color = stale ? t.dim : levelColor(t, x.pct);
      const pace = paceText(x);
      const footer = stale ? authShort(this.auth) : x.remaining > 0 ? `resets in ${countdown(x.remaining)}`
        : x.status === "awaiting" ? "Awaiting reading" : "No reset time";
      return root.on_click((_event, cx) => this.poll(cx, true))
        .child(h_flex().gap(5).items_center()
          .child(svg("mods/claude-usage/claude.svg").size(12).flex_none().text_color(color))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(x.label))
          .when(x.status === "over" || x.status === "over_quota", el => el.child(div().text_size(11).text_color(t.ansi3).child("↑")))
          .child(div().font_family(mono).text_size(13).font_semibold().text_color(stale ? t.dim : t.foreground).child(`${Math.round(x.pct)}%`)))
        .child(this.track(t, x, color, 4, 8))
        .child(h_flex().h(14).items_center().gap(4).text_size(11.5)
          .child(div().flex_1().min_w(0).truncate().text_color(x.status === "over" || x.status === "over_quota" ? t.ansi3 : t.dim).child(footer))
          .when(Boolean(pace), el => el.child(div().flex_none().text_color(stale ? t.dim : paceColor(t, x)).child(pace)))
          .child(this.refreshButton(t)));
    }

    const longest = Math.max(...entries.map(x => x.label.length));
    const nameW = Math.min(Math.round((width - 32) * 0.45), Math.max(64, 17 + Math.ceil(longest * 11.5 * 0.56)));
    const rows = v_flex().gap(5);
    for (const x of entries.slice(0, 2)) {
      const color = stale ? t.dim : levelColor(t, x.pct);
      rows.child(h_flex().h(13).flex_none().gap(10).items_center()
        .child(h_flex().w(nameW).flex_none().gap(5).items_center()
          .child(svg("mods/claude-usage/claude.svg").size(11).flex_none().text_color(color))
          .child(div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(x.label)))
        .child(div().flex_1().min_w(0).child(this.track(t, x, color, 4, 8)))
        .child(div().w(32).flex_none().text_right().font_family(mono).text_size(12).font_semibold().text_color(stale ? t.dim : t.foreground).child(`${Math.round(x.pct)}%`)));
    }
    const soonest = entries.filter(x => x.remaining > 0).sort((a, b) => a.remaining - b.remaining)[0];
    const focus = entries.reduce((best, x) => x.pct > best.pct ? x : best, entries[0]);
    const pace = paceText(focus);
    const paceLabel = pace ? `${focus.key === "5h" ? "5h" : "weekly"} ${pace}` : "";
    const footer = stale ? authShort(this.auth) : soonest ? `resets in ${countdown(soonest.remaining)}`
      : entries.some(x => x.status === "awaiting") ? "Awaiting reading" : "No reset time";
    return root.on_click((_event, cx) => this.poll(cx, true))
      .child(rows)
      .child(h_flex().h(14).items_center().gap(4).text_size(11.5)
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(footer))
        .when(Boolean(paceLabel), el => el.child(div().flex_none().text_color(stale ? t.dim : paceColor(t, focus)).child(paceLabel)))
        .child(this.refreshButton(t)));
  }
}
