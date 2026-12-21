import { div, uniform_list } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { settings } from "herdr";

// Prototype fast Markdown preview: plain GPUI text blocks in a virtualized
// list, instead of native TextView.markdown rich-text painting.

const titleText = value => value.replace(/!?(\[([^\]]*)\])\([^)]*\)/g, "$2")
  .replace(/<[^>]*>/g, "").replace(/(^|\s)__?([^_]+)__?(?=\s|$)/g, "$1$2")
  .replace(/[`*~]/g, "").replace(/\\([\p{P}\p{S}])/gu, "$1")
  .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').trim();

function cleanInline(value) {
  let text = value;
  if (text.includes("[")) {
    text = text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
    if (text.includes("[")) text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1");
  }
  if (text.includes("`")) text = text.replace(/`+([^`]*)`+/g, "$1");
  if (text.includes("**") || text.includes("__")) text = text.replace(/(\*\*|__)(.+?)\1/g, "$2");
  if (text.includes("*")) text = text.replace(/\*([^*]+)\*/g, "$1");
  if (text.includes("<")) text = text.replace(/<[^>]+>/g, "");
  if (text.includes("\t") || text.includes("  ")) text = text.replace(/[ \t]+/g, " ");
  return text.trim();
}

function splitCells(line) {
  let value = line.trim();
  if (value.startsWith("|")) value = value.slice(1);
  if (value.endsWith("|")) value = value.slice(0, -1);
  const cells = [];
  let cell = "", escaped = false;
  for (const ch of value) {
    if (escaped) { cell += ch; escaped = false; }
    else if (ch === "\\") escaped = true;
    else if (ch === "|") { cells.push(cell.trim()); cell = ""; }
    else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?)|[ \t]*)$/;
const HR = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const LIST_ITEM = /^( *)([-+*]|\d+[.)])[ \t]+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;

function isBlockStart(lines, index) {
  const line = lines[index];
  if (FENCE.test(line) || ATX.test(line) || HR.test(line) || /^ {0,3}>/.test(line) || LIST_ITEM.test(line)) return true;
  if (line.includes("|") && index + 1 < lines.length && TABLE_SEP.test(lines[index + 1])) return true;
  return false;
}

function* fastMarkdownSteps(text) {
  const lines = String(text || "").split(/\r?\n/), blocks = [];
  const counts = new Map(), used = new Set();
  const heading = (raw, level) => {
    const title = titleText(raw), base = title.toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "").replace(/\s/g, "-") || "section";
    let suffix = counts.get(base) || 0, slug = suffix ? `${base}-${suffix}` : base;
    while (used.has(slug)) slug = `${base}-${++suffix}`;
    counts.set(base, suffix + 1); used.add(slug);
    blocks.push({ type: "heading", level, slug, text: cleanInline(raw) || "Untitled" });
  };
  let i = 0, sinceYield = 0;
  while (i < lines.length) {
    if (++sinceYield > 64) { sinceYield = 0; yield i; }
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    let match;
    if ((match = FENCE.exec(line)) && !(match[1][0] === "`" && match[2].includes("`"))) {
      const marker = match[1];
      i++;
      const code = [];
      while (i < lines.length) {
        const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[i]);
        if (close && close[1][0] === marker[0] && close[1].length >= marker.length) { i++; break; }
        code.push(lines[i]); i++;
      }
      blocks.push({ type: "code", lines: code.length ? code : [""] });
      continue;
    }
    if ((match = ATX.exec(line))) {
      heading((match[2] || "").replace(/[ \t]+#+[ \t]*$/, ""), match[1].length);
      i++; continue;
    }
    if (HR.test(line)) { blocks.push({ type: "hr" }); i++; continue; }
    if (/^ {0,3}>/.test(line)) {
      const parts = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
        parts.push(lines[i].replace(/^ {0,3}>[ \t]?/, ""));
        i++;
      }
      const quote = cleanInline(parts.join(" "));
      if (quote) blocks.push({ type: "quote", text: quote });
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const header = splitCells(line).map(cleanInline);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitCells(lines[i]).map(cleanInline));
        i++;
      }
      blocks.push({ type: "table", header, rows });
      continue;
    }
    if ((match = LIST_ITEM.exec(line))) {
      const indent = match[1].replace(/\t/g, "    ").length, marker = match[2];
      let content = match[3];
      i++;
      while (i < lines.length && lines[i].trim() && /^(?: {2,}|\t)/.test(lines[i])
        && !LIST_ITEM.test(lines[i]) && !FENCE.test(lines[i]) && !ATX.test(lines[i])) {
        content += " " + lines[i].trim(); i++;
      }
      blocks.push({ type: "list", depth: Math.floor(indent / 2), marker: /\d/.test(marker) ? marker.replace(/\)$/, ".") : "•", text: cleanInline(content) });
      continue;
    }
    if (/^ {0,3}\[[^\]]+\]:/.test(line)) { i++; continue; }
    if (/^(?: {4}|\t)/.test(line)) {
      const code = [];
      while (i < lines.length && (lines[i].trim() === "" || /^(?: {4}|\t)/.test(lines[i]))) {
        code.push(lines[i].replace(/^(?: {4}|\t)/, ""));
        i++;
      }
      blocks.push({ type: "code", lines: code });
      continue;
    }
    const paragraph = [line.trim()];
    i++;
    if (i < lines.length && /^ {0,3}(?:=+|-+)[ \t]*$/.test(lines[i])) {
      heading(paragraph[0], lines[i].trim()[0] === "=" ? 1 : 2);
      i++; continue;
    }
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) {
      paragraph.push(lines[i].trim());
      i++;
    }
    const value = cleanInline(paragraph.join(" "));
    if (value) blocks.push({ type: "paragraph", text: value });
  }
  return blocks;
}

