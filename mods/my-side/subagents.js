import { terminals } from "herdr";

export const SUBAGENT_LABEL = "herdr.subagents";

function labelCount(terminal) {
  if (terminal?.state !== "live" || !terminal.status) return 0;
  const value = terminal.labels?.[SUBAGENT_LABEL];
  const count = typeof value === "string" || typeof value === "number" ? Number(value) : 0;
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}

// Active subagents per terminal:
// - `herdr.subagents` label published by omp/Claude bridges for in-process subagents
// - live child terminals (started via `hc run`) that report status "working"
export function activeSubagents(all = terminals()) {
  const byAddress = new Map(all.map((terminal) => [terminal.address, terminal]));
  const children = new Map();
  for (const terminal of all) {
    if (!terminal.parent) continue;
    if (!children.has(terminal.parent)) children.set(terminal.parent, []);
    children.get(terminal.parent).push(terminal);
  }
  const workingCache = new Map();
  const workingDescendants = (address, seen = new Set()) => {
    if (workingCache.has(address)) return workingCache.get(address);
    if (seen.has(address)) return 0;
    seen.add(address);
    let count = 0;
    for (const child of children.get(address) ?? []) {
      if (child.state !== "live") continue;
      if (child.status === "working") count += 1;
      count += workingDescendants(child.address, seen);
    }
    seen.delete(address);
    workingCache.set(address, count);
    return count;
  };
  const counts = new Map();
  for (const terminal of all) {
    const count = labelCount(terminal) + workingDescendants(terminal.address);
    if (count > 0) counts.set(terminal.address, count);
  }
  return { counts, byAddress };
}

export function activeSubagentCount(address, data) {
  return data?.counts?.get(address) ?? 0;
}

// The space a terminal belongs to: its own or an ancestor's herdr.space label,
// else the space of the agent row for it or for its root terminal.
export function terminalSpace(terminal, data, agentsByAddress) {
  if (!terminal) return null;
  const seen = new Set();
  for (let cur = terminal; cur && !seen.has(cur.address); cur = cur.parent ? data.byAddress.get(cur.parent) : null) {
    seen.add(cur.address);
    const space = cur.labels?.["herdr.space"];
    if (space) return space;
    const agentSpace = agentsByAddress.get(cur.address)?.space;
    if (agentSpace) return agentSpace;
  }
  return null;
}
