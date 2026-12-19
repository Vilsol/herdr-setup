export const ANSI_NAMES = [
  "Black", "Red", "Green", "Yellow", "Blue", "Magenta", "Cyan", "White",
  "Bright black", "Bright red", "Bright green", "Bright yellow", "Bright blue", "Bright magenta", "Bright cyan", "Bright white",
];

const LABELS = {
  background: "Background",
  terminal_foreground: "Terminal text",
  selection: "Selection",
  cursor: "Cursor",
  foreground: "Foreground",
  muted: "Muted text",
  dim: "Dim text",
  accent: "Accent",
  accent_foreground: "Accent text",
  solid: "Solid button",
  solid_foreground: "Solid button text",
  surface: "Surface",
  canvas: "Canvas",
  chrome: "Chrome",
  popover: "Popover",
  raised: "Raised",
  hover: "Hover",
  selected: "Selected",
  border: "Border",
  input: "Input border",
  ring: "Focus ring",
  working: "Working",
  blocked: "Blocked",
  done: "Done",
  idle: "Idle",
  unknown: "Unknown",
};

export function parseHex(value) {
  if (typeof value !== "string") return null;
  let text = value.trim();
  if (text.startsWith("#")) text = text.slice(1);
  if (/^[0-9a-fA-F]{3}$/.test(text)) text = [...text].map((c) => c + c).join("");
  if (!/^[0-9a-fA-F]{6}$/.test(text)) return null;
  return {
    r: parseInt(text.slice(0, 2), 16),
    g: parseInt(text.slice(2, 4), 16),
    b: parseInt(text.slice(4, 6), 16),
  };
}

export function hexOf(rgb) {
  const channel = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${channel(rgb.r)}${channel(rgb.g)}${channel(rgb.b)}`;
}

export function normalizeHex(value) {
  const rgb = parseHex(value);
  return rgb ? hexOf(rgb) : null;
}

export function labelOf(token) {
  if (token.startsWith("ansi")) {
    const index = Number(token.slice(4));
    if (Number.isInteger(index) && index >= 0 && index < 16) return `ANSI ${index} · ${ANSI_NAMES[index]}`;
  }
  return LABELS[token] ?? token.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}
