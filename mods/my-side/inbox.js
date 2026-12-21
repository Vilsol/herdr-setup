import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, run, terminals, window } from "herdr";
import { age, appIcon, labelsFor, topicOf } from "./agents.js";
import { cacheExpiries, formatCacheTtl, isClaudeAgent, isExpiring } from "./cache.js";

const ROW = 40;
const VISIBLE_ROWS = 4;
// Stelles dashboards report "blocked" for good; its session watchers carry a session id instead.
const DASHBOARDS = new Set(["board", "prs"]);
const order = { blocked: 0, done: 1, expiring: 2 };

// Agents in every space that wait for the person: most urgent first, then longest waiting.
export function waiting(now = Date.now()) {
  const all = terminals();
  const expiries = cacheExpiries(all);
  const dashboards = new Set(all.filter(x => DASHBOARDS.has(x.labels?.["stelles.watch"])).map(x => x.address));
  return agents().flatMap(agent => {
    if (dashboards.has(agent.address)) return [];
    const expires = isClaudeAgent(agent) ? expiries.get(agent.address) : null;
    const state = agent.status === "blocked" || agent.status === "done" ? agent.status
      : isExpiring(agent, expires, now) ? "expiring" : null;
    return state ? [{ agent, state, expires, at: state === "expiring" ? expires * 1000 : agent.since ?? now }] : [];
  }).sort((a, b) => order[a.state] - order[b.state] || a.at - b.at);
}

// The one after the focused agent, so repeating the command walks the list.
export function focusNextWaiting() {
  const items = waiting();
  if (!items.length) return;
  const at = items.findIndex(item => item.agent.focused);
  run("pane.focus", { pane: items[(at + 1) % items.length].agent.pane });
}

function describe({ agent, state, expires }, now, t) {
  if (state === "expiring") return [`cache expires in ${formatCacheTtl(expires, now)}`, t.working];
  const time = agent.since ? ` ${age(now - agent.since)}` : "";
  return state === "blocked" ? [`needs you${time}`, t.blocked] : [`done${time && `${time} ago`}`, t.done];
}

export function inbox(t, narrow, heading) {
  const now = Date.now();
  // The agent in front of the person needs no reminder.
  const items = waiting(now).filter(({ agent }) => !(agent.focused && window()?.active));
  if (!items.length) return null;
  const color = describe(items[0], now, t)[1];

  if (narrow) return h_flex().flex_none().h(30).justify_center().items_center()
    .child(h_flex().id("inbox-count").h(20).min_w(20).px(5).justify_center().items_center().rounded(10).cursor_pointer()
      .bg(color + "26").text_color(color).text_size(11).font_semibold()
      .tooltip(`${items.length} waiting for you. Click for the next one.`)
      .on_click(focusNextWaiting).child(String(items.length)));

  const labels = labelsFor(agents());
  return v_flex().flex_none()
    .child(heading("Waiting for you").mx(8).mt(1).child(div().text_color(color).child(String(items.length))))
    .child(v_flex().id("inbox-rows").px(8).max_h(ROW * VISIBLE_ROWS).overflow_y_scrollbar().mode("hover")
      .children(items.map(item => {
        const { agent } = item;
        const [text, tone] = describe(item, now, t);
        const topic = topicOf(agent, labels.get(agent.address));
        const icon = appIcon(agent.program, 15, t);
        return h_flex().id(`inbox-${agent.address}`).h(ROW).px(8).gap(7).flex_none().items_center().rounded(7)
          .cursor_pointer().hover(s => s.bg(t.hover))
          .tooltip([topic, agent.space_name, text].filter(Boolean).join(" · "))
          .on_click(() => run("pane.focus", { pane: agent.pane }))
          .when(Boolean(icon), el => el.child(icon))
          .child(v_flex().flex_1().min_w(0).gap(1)
            .child(div().truncate().text_color(t.foreground).child(topic))
            .child(h_flex().min_w(0).gap(4).items_center().text_size(11.5)
              .child(div().flex_none().text_color(tone).child(text))
              .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`· ${agent.space_name ?? ""}`))));
      })));
}