export function parseFastMarkdown(text) {
  const steps = fastMarkdownSteps(text);
  let step;
  do { step = steps.next(); } while (!step.done);
  return step.value;
}

export async function parseFastMarkdownAsync(text, cx) {
  const steps = fastMarkdownSteps(text);
  let step;
  while (!(step = steps.next()).done) await new Promise(resolve => cx.timer.after(0, () => resolve()));
  return step.value;
}

function blockElement(block, colors, mono) {
  switch (block.type) {
    case "heading": {
      const size = block.level === 1 ? 20 : block.level === 2 ? 17 : block.level === 3 ? 15 : 13.5;
      return div().text_size(size).font_semibold().line_height(1.25).child(block.text);
    }
    case "list":
      return h_flex().gap(6).items_start().pl(Math.min(block.depth, 6) * 14)
        .child(div().w(block.marker === "•" ? 12 : 26).flex_none().text_size(13).text_color(colors.muted).child(block.marker))
        .child(div().flex_1().min_w(0).text_size(13).line_height(1.45).child(block.text));
    case "quote":
      return div().border_l_2().border_color(colors.accent).pl(10).py(2).text_size(13).line_height(1.45)
        .text_color(colors.muted).child(block.text);
    case "code":
      return v_flex().w_full().min_w(0).bg(colors.raised).border_1().border_color(colors.border).rounded(6).p(10).gap(1)
        .font_family(mono).text_size(12).line_height(1.35)
        .children(block.lines.map(line => div().w_full().min_w(0).child(line || " ")));
    case "table": {
      const columnCount = Math.max(block.header.length, ...block.rows.map(row => row.length));
      const row = (cells, header) => h_flex().w_full().border_b(0.5).border_color(colors.border)
        .when(header, el => el.bg(colors.raised).font_semibold())
        .children(Array.from({ length: columnCount }, (_, column) =>
          div().flex_1().min_w(0).px(6).py(4).text_size(12).line_height(1.35).child(cells[column] ?? "")));
      return v_flex().w_full().min_w(0).border_1().border_color(colors.border).rounded(6).overflow_hidden()
        .child(row(block.header, true)).children(block.rows.map(cells => row(cells, false)));
    }
    case "hr":
      return div().h(1).w_full().bg(colors.border);
    default:
      return div().text_size(13).line_height(1.45).child(block.text || "");
  }
}

function blockGap(block, next) {
  return block.type === "list" && next?.type === "list" ? 2 : 10;
}

