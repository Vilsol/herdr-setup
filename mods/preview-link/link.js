import { home, run, setShared } from "herdr";

function parseRawLink(raw, cwd) {
  if (!raw) return { path: null, line: null };
  let line = null;
  const hashMatch = /#L(\d+)/i.exec(raw);
  if (hashMatch) line = Number(hashMatch[1]);

  let cleaned = raw;
  if (cleaned.startsWith("file://")) {
    cleaned = cleaned.slice("file://".length);
    if (cleaned.startsWith("localhost/")) cleaned = cleaned.slice("localhost".length);
    cleaned = cleaned.split("#")[0].split("?")[0];
    try {
      cleaned = decodeURIComponent(cleaned);
    } catch {
      // keep raw path if malformed URI encoding
    }
  } else {
    cleaned = cleaned.split("#")[0];
    const suffix = /:(\d+)(?::\d+)?(?:-\d+)?$/.exec(cleaned);
    if (suffix) {
      if (!line) line = Number(suffix[1]);
      cleaned = cleaned.slice(0, suffix.index);
    }
  }

  if (!cleaned) return { path: null, line };
  if (cleaned === "~") cleaned = home();
  else if (cleaned.startsWith("~/")) cleaned = `${home()}/${cleaned.slice(2)}`;
  else if (!cleaned.startsWith("/") && cwd) cleaned = `${cwd.replace(/\/+$/, "")}/${cleaned}`;

  return { path: cleaned, line };
}

export async function handleLink(click) {
  const { link, source } = click;
  if (link.kind !== "file") return "pass";

  const parsed = parseRawLink(link.raw, source.cwd);
  const targetPath = link.path || parsed.path;
  const line = link.line ?? parsed.line ?? null;
  if (!targetPath) return "pass";

  setShared("preview-plus.open", {
    path: targetPath,
    line,
    column: link.column ?? null,
    on: source.machine ?? null,
    cwd: source.cwd ?? null,
    space: source.space ?? null,
    at: Date.now(),
  });

  run("layout.select", { stack: "panel-body", child: "files" });
  run("layout.show", { id: "panel" });
  return "handled";
}
