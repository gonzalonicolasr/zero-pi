// zero-pi — shared constants, themes, tabs, and ANSI/half-block render helpers for zero-rail.

import { padToWidth, truncateToWidth, visibleWidth } from "./zero-tui-layout.ts";

export const PHASES = ["clarify", "explore", "plan", "analyze", "build", "veredicto"] as const;
export type Phase = (typeof PHASES)[number];
export type PhaseState = "pending" | "active" | "done" | "error";
export type ToolState = "running" | "ok" | "error";
export type SubagentState = "running" | "stopping" | "done" | "error";

export const RAIL_TABS = [
  { id: "magi", label: "MAGI", short: "MAGI", hotkey: "1" },
  { id: "git", label: "GIT", short: "GIT", hotkey: "2" },
  { id: "hw", label: "HW", short: "HW", hotkey: "3" },
  { id: "forge", label: "FORGE", short: "FRG", hotkey: "4" },
  { id: "edd", label: "EDD", short: "EDD", hotkey: "5" },
  { id: "modelos", label: "MODELOS", short: "MDL", hotkey: "6" },
  { id: "orq", label: "ORQ", short: "ORQ", hotkey: "7" },
] as const;

export type RailTabId = (typeof RAIL_TABS)[number]["id"];
export const RAIL_TAB_IDS = RAIL_TABS.map((t) => t.id) as readonly RailTabId[];

const TAB_ALIASES: Record<string, RailTabId> = {
  "1": "magi",
  magi: "magi",
  "2": "git",
  git: "git",
  "3": "hw",
  hw: "hw",
  hardware: "hw",
  "4": "forge",
  forge: "forge",
  frg: "forge",
  sdd: "forge",
  "5": "edd",
  edd: "edd",
  "0": "edd",
  "6": "modelos",
  "9": "modelos",
  modelos: "modelos",
  models: "modelos",
  model: "modelos",
  mdl: "modelos",
  cpam: "modelos",
  "7": "orq",
  orq: "orq",
  orquestador: "orq",
};

export function isRailTabId(value: string | undefined): value is RailTabId {
  return typeof value === "string" && (RAIL_TAB_IDS as readonly string[]).includes(value);
}

export function resolveRailTab(input: string | undefined): RailTabId | undefined {
  if (!input) return undefined;
  return TAB_ALIASES[input.trim().toLowerCase()];
}

export const NERV_THEMES = {
  eva01: {
    label: "EVA-01",
    purple: "#8b5cf6",
    violet: "#7b3fb8",
    lime: "#a3e635",
    amber: "#f59e0b",
    orange: "#ff7a1a",
    red: "#ef4444",
    pink: "#ff4d6d",
    cyan: "#22d3ee",
    text: "#ece2fb",
    muted: "#8a73ad",
    dim: "#5b4a75",
    ink: "#140c22",
    deep: "#2e2340",
    chip: "#241a33",
    chipDim: "#1c1529",
    tabBg: "#3a2560",
  },
  eva00: {
    label: "EVA-00",
    purple: "#3b82f6",
    violet: "#60a5fa",
    lime: "#facc15",
    amber: "#f59e0b",
    orange: "#fb923c",
    red: "#ef4444",
    pink: "#ff4d6d",
    cyan: "#7dd3fc",
    text: "#e5e7eb",
    muted: "#8b9bb4",
    dim: "#475569",
    ink: "#0b1220",
    deep: "#1e2a44",
    chip: "#16213a",
    chipDim: "#111a2e",
    tabBg: "#1d3a70",
  },
  eva02: {
    label: "EVA-02",
    purple: "#ef4444",
    violet: "#dc2626",
    lime: "#fbbf24",
    amber: "#f59e0b",
    orange: "#f97316",
    red: "#ef4444",
    pink: "#ff4d6d",
    cyan: "#fdba74",
    text: "#fde8e1",
    muted: "#b0857a",
    dim: "#6b3b33",
    ink: "#1a0a08",
    deep: "#3a1a14",
    chip: "#2c1410",
    chipDim: "#22100c",
    tabBg: "#5a1a14",
  },
  eva08: {
    label: "EVA-08",
    purple: "#ec4899",
    violet: "#f472b6",
    lime: "#22c55e",
    amber: "#f59e0b",
    orange: "#fb923c",
    red: "#ef4444",
    pink: "#ff4d6d",
    cyan: "#4ade80",
    text: "#fce7f3",
    muted: "#b47e9e",
    dim: "#6b3a5a",
    ink: "#1a0a14",
    deep: "#3a1430",
    chip: "#2c1224",
    chipDim: "#220e1c",
    tabBg: "#5c1846",
  },
  mark06: {
    label: "MK.06",
    purple: "#3b82f6",
    violet: "#1e3a8a",
    lime: "#cbd5e1",
    amber: "#f59e0b",
    orange: "#94a3b8",
    red: "#ef4444",
    pink: "#ff4d6d",
    cyan: "#93c5fd",
    text: "#e2e8f0",
    muted: "#94a3b8",
    dim: "#475569",
    ink: "#0a0f1e",
    deep: "#1e293b",
    chip: "#172036",
    chipDim: "#111827",
    tabBg: "#1e3a8a",
  },
} as const;