function estimatedHeight(block, width, first, next) {
  const space = blockGap(block, next) + (first ? 16 : 0), available = Math.max(80, width - 32);
  const lineCount = (text, textWidth, charWidth) => Math.max(1, Math.ceil((text ? text.length : 1) / Math.max(1, Math.floor(textWidth / charWidth))));
  switch (block.type) {
    case "heading": {
      const size = block.level === 1 ? 20 : block.level === 2 ? 17 : block.level === 3 ? 15 : 13.5;
      return Math.ceil(lineCount(block.text, available, size * 0.46) * size * 1.3 + space + 4);
    }
    case "list": {
      const markerWidth = block.marker === "•" ? 12 : 26;
      const textWidth = Math.max(60, available - Math.min(block.depth, 6) * 14 - markerWidth - 6);
      return Math.ceil(lineCount(block.text, textWidth, 6.2) * 13 * 1.45 + space + 4);
    }
    case "quote":
      return Math.ceil(lineCount(block.text, Math.max(60, available - 12), 6.2) * 13 * 1.45 + space + 8);
    case "code": {
      const chars = Math.max(1, Math.floor(Math.max(60, available - 22) / 6.2));
      let lines = 0;
      for (const line of block.lines) lines += Math.max(1, Math.ceil((line || " ").length / chars));
      return Math.ceil(lines * 12 * 1.35 + Math.max(0, block.lines.length - 1) + 22 + space + 4);
    }
    case "table": {
      const columns = Math.max(1, block.header.length, ...block.rows.map(row => row.length));
      const chars = Math.max(1, Math.floor((Math.max(30, (available - 2) / columns - 12)) / 6.2));
      const rowHeight = cells => Math.ceil(Math.max(1, ...cells.map(cell => Math.max(1, Math.ceil((cell || "").length / chars)))) * 12 * 1.35) + 10;
      let height = rowHeight(block.header) + 2;
      for (const row of block.rows) height += rowHeight(row) + 0.5;
      return Math.ceil(height + space + 4);
    }
    case "hr":
      return space + 5;
    default:
      return Math.ceil(lineCount(block.text, available, 6.2) * 13 * 1.45 + space + 4);
  }
}

export function fastMarkdownView(panel, colors) {
  const blocks = panel.fastBlocks || [], headings = panel.headings || [];
  const start = Math.max(0, panel.anchor ? blocks.findIndex(block => block.slug === panel.anchor) : 0);
  const body = v_flex().id("preview-markdown").flex_1().min_h(0).min_w(0);
  if (panel.contents && headings.length) {
    const id = "preview-contents-list";
    body.child(div().relative().h(Math.min(180, headings.length * 28)).flex_none().border_b(0.5).border_color(colors.border)
      .child(uniform_list(id, headings.length, i => headings[i].slug, range => headings.slice(range.start, range.end).map(h =>
        div().h(28).pl(16 + (h.level - 1) * 12).pr(12).flex().items_center().text_size(12).truncate()
          .when(h.slug === panel.anchor, el => el.bg(colors.selected)).child(h.title)))
        .size_full().on_item_click((slug, cx) => panel.follow("#" + encodeURIComponent(slug), cx)))
      .child(Scrollbar.vertical(id).absolute().right(0).top(0).bottom(0)));
  }
  if (panel.anchor) body.child(div().id("preview-whole-document").h(28).px(16).flex_none().flex().items_center().text_size(12)
    .border_b(0.5).border_color(colors.border).text_color(colors.muted).cursor_default().role("button").accessibility_label("Show whole document")
    .hover(s => s.bg(colors.hover).text_color(colors.foreground))
    .on_click((_event, cx) => { cx.stop_propagation(); panel.follow("#", cx); }).child("↑ Whole document"));
  const visible = blocks.slice(start);
  if (!visible.length) return body.child(div().p(16).text_size(12).text_color(colors.muted).child("Empty document."));
  const slug = value => String(value || "top").replace(/[^a-zA-Z0-9]+/g, "-");
  const id = `preview-fast-${slug(panel.selected.file)}-${slug(panel.anchor)}`;
  const mono = settings().font_family || "monospace";
  const heights = visible.map((block, index) => estimatedHeight(block, panel.viewport.width, index === 0, visible[index + 1]));
  return body.child(v_flex().id(`${id}-area`).relative().flex_1().min_h(0).min_w(0)
    .on_size_change((size, cx) => panel.measure(size, cx))
    .child(v_virtual_list(id, visible.length, heights, index => String(start + index),
      range => {
        try {
          return visible.slice(range.start, range.end).map((block, offset) => {
            const index = range.start + offset;
            return v_flex().w_full().min_w(0).px(16).pb(blockGap(block, visible[index + 1]))
              .when(index === 0, el => el.pt(16)).child(blockElement(block, colors, mono));
          });
        } catch (error) {
          return [div().p(16).text_size(12).text_color(colors.ansi1).child(`Fast row error: ${error?.message || String(error)}`)];
        }
      }).flex_1().min_h(0).min_w(0))
    .child(Scrollbar.vertical(id).absolute().inset_0()));
}
