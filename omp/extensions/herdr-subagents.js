// Publish the number of running omp subagents and current context usage to Herdr
// as terminal labels (`herdr.subagents`, `herdr.context_pct`), so Herdr's
// spaces/agents lists can show and aggregate them.
// Live task subagents appear in ctx.getAsyncJobSnapshot().running as type "task".

import { spawnSync } from "node:child_process";

const LABEL = "herdr.subagents";
const CONTEXT_LABEL = "herdr.context_pct";
const POLL_MS = 200;
const HC_BINS = [...new Set([process.env.HC_BIN, "hc", "/etc/profiles/per-user/vilsol/bin/hc", "/run/current-system/sw/bin/hc"].filter(Boolean))];

function setLabels(terminal, subagents, context) {
  const assignments = [
    `${LABEL}=${subagents > 0 ? subagents : ""}`,
    `${CONTEXT_LABEL}=${context === null ? "" : context}`,
  ];
  for (const bin of HC_BINS) {
    const result = spawnSync(bin, ["label", terminal, ...assignments], { stdio: "ignore", timeout: 2500 });
    if (!result.error) return result.status === 0;
  }
  return false;
}

function contextPercent(ctx) {
  try {
    const usage = ctx.getContextUsage?.();
    if (!usage) return null;
    let pct = null;
    if (Number.isFinite(usage.percent)) pct = usage.percent;
    else if (Number.isFinite(usage.tokens) && Number.isFinite(usage.contextWindow) && usage.contextWindow > 0)
      pct = (usage.tokens / usage.contextWindow) * 100;
    if (!Number.isFinite(pct)) return null;
    return Math.max(0, Math.min(100, Math.round(pct)));
  } catch {
    return null;
  }
}

export default function herdrSubagents(pi) {
  let timer;
  let terminal;
  let lastSubagents;
  let lastContext;

  pi.on("session_start", (_event, ctx) => {
    if (ctx.agent?.kind !== "main") return;
    terminal = process.env.HC_TERMINAL_ID;
    if (!terminal) return;
    lastSubagents = undefined;
    lastContext = undefined;
    const update = () => {
      let count = 0;
      try {
        const snap = ctx.getAsyncJobSnapshot?.();
        count = (snap?.running ?? []).filter((job) => job.type === "task" && job.status === "running").length;
      } catch {}
      const context = contextPercent(ctx);
      if (count === lastSubagents && context === lastContext) return;
      lastSubagents = count;
      lastContext = context;
      setLabels(terminal, count, context);
    };
    update();
    timer = ctx.setInterval(update, POLL_MS);
  });

  pi.on("session_shutdown", (_event, ctx) => {
    if (timer) {
      try { ctx.clearTimer(timer); } catch {}
      timer = undefined;
    }
    if (terminal) {
      setLabels(terminal, 0, null);
      terminal = undefined;
    }
  });
}