export type NervThemeId = keyof typeof NERV_THEMES;
export const NERV_THEME_IDS = Object.keys(NERV_THEMES) as NervThemeId[];
export type RailThemeChoice = NervThemeId | "auto";
export type NervPalette = (typeof NERV_THEMES)[NervThemeId];

export interface NervRgb {
  purple: number;
  violet: number;
  lime: number;
  amber: number;
  orange: number;
  red: number;
  pink: number;
  cyan: number;
  ink: number;
  deep: number;
}

export const ANSI_RESET = "\x1b[0m";
export const RGB_NONE = 0x01000000;

export function hexToRgbInt(hex: string): number {
  return parseInt(hex.slice(1), 16);
}

export function rgbFgCode(rgb: number): string {
  return `\x1b[38;2;${(rgb >> 16) & 255};${(rgb >> 8) & 255};${rgb & 255}m`;
}

export function rgbBgCode(rgb: number): string {
  return `\x1b[48;2;${(rgb >> 16) & 255};${(rgb >> 8) & 255};${rgb & 255}m`;
}

export function mixRgb(a: number, b: number, k: number): number {
  const t = Number.isFinite(k) ? Math.max(0, Math.min(1, k)) : 0;
  const ch = (shift: number): number =>
    Math.round(((a >> shift) & 255) * (1 - t) + ((b >> shift) & 255) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

export function paint(text: string, fgHex?: string, bgHex?: string, bold = false): string {
  if (!text) return "";
  let prefix = "";
  if (bold) prefix += "\x1b[1m";
  if (fgHex) prefix += rgbFgCode(hexToRgbInt(fgHex));
  if (bgHex) prefix += rgbBgCode(hexToRgbInt(bgHex));
  return prefix ? `${prefix}${text}${ANSI_RESET}` : text;
}

export function paintRgb(text: string, fgRgb: number, bold = false): string {
  if (!text) return "";
  return `${bold ? "\x1b[1m" : ""}${rgbFgCode(fgRgb)}${text}${ANSI_RESET}`;
}

const RGB_CACHE = new Map<NervThemeId, NervRgb>();

export function paletteRgb(id: NervThemeId): NervRgb {
  const cached = RGB_CACHE.get(id);
  if (cached) return cached;
  const p = NERV_THEMES[id] ?? NERV_THEMES.eva01;
  const rgb: NervRgb = {
    purple: hexToRgbInt(p.purple),
    violet: hexToRgbInt(p.violet),
    lime: hexToRgbInt(p.lime),
    amber: hexToRgbInt(p.amber),
    orange: hexToRgbInt(p.orange),
    red: hexToRgbInt(p.red),
    pink: hexToRgbInt(p.pink),
    cyan: hexToRgbInt(p.cyan),
    ink: hexToRgbInt(p.ink),
    deep: hexToRgbInt(p.deep),
  };
  RGB_CACHE.set(id, rgb);
  return rgb;
}

export function renderHalfBlockRows(
  cols: number,
  rows: number,
  sample: (x: number, py: number) => number,
): string[] {
  if (cols <= 0 || rows <= 0) return [];
  const out: string[] = [];
  for (let row = 0; row < rows; row++) {
    let buf = "";
    let lastFg = -1;
    let lastBg = -1;
    let active = false;
    for (let x = 0; x < cols; x++) {
      const top = sample(x, row * 2);
      const bot = sample(x, row * 2 + 1);
      if (top === RGB_NONE && bot === RGB_NONE) {
        if (active) {
          buf += ANSI_RESET;
          lastFg = -1;
          lastBg = -1;
          active = false;
        }
        buf += " ";
        continue;
      }
      if (top !== RGB_NONE && bot === RGB_NONE) {
        if (lastBg !== -1) {
          buf += ANSI_RESET;
          lastFg = -1;
          lastBg = -1;
        }
        if (lastFg !== top) {
          buf += rgbFgCode(top);
          lastFg = top;
        }
        buf += "▀";
        active = true;
        continue;
      }
      if (top === RGB_NONE && bot !== RGB_NONE) {
        if (lastBg !== -1) {
          buf += ANSI_RESET;
          lastFg = -1;
          lastBg = -1;
        }
        if (lastFg !== bot) {
          buf += rgbFgCode(bot);
          lastFg = bot;
        }
        buf += "▄";
        active = true;
        continue;
      }
      if (top === bot) {
        if (lastBg !== -1) {
          buf += ANSI_RESET;
          lastFg = -1;
          lastBg = -1;
        }
        if (lastFg !== top) {
          buf += rgbFgCode(top);
          lastFg = top;
        }
        buf += "█";
        active = true;
        continue;
      }
      if (lastFg !== top) {
        buf += rgbFgCode(top);
        lastFg = top;
      }
      if (lastBg !== bot) {
        buf += rgbBgCode(bot);
        lastBg = bot;
      }
      buf += "▀";
      active = true;
    }
    if (active) buf += ANSI_RESET;
    out.push(buf);
  }
  return out;
}

export function centerInCell(text: string, width: number, fgHex: string, bgHex: string, bold = false): string {
  if (width <= 0) return "";
  const clipped = truncateToWidth(text, width, "");
  const w = visibleWidth(clipped);
  const left = Math.max(0, Math.floor((width - w) / 2));
  const right = Math.max(0, width - w - left);
  return paint(`${" ".repeat(left)}${clipped}${" ".repeat(right)}`, fgHex, bgHex, bold);
}

export function renderCard(title: string, borderHex: string, bodyRows: string[], innerWidth: number): string[] {
  if (innerWidth < 8) {
    return [
      padToWidth(paint(title, borderHex, undefined, true), innerWidth),
      ...bodyRows.map((r) => padToWidth(r, innerWidth)),
    ];
  }
  const contentW = innerWidth - 4;
  const horiz = "─".repeat(innerWidth - 2);
  const top = paint(`╭${horiz}╮`, borderHex);
  const bot = paint(`╰${horiz}╯`, borderHex);
  const side = paint("│", borderHex);
  const wrapRow = (content: string): string => `${side} ${padToWidth(content, contentW)} ${side}`;
  return [top, wrapRow(paint(title, borderHex, undefined, true)), ...bodyRows.map(wrapRow), bot];
}

export function progressGauge(percent: number | undefined, slots: number, p: NervPalette, fillHexOverride?: string): string {
  if (slots <= 0) return "";
  if (percent == null || !Number.isFinite(percent)) {
    return paint("┈".repeat(slots), p.dim);
  }
  const clamped = Math.max(0, Math.min(100, percent));
  const filled = Math.round((clamped / 100) * slots);
  const fillHex = fillHexOverride ?? (clamped < 50 ? p.lime : clamped < 80 ? p.amber : p.red);
  const empty = Math.max(0, slots - filled);
  return `${paint("━".repeat(filled), fillHex)}${paint("┈".repeat(empty), p.dim)}`;
}

export function heatHex(pct: number, p: NervPalette): string {
  if (pct >= 85) return p.red;
  if (pct >= 60) return p.amber;
  return p.lime;
}

export function kvLine(left: string, right: string, width: number): string {
  const rw = visibleWidth(right);
  const lw = visibleWidth(left);
  const gap = width - lw - rw;
  if (gap >= 1) return `${left}${" ".repeat(gap)}${right}`;
  const budget = Math.max(1, width - rw - 1);
  return `${padToWidth(left, budget)} ${right}`;
}
