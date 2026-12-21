import { div } from "gpui-kit";
import { terminals } from "herdr";

export const CACHE_LABEL = "herdr.cache_expires";
export const CONTEXT_LABEL = "herdr.context_pct";
const CACHE_TTL_MS = 60 * 60 * 1000;
const GONE_MS = 24 * 60 * 60 * 1000;
const EXPIRING_MS = 5 * 60 * 1000;

// No assistant message for a day: the expiry is the last message plus the TTL.
const isGone = (expiresAt, now) => now - (expiresAt * 1000 - CACHE_TTL_MS) > GONE_MS;

export function isClaudeAgent(agent) {
  if (!agent) return false;
  const app = String(agent.app ?? "").toLowerCase();
  const key = String(agent.program?.key ?? "").toLowerCase();
  return app === "claude-code" || key === "claude-code" || key === "claude";
}

export function cacheExpiries(all = terminals()) {
  const map = new Map();
  for (const terminal of all) {
    if (!terminal || terminal.state !== "live" || !terminal.status) continue;
    const raw = terminal.labels?.[CACHE_LABEL];
    const value = typeof raw === "string" || typeof raw === "number" ? Number(raw) : NaN;
    if (Number.isFinite(value) && value > 0) map.set(terminal.address, value);
  }
  return map;
}

export function contextPercents(all = terminals()) {
  const map = new Map();
  for (const terminal of all) {
    if (!terminal || terminal.state !== "live" || !terminal.status) continue;
    const raw = terminal.labels?.[CONTEXT_LABEL];
    const value = typeof raw === "string" || typeof raw === "number" ? Number(raw) : NaN;
    if (Number.isFinite(value) && value >= 0) map.set(terminal.address, Math.max(0, Math.min(100, value)));
  }
  return map;
}

export function contextSignature(all = terminals()) {
  let signature = "";
  for (const terminal of all) signature += `${terminal?.address ?? ""}=${terminal?.labels?.[CONTEXT_LABEL] ?? ""};`;
  return signature;
}

export function contextTone(pct, t) {
  if (pct >= 85) return t.blocked;
  if (pct >= 70) return t.working;
  return t.dim;
}

export function formatCacheTtl(expiresAt, now = Date.now()) {
  const remaining = expiresAt * 1000 - now;
  if (remaining <= 0) return isGone(expiresAt, now) ? "gone" : "expired";
  const minutes = Math.floor(remaining / 60000);
  if (minutes < 1) return "<1m";
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `${hours}h ${rest}m` : `${hours}h`;
  }
  return `${minutes}m`;
}

// A working agent refreshes its own cache; the others wait for a reply.
export function isExpiring(agent, expiresAt, now = Date.now()) {
  const remaining = (expiresAt ?? 0) * 1000 - now;
  return agent.status !== "working" && remaining > 0 && remaining <= EXPIRING_MS;
}

export const expiringRing = (t, radius) => div().absolute().inset(0).rounded(radius).border(1).border_color(t.working)
  .loop("opacity", { from: 0.15, to: 0.8, period: 1200 });

export function cacheTone(expiresAt, t, now = Date.now()) {
  const remaining = expiresAt * 1000 - now;
  if (remaining <= 0) return isGone(expiresAt, now) ? `${t.blocked}66` : t.blocked;
  if (remaining < 10 * 60000) return t.working;
  if (remaining < 20 * 60000) return t.ansi11;
  return t.dim;
}
