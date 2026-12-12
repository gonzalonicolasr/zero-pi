// zero-pi — native right-hand NERV-styled sidebar rail for pi 1.9.1 fullscreen TUI.
//
// Wraps ViewportTUI's layoutRoot in an HStack via `tui.setLayoutRoot()` so the
// chat shrinks cleanly beside a live NERV ASCII/half-block rail with zero
// terminal.write hacks and zero flicker. Automatically hides below 110 terminal
// columns or outside fullscreen mode, restores the original layout root on
// `/rail off` and `session_shutdown`, and supports EVA unit palettes
// (eva01, eva00, eva02, eva08, mark06).
//
// Attribution: layout plumbing inspired by gentle-pi's `lib/shell-sidebar*.ts` (MIT);
// visual language ported from Gon's NERV TUI aesthetics.

import { exec } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { padToWidth, setWidthFns, truncateToWidth, visibleWidth } from "./zero-tui-layout.ts";

const execAsync = promisify(exec);

export const DEFAULT_RAIL_WIDTH = 38;
export const MIN_TERMINAL_WIDTH = 110;
export const MAX_TOOLS = 5;
export const MAX_SUBAGENTS = 6;
export const BATTERY_ALERT_AT = 85;
export const RAIL_ROOT_MARKER = Symbol.for("gon.pi.zero-rail.root");

const CAPTURE_WIDGET_ID = "zero-rail-capture";
const ANSI_RESET = "\x1b[0m";
const SPIN_FRAMES = ["◐", "◓", "◑", "◒"] as const;
const RGB_NONE = 0x01000000;

export const PHASES = ["clarify", "explore", "plan", "analyze", "build", "veredicto"] as const;
export type Phase = (typeof PHASES)[number];
export type PhaseState = "pending" | "active" | "done" | "error";
export type ToolState = "running" | "ok" | "error";
export type SubagentState = "running" | "stopping" | "done" | "error";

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

const PHASE_FROM_AGENT: Record<string, Phase> = {
  "zero-clarify": "clarify",
  "zero-explore": "explore",
  "zero-plan": "plan",
  "zero-analyze": "analyze",
  "zero-build": "build",
  "zero-veredicto": "veredicto",
};

export interface ToolItem {
  id: string;
  name: string;
  label: string;
  state: ToolState;
  startedAt?: number;
}

export interface SubagentItem {
  id: string;
  agent: string;
  status: SubagentState;
  startedAt: number;
  endedAt?: number;
  source?: "tool" | "bus";
}

export interface PatternBlueState {
  tool: string;
  count: number;
}

export interface SessionUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number;
}

export interface RailState {
  model?: string;
  provider?: string;
  thinkingLevel?: string;
  ctxTokens?: number;
  ctxWindow?: number;
  ctxPercent?: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  branch?: string;
  dirtyCount?: number;
  working: boolean;
  turnStartedAt?: number;
  frame: number;
  nervTheme: NervThemeId;
  unverified: string[];
  patternBlue?: PatternBlueState;
  lastErrorTool?: string;
  consecutiveErrors: number;
  sddActive: boolean;
  phases: Record<Phase, PhaseState>;
  subagents: SubagentItem[];
  tools: ToolItem[];
}

export interface RailConfig {
  enabled: boolean;
  autoOffInHerdr: boolean;
  theme?: RailThemeChoice;
  anim?: boolean;
}

export interface RailTheme {
  fg?(color: string, text: string): string;
  bold?(text: string): string;
}

export interface ComponentLike {
  render(width: number): readonly string[];
  invalidate(): void;
}

export interface HStackEntry {
  component: ComponentLike;
  basis?: number;
  grow?: number;
  shrink?: number;
  minSize?: number;
  maxSize?: number;
  visible?: (viewport: { width: number; height: number }) => boolean;
}

export interface ViewportTUILike {
  layoutRoot?: ComponentLike;
  terminal?: { columns?: number; rows?: number };
  setLayoutRoot(component: ComponentLike | undefined): void;
  requestRender(force?: boolean): void;
}

export interface PiTuiRuntime {
  HStack: new (entries: HStackEntry[], options?: { gap?: number; align?: "start" | "center" | "end" | "stretch" }) => ComponentLike;
  isViewportTUI: (tui: unknown) => tui is ViewportTUILike;
  visibleWidth?: (text: string) => number;
  truncateToWidth?: (text: string, maxWidth: number, ellipsis?: string) => string;
}

interface PiSessionEntry {
  type?: string;
  usage?: UsageLike;
  message?: {
    role?: string;
    usage?: UsageLike;
  };
}

interface UsageLike {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cost?: number | { total?: number; input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
}

interface PiSessionManager {
  getEntries?(): PiSessionEntry[];
  getSessionId?(): string;
}

interface PiCtx {
  mode?: string;
  cwd?: string;
  model?: { id?: string; name?: string; provider?: string; contextWindow?: number };
  thinkingLevel?: string;
  sessionManager?: PiSessionManager;
  getContextUsage?(): { tokens?: number; contextWindow?: number; percent?: number } | null | undefined;
  ui?: {
    theme?: RailTheme;
    setWidget?: (
      key: string,
      content: ((tui: unknown, theme: RailTheme) => ComponentLike) | string[] | undefined,
      options?: { placement?: "aboveEditor" | "belowEditor" },
    ) => void;
    notify?: (message: string, level?: "info" | "warning" | "error") => void;
  };
}

interface PiEventBus {
  on?(event: string, handler: (data: unknown) => void): (() => void) | void;
}

interface PiAPI {
  on(event: string, handler: (event: unknown, ctx: PiCtx) => unknown): void;
  registerCommand?(name: string, options: { description: string; handler: (args: string, ctx: PiCtx) => unknown }): void;
  getThinkingLevel?(): string | undefined;
  events?: PiEventBus;
}

export interface GitStatusInfo {
  branch?: string;
  dirtyCount?: number;
}

export interface RegisterOptions {
  tuiRuntime?: PiTuiRuntime;
  configPath?: string;
  nervStateThemePath?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  readGitBranch?: (cwd: string | undefined) => Promise<string | undefined>;
  readGitStatus?: (cwd: string | undefined) => Promise<GitStatusInfo | undefined>;
  subagentTickMs?: number;
}

const DEFAULT_CONFIG: RailConfig = {
  enabled: true,
  autoOffInHerdr: false,
};

export function isNervThemeId(value: string | undefined): value is NervThemeId {
  return typeof value === "string" && (NERV_THEME_IDS as readonly string[]).includes(value);
}

export function createRailState(): RailState {
  return {
    tokensIn: 0,
    tokensOut: 0,
    costUsd: 0,
    working: false,
    frame: 0,
    nervTheme: "eva01",
    unverified: [],
    consecutiveErrors: 0,
    sddActive: false,
    phases: Object.fromEntries(PHASES.map((phase) => [phase, "pending"])) as Record<Phase, PhaseState>,
    subagents: [],
    tools: [],
  };
}

export function railConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.ZERO_RAIL_CONFIG_PATH) return env.ZERO_RAIL_CONFIG_PATH;
  const agentDir = env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  return join(agentDir, "zero-rail.json");
}

export function nervSharedThemePath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.NERV_THEME_STATE_PATH) return env.NERV_THEME_STATE_PATH;
  const stateHome = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(stateHome, "nerv", "theme.json");
}

export function readSharedNervTheme(path: string = nervSharedThemePath()): NervThemeId | undefined {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const candidate =
      (typeof raw?.id === "string" && raw.id) ||
      (typeof raw?.theme === "string" && raw.theme) ||
      (typeof raw?.unit === "string" && raw.unit) ||
      undefined;
    if (isNervThemeId(candidate)) return candidate;
  } catch {
    // Optional shared file from Claude NERV.
  }
  return undefined;
}

export function resolveNervTheme(
  config: RailConfig,
  env: NodeJS.ProcessEnv = process.env,
  sharedThemePath: string = nervSharedThemePath(env),
): NervThemeId {
  const envTheme = (env.ZERO_RAIL_THEME ?? "").trim().toLowerCase();
  if (isNervThemeId(envTheme)) return envTheme;
  if (config.theme && config.theme !== "auto" && isNervThemeId(config.theme)) {
    return config.theme;
  }
  return readSharedNervTheme(sharedThemePath) ?? "eva01";
}

export function readRailConfig(path: string = railConfigPath()): RailConfig {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const out: RailConfig = {
      enabled: typeof raw?.enabled === "boolean" ? raw.enabled : DEFAULT_CONFIG.enabled,
      autoOffInHerdr: typeof raw?.autoOffInHerdr === "boolean" ? raw.autoOffInHerdr : DEFAULT_CONFIG.autoOffInHerdr,
    };
    if (raw?.theme === "auto" || isNervThemeId(typeof raw?.theme === "string" ? raw.theme : undefined)) {
      out.theme = raw.theme as RailThemeChoice;
    }
    if (typeof raw?.anim === "boolean") {
      out.anim = raw.anim;
    }
    return out;
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function resolveConfigTarget(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    // Absent, or a dangling symlink whose target does not exist yet.
  }
  try {
    if (lstatSync(path).isSymbolicLink()) return resolve(dirname(path), readlinkSync(path));
  } catch {
    // Not there at all: create it at the usual path.
  }
  return path;
}

export function writeRailConfig(config: RailConfig, path: string = railConfigPath()): boolean {
  const target = resolveConfigTarget(path);
  let mode: number | null = null;
  try {
    mode = statSync(target).mode & 0o7777;
  } catch {
    // New file: default permissions.
  }
  const payload: Record<string, unknown> = {
    enabled: config.enabled,
    autoOffInHerdr: config.autoOffInHerdr,
  };
  if (config.theme !== undefined) payload.theme = config.theme;
  if (config.anim !== undefined) payload.anim = config.anim;

  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    if (mode !== null) chmodSync(tmp, mode);
    renameSync(tmp, target);
    return true;
  } catch {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Ignore cleanup failure.
    }
    return false;
  }
}

function parseBoolFlag(value: string | undefined): boolean | undefined {
  const raw = (value ?? "").trim().toLowerCase();
  if (raw === "on" || raw === "1" || raw === "true" || raw === "yes") return true;
  if (raw === "off" || raw === "0" || raw === "false" || raw === "no") return false;
  return undefined;
}

export function resolveInitialEnabled(config: RailConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  const envOverride = parseBoolFlag(env.ZERO_RAIL);
  if (envOverride !== undefined) return envOverride;
  if (!config.enabled) return false;
  const herdrAutoOff = config.autoOffInHerdr || parseBoolFlag(env.ZERO_RAIL_HERDR_AUTO_OFF) === true;
  if (herdrAutoOff && Boolean(env.HERDR_PANE_ID)) return false;
  return true;
}

function resolveAnimEnabled(config: RailConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  const envOverride = parseBoolFlag(env.ZERO_RAIL_ANIM);
  if (envOverride !== undefined) return envOverride;
  return config.anim ?? true;
}

export function isForgeInput(text: string): boolean {
  return /(?:^|\s)\/forge\b|\bzero[\s-]?sdd\b|\bsdd\b/i.test(text ?? "");
}

export function shortModel(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const slash = id.lastIndexOf("/");
  const bare = slash >= 0 ? id.slice(slash + 1) : id;
  return bare || undefined;
}

export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0";
  if (n < 1000) return `${Math.floor(n)}`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}K`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

export function formatUsd(n: number | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return "$0.00";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0s";
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return `${min}m${sec > 0 ? `${sec}s` : ""}`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return `${hr}h${remMin > 0 ? `${remMin}m` : ""}`;
}

function positive(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;
}

function usageCost(usage: UsageLike | undefined): number {
  if (!usage || typeof usage !== "object") return 0;
  const cost = usage.cost;
  if (typeof cost === "number") return positive(cost);
  if (cost && typeof cost === "object") {
    return positive(cost.total) || positive(cost.input) + positive(cost.output) + positive(cost.cacheRead) + positive(cost.cacheWrite);
  }
  return 0;
}

function extractEntryUsage(entry: PiSessionEntry | undefined): UsageLike | undefined {
  if (!entry || typeof entry !== "object") return undefined;
  if (entry.type === "message" && entry.message?.role === "assistant") return entry.message.usage;
  if (entry.type === "usage" || entry.type === "compaction" || entry.type === "branch_summary") return entry.usage;
  return undefined;
}

function addEntries(totals: SessionUsage, entries: PiSessionEntry[], from: number): void {
  for (let i = from; i < entries.length; i++) {
    const u = extractEntryUsage(entries[i]);
    if (!u) continue;
    totals.input += positive(u.input);
    totals.output += positive(u.output);
    totals.cacheRead += positive(u.cacheRead);
    totals.cacheWrite += positive(u.cacheWrite);
    totals.costUsd += usageCost(u);
  }
}

function roundedCost(totals: SessionUsage): SessionUsage {
  return { ...totals, costUsd: Math.round((totals.costUsd + Number.EPSILON) * 1_000_000) / 1_000_000 };
}

export function createUsageTracker(): { usage(sessionManager: PiSessionManager | undefined): SessionUsage } {
  let owner: PiSessionManager | undefined;
  let ownerId: string | undefined;
  let seen = 0;
  let totals: SessionUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
  return {
    usage(sessionManager) {
      if (!sessionManager || typeof sessionManager.getEntries !== "function") {
        return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
      }
      try {
        const entries = sessionManager.getEntries();
        const id = sessionManager.getSessionId?.();
        if (sessionManager !== owner || id !== ownerId || entries.length < seen) {
          owner = sessionManager;
          ownerId = id;
          seen = 0;
          totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
        }
        addEntries(totals, entries, seen);
        seen = entries.length;
      } catch {
        // Keep last valid totals.
      }
      return roundedCost(totals);
    },
  };
}

export function collectAgentNames(args: unknown, out = new Set<string>()): Set<string> {
  if (!args || typeof args !== "object") return out;
  const a = args as Record<string, unknown>;
  if (typeof a.agent === "string" && a.agent.trim()) out.add(a.agent.trim());
  if (Array.isArray(a.agents)) {
    for (const item of a.agents) {
      if (typeof item === "string" && item.trim()) out.add(item.trim());
    }
  }
  for (const key of ["chain", "tasks", "parallel"] as const) {
    const list = a[key];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (typeof entry === "string" && entry.trim()) {
        out.add(entry.trim());
        continue;
      }
      if (!entry || typeof entry !== "object") continue;
      collectAgentNames(entry, out);
    }
  }
  return out;
}

export function phaseFromAgentName(name: string | undefined): Phase | undefined {
  if (!name) return undefined;
  const key = name.trim().toLowerCase().split(".").pop() ?? "";
  return PHASE_FROM_AGENT[key];
}

export function phaseFromSubagentArgs(args: unknown): Phase | undefined {
  for (const name of collectAgentNames(args)) {
    const phase = phaseFromAgentName(name);
    if (phase) return phase;
  }
  if (args && typeof args === "object") {
    const wf = (args as Record<string, unknown>).workflow;
    if (typeof wf === "string") {
      const lower = wf.toLowerCase();
      for (const phase of PHASES) {
        if (lower.includes(phase)) return phase;
      }
    }
  }
  return undefined;
}

export function markPhaseActive(state: RailState, phase: Phase): void {
  state.sddActive = true;
  const activeIndex = PHASES.indexOf(phase);
  for (const [index, name] of PHASES.entries()) {
    if (index < activeIndex && state.phases[name] === "pending") state.phases[name] = "done";
    if (name === phase) state.phases[name] = "active";
  }
}

export function finishActivePhase(state: RailState, failed: boolean): void {
  const active = PHASES.find((phase) => state.phases[phase] === "active");
  if (!active) return;
  state.phases[active] = failed ? "error" : "done";
}

export function resetPhases(state: RailState): void {
  state.sddActive = false;
  for (const phase of PHASES) state.phases[phase] = "pending";
}

export function subagentNameFromArgs(args: unknown): string {
  const names = [...collectAgentNames(args)];
  if (names.length === 1) return names[0];
  if (names.length > 1) return `${names[0]}+${names.length - 1}`;
  if (args && typeof args === "object") {
    const a = args as Record<string, unknown>;
    if (typeof a.workflow === "string" && a.workflow.trim()) {
      return basename(a.workflow.trim()).replace(/\.[^.]+$/, "") || "workflow";
    }
    if (typeof a.action === "string" && a.action.trim()) return a.action.trim();
  }
  return "subagent";
}

export function upsertSubagent(state: RailState, item: SubagentItem): void {
  const existingIndex = state.subagents.findIndex((s) => s.id === item.id);
  if (existingIndex >= 0) {
    const prev = state.subagents[existingIndex];
    state.subagents.splice(existingIndex, 1);
    state.subagents.unshift({
      ...prev,
      ...item,
      startedAt: prev.startedAt || item.startedAt,
    });
  } else {
    state.subagents.unshift(item);
  }
  state.subagents.sort((a, b) => {
    const aActive = a.status === "running" || a.status === "stopping" ? 0 : 1;
    const bActive = b.status === "running" || b.status === "stopping" ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    return b.startedAt - a.startedAt;
  });
  state.subagents = state.subagents.slice(0, MAX_SUBAGENTS);
}

export function updateSubagentStatus(
  state: RailState,
  id: string,
  status: SubagentState,
  now: number,
  agentFallback?: string,
): boolean {
  const idx = state.subagents.findIndex((s) => s.id === id);
  if (idx >= 0) {
    const entry = state.subagents[idx];
    const changed = entry.status !== status || (agentFallback && entry.agent === "subagent");
    entry.status = status;
    if (agentFallback && entry.agent === "subagent") entry.agent = agentFallback;
    if (status === "done" || status === "error") {
      entry.endedAt = entry.endedAt ?? now;
    }
    state.subagents.sort((a, b) => {
      const aActive = a.status === "running" || a.status === "stopping" ? 0 : 1;
      const bActive = b.status === "running" || b.status === "stopping" ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      return b.startedAt - a.startedAt;
    });
    return Boolean(changed);
  }
  if (agentFallback) {
    upsertSubagent(state, {
      id,
      agent: agentFallback,
      status,
      startedAt: now,
      endedAt: status === "done" || status === "error" ? now : undefined,
    });
    return true;
  }
  return false;
}

export function toolLabel(toolName: string, args?: unknown): string {
  const name = (toolName || "tool").split(/[._-]/)[0] || toolName || "tool";
  if (toolName === "bash" && args && typeof args === "object") {
    const command = String((args as Record<string, unknown>).command ?? "").trim();
    const first = command.split(/\s+/).slice(0, 2).join(" ");
    return first ? `bash ${first}` : "bash";
  }
  if (/read/i.test(toolName) && args && typeof args === "object") {
    const path = String((args as Record<string, unknown>).path ?? "");
    const short = path.split("/").filter(Boolean).pop();
    return short ? `read ${short}` : "read";
  }
  if (/edit|write/i.test(toolName) && args && typeof args === "object") {
    const path = String((args as Record<string, unknown>).path ?? "");
    const short = path.split("/").filter(Boolean).pop();
    return short ? `${name} ${short}` : name;
  }
  if (toolName === "subagent") {
    const agent = subagentNameFromArgs(args);
    return agent !== "subagent" ? `subagent ${agent}` : "subagent";
  }
  if (toolName.includes("__")) {
    const [, server, tool] = toolName.split("__");
    return `${server ?? "mcp"}:${tool ?? "tool"}`;
  }
  return toolName || "tool";
}

export function upsertTool(state: RailState, item: ToolItem): void {
  const existing = state.tools.findIndex((tool) => tool.id === item.id);
  if (existing >= 0) state.tools.splice(existing, 1);
  state.tools.unshift(item);
  state.tools = state.tools.slice(0, MAX_TOOLS);
}

function absorbToolPlaceholder(state: RailState, agent: string, now: number): number | undefined {
  const idx = state.subagents.findIndex(
    (s) =>
      s.source === "tool" &&
      s.status === "running" &&
      now - s.startedAt <= 5000 &&
      (s.agent === agent || s.agent === "subagent" || agent.includes(s.agent) || s.agent.includes(agent)),
  );
  if (idx < 0) return undefined;
  const [removed] = state.subagents.splice(idx, 1);
  return removed.startedAt;
}

/** Apply a `pi-subagents` event-bus payload to RailState. Returns true when state changed. */
export function applySubagentBusEvent(
  state: RailState,
  eventName: string,
  payload: unknown,
  now: number,
): boolean {
  if (!payload || typeof payload !== "object") return false;
  const data = payload as Record<string, unknown>;

  if (eventName === "subagent:async-started") {
    const id = typeof data.id === "string" && data.id ? data.id : undefined;
    if (!id) return false;
    const agent =
      (typeof data.agent === "string" && data.agent) ||
      (Array.isArray(data.agents) && typeof data.agents[0] === "string" ? data.agents[0] : "subagent");
    const startedAt = absorbToolPlaceholder(state, agent, now) ?? now;
    upsertSubagent(state, { id, agent, status: "running", startedAt, source: "bus" });
    const phase = phaseFromAgentName(agent);
    if (phase) markPhaseActive(state, phase);
    return true;
  }

  if (eventName === "subagent:async-complete" || eventName === "subagent:foreground-complete") {
    const id =
      (typeof data.runId === "string" && data.runId) ||
      (typeof data.id === "string" && data.id) ||
      undefined;
    if (!id) return false;
    const failed =
      Boolean(data.isError) ||
      data.status === "failed" ||
      data.status === "error" ||
      data.status === "aborted" ||
      (typeof data.exitCode === "number" && data.exitCode !== 0);
    const agent = typeof data.agent === "string" ? data.agent : undefined;
    const changed = updateSubagentStatus(state, id, failed ? "error" : "done", now, agent);
    const matched = state.subagents.find((s) => s.id === id);
    if (phaseFromAgentName(matched?.agent ?? agent)) {
      finishActivePhase(state, failed);
    }
    return changed;
  }

  if (eventName === "subagent:child-status") {
    const id =
      (typeof data.childId === "string" && data.childId) ||
      (typeof data.runId === "string" && data.runId) ||
      undefined;
    if (!id) return false;
    const agent =
      (typeof data.agent === "string" && data.agent) ||
      (typeof data.label === "string" && data.label) ||
      (typeof data.phase === "string" && data.phase) ||
      "subagent";
    const rawStatus = data.status;
    const status: SubagentState =
      rawStatus === "stopping" ? "stopping" : rawStatus === "stopped" ? "done" : "running";
    if (status === "running") {
      const startedAt = absorbToolPlaceholder(state, agent, now) ?? (typeof data.ts === "number" ? data.ts : now);
      upsertSubagent(state, { id, agent, status, startedAt, source: "bus" });
      const phase = phaseFromAgentName(agent);
      if (phase) markPhaseActive(state, phase);
      return true;
    }
    return updateSubagentStatus(state, id, status, now, agent);
  }

  if (eventName === "task:subagent:lifecycle") {
    const id = typeof data.id === "string" && data.id ? data.id : undefined;
    if (!id) return false;
    const agent = typeof data.agent === "string" && data.agent ? data.agent : "subagent";
    const rawStatus = data.status;
    if (rawStatus === "started") {
      const startedAt = absorbToolPlaceholder(state, agent, now) ?? now;
      upsertSubagent(state, { id, agent, status: "running", startedAt, source: "bus" });
      const phase = phaseFromAgentName(agent);
      if (phase) markPhaseActive(state, phase);
      return true;
    }
    const failed = rawStatus === "failed" || rawStatus === "aborted" || data.success === false;
    const changed = updateSubagentStatus(state, id, failed ? "error" : "done", now, agent);
    if (phaseFromAgentName(agent)) finishActivePhase(state, failed);
    return changed;
  }

  return false;
}

// ---------------------------------------------------------------------------
// Truecolor ANSI + half-block raster primitives (NERV EVA aesthetic)
// ---------------------------------------------------------------------------

function hexToRgbInt(hex: string): number {
  return parseInt(hex.slice(1), 16);
}

function rgbFgCode(rgb: number): string {
  return `\x1b[38;2;${(rgb >> 16) & 255};${(rgb >> 8) & 255};${rgb & 255}m`;
}

function rgbBgCode(rgb: number): string {
  return `\x1b[48;2;${(rgb >> 16) & 255};${(rgb >> 8) & 255};${rgb & 255}m`;
}

function mixRgb(a: number, b: number, k: number): number {
  const t = Number.isFinite(k) ? Math.max(0, Math.min(1, k)) : 0;
  const ch = (shift: number): number =>
    Math.round(((a >> shift) & 255) * (1 - t) + ((b >> shift) & 255) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

function paint(text: string, fgHex?: string, bgHex?: string, bold = false): string {
  if (!text) return "";
  let prefix = "";
  if (bold) prefix += "\x1b[1m";
  if (fgHex) prefix += rgbFgCode(hexToRgbInt(fgHex));
  if (bgHex) prefix += rgbBgCode(hexToRgbInt(bgHex));
  return prefix ? `${prefix}${text}${ANSI_RESET}` : text;
}

function safeThemeFg(theme: RailTheme | undefined, role: string, text: string, fallbackHex: string): string {
  if (theme && typeof theme.fg === "function") {
    try {
      return theme.fg(role, text);
    } catch {
      // Fallback to EVA hex color.
    }
  }
  return paint(text, fallbackHex);
}

/**
 * Render a 2D pixel grid (cols × rows*2) into `rows` terminal lines using
 * Unicode upper/lower half-block glyphs (`▀`, `▄`, `█`) with 24-bit ANSI colors.
 */
function renderHalfBlockRows(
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

type NervPalette = (typeof NERV_THEMES)[NervThemeId];

interface NervRgb {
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

function paletteRgb(p: NervPalette): NervRgb {
  return {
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
}

function renderWaveBanner(
  cols: number,
  rows: number,
  rgb: NervRgb,
  frame: number,
  working: boolean,
  alert: boolean,
  patternBlue: boolean,
): string[] {
  const h = rows * 2;
  const t = frame * (working ? 0.22 : 0.08);
  const [hi, lo] = alert
    ? [rgb.pink, rgb.red]
    : patternBlue
      ? [rgb.amber, rgb.orange]
      : [rgb.lime, rgb.purple];
  const amp = (h - 1) / 2;
  const glintA = ((frame * (working ? 0.9 : 0.35)) % (cols + 16)) - 8;
  const glintB = cols - (((frame * (working ? 0.7 : 0.25)) % (cols + 16)) - 8);
  return renderHalfBlockRows(cols, rows, (x, y) => {
    const w1 = amp + Math.sin(x * 0.2 + t) * amp * 0.85;
    const w2 = amp + Math.sin(x * 0.13 - t * 0.7 + 1.3) * amp * 0.65;
    const i1 = Math.exp(-((y - w1) ** 2) / 0.48);
    const i2 = Math.exp(-((y - w2) ** 2) / 0.48);
    const g1 = Math.exp(-(((x - glintA) / 2.5) ** 2));
    const g2 = Math.exp(-(((x - glintB) / 2.5) ** 2));
    const top = Math.max(i1, i2);
    if (top < 0.12) return RGB_NONE;
    const front = i1 >= i2;
    const hue = front ? hi : lo;
    const glint = front ? g1 : g2;
    const base = mixRgb(rgb.ink, hue, Math.min(1, 0.35 + top * (working ? 0.75 : 0.65)));
    return mixRgb(base, 0xffffff, glint * top * 0.75);
  });
}

const EFFORT_LEVELS = [
  { id: "low", short: "LOW", label: "LOW" },
  { id: "medium", short: "MED", label: "MEDIUM" },
  { id: "high", short: "HIGH", label: "HIGH" },
  { id: "xhigh", short: "XHIGH", label: "XHIGH" },
  { id: "max", short: "MAX", label: "MAX" },
] as const;

export function effortLevelIndex(thinkingLevel: string | undefined): number {
  const key = (thinkingLevel ?? "").trim().toLowerCase();
  if (!key || key === "off") return 0;
  if (key === "minimal" || key === "min" || key === "low") return 1;
  if (key === "medium" || key === "med") return 2;
  if (key === "high") return 3;
  if (key === "xhigh") return 4;
  if (key === "max") return 5;
  return 0;
}

function effortHueRgb(levelIdx: number, rgb: NervRgb): number {
  switch (levelIdx) {
    case 1: return rgb.cyan;
    case 2: return rgb.lime;
    case 3: return rgb.amber;
    case 4: return rgb.orange;
    case 5: return rgb.red;
    default: return rgb.purple;
  }
}

function effortHueHex(levelIdx: number, p: NervPalette): string {
  switch (levelIdx) {
    case 1: return p.cyan;
    case 2: return p.lime;
    case 3: return p.amber;
    case 4: return p.orange;
    case 5: return p.red;
    default: return p.purple;
  }
}

function effortGeom(cols: number): { segW: number; step: number } {
  const segW = Math.max(3, Math.floor((cols - 4 - 4) / 5));
  return { segW, step: segW + 1 };
}

function renderEffortMeter(
  cols: number,
  lvl: number,
  rgb: NervRgb,
  frame: number,
  working: boolean,
): string[] {
  const { segW, step } = effortGeom(cols);
  const hues = [rgb.cyan, rgb.lime, rgb.amber, rgb.orange, rgb.red];
  return renderHalfBlockRows(cols, 2, (x, py) => {
    const sx = x - (3 - py);
    if (sx < 0) return RGB_NONE;
    const seg = Math.floor(sx / step);
    const inner = sx % step;
    if (seg > 4 || inner >= segW) return RGB_NONE;
    const hue = hues[seg];
    const lit = seg < lvl;
    const edge = py === 0 || py === 3 || inner === 0 || inner === segW - 1;
    if (!lit) return edge ? mixRgb(hue, rgb.ink, 0.72) : RGB_NONE;
    if (lvl === 5 && seg === 4) {
      return (sx + py + Math.floor(frame / 2)) % 4 < 2 ? rgb.red : 0x3a0a10;
    }
    let col = mixRgb(mixRgb(hue, rgb.ink, 0.25), hue, inner / Math.max(1, segW - 1));
    if (py === 0) col = mixRgb(col, 0xffffff, 0.35);
    if (py === 3) col = mixRgb(col, rgb.ink, 0.35);
    if (seg === lvl - 1) {
      const pulse = 0.5 + 0.5 * Math.sin(frame * (working ? 0.5 : 0.22));
      const sweep = ((frame * (working ? 0.8 : 0.35)) % (segW + 6)) - 3;
      col = mixRgb(col, 0xffffff, 0.15 * pulse + 0.55 * Math.exp(-(((inner - sweep) / 1.6) ** 2)));
    }
    return col;
  });
}

function centerInCell(text: string, width: number, fgHex: string, bgHex: string, bold = false): string {
  const clipped = truncateToWidth(text, width, "");
  const w = visibleWidth(clipped);
  const left = Math.max(0, Math.floor((width - w) / 2));
  const right = Math.max(0, width - w - left);
  return paint(`${" ".repeat(left)}${clipped}${" ".repeat(right)}`, fgHex, bgHex, bold);
}

function syncGauge(percent: number | undefined, slots: number, p: NervPalette): string {
  if (slots <= 0) return "";
  if (percent == null || !Number.isFinite(percent)) {
    return paint("┈".repeat(slots), p.dim);
  }
  const clamped = Math.max(0, Math.min(100, percent));
  const filled = Math.round((clamped / 100) * slots);
  const fillHex = clamped < 50 ? p.lime : clamped < 80 ? p.amber : p.red;
  const empty = Math.max(0, slots - filled);
  return `${paint("━".repeat(filled), fillHex)}${paint("┈".repeat(empty), p.dim)}`;
}

function phaseGlyphNerv(status: PhaseState, p: NervPalette): string {
  switch (status) {
    case "active": return paint("▸", p.orange, undefined, true);
    case "done": return paint("✓", p.lime);
    case "error": return paint("✗", p.red);
    default: return paint("·", p.dim);
  }
}

function subagentGlyphNerv(status: SubagentState, p: NervPalette, frame: number): string {
  switch (status) {
    case "running": return paint(SPIN_FRAMES[frame % SPIN_FRAMES.length], p.lime);
    case "stopping": return paint("◐", p.amber);
    case "done": return paint("✔", p.lime);
    case "error": return paint("✖", p.red);
  }
}

function subagentStatusTag(status: SubagentState): string {
  switch (status) {
    case "running": return "run";
    case "stopping": return "stop";
    case "done": return "ok";
    case "error": return "err";
  }
}

function toolGlyphNerv(status: ToolState, p: NervPalette): string {
  switch (status) {
    case "running": return paint("▶", p.lime, undefined, true);
    case "ok": return paint("✔", p.lime);
    case "error": return paint("✖", p.red);
  }
}

function renderCard(title: string, borderHex: string, bodyRows: string[], innerWidth: number): string[] {
  if (innerWidth < 8) {
    return [padToWidth(paint(title, borderHex, undefined, true), innerWidth), ...bodyRows.map((r) => padToWidth(r, innerWidth))];
  }
  const contentW = innerWidth - 4; // "│ " + content + " │"
  const horiz = "─".repeat(innerWidth - 2);
  const top = paint(`╭${horiz}╮`, borderHex);
  const bot = paint(`╰${horiz}╯`, borderHex);
  const side = paint("│", borderHex);
  const wrapRow = (content: string): string => `${side} ${padToWidth(content, contentW)} ${side}`;
  return [
    top,
    wrapRow(paint(title, borderHex, undefined, true)),
    ...bodyRows.map(wrapRow),
    bot,
  ];
}

export interface RenderRailOptions {
  theme?: RailTheme;
  rows?: number;
  now?: number;
}

/**
 * Render the right-hand NERV ASCII rail at exactly `width` columns per line.
 *
 * Each line starts with a 1-cell left divider `│ ` so the column reads as a
 * native sidebar beside pi's chat viewport. Never exceeds `width` cells or
 * `rows` height when `rows` is provided.
 */
export function renderRail(state: RailState, width: number, options: RenderRailOptions = {}): string[] {
  if (!Number.isFinite(width) || width <= 0) return [];
  const theme = options.theme;
  const now = options.now ?? Date.now();
  const safeWidth = Math.floor(width);
  const p = NERV_THEMES[state.nervTheme] ?? NERV_THEMES.eva01;
  const rgb = paletteRgb(p);

  const sep = safeThemeFg(theme, "borderMuted", "│", p.dim);

  if (safeWidth < 12) {
    const line = padToWidth(`${sep}${paint("N", p.purple, undefined, true)}`, safeWidth);
    return [line];
  }

  const innerWidth = safeWidth - 2; // "│ " prefix
  const line = (content: string): string => `${sep} ${padToWidth(content, innerWidth)}`;
  const blank = (): string => `${sep} ${" ".repeat(innerWidth)}`;
  const targetRows =
    typeof options.rows === "number" && Number.isFinite(options.rows) && options.rows > 0
      ? Math.floor(options.rows)
      : undefined;

  const isBusy = state.working || hasRunningSubagent(state);
  const alert = (state.ctxPercent ?? 0) >= BATTERY_ALERT_AT;
  const blink = state.frame % 2 === 0;
  const hasPatternBlue = Boolean(state.patternBlue);

  // ---- 1. Header: NERV badge + status pill + neon ribbons + MAGI triad ----
  const header: string[] = [];

  const nervBadge = paint(" NERV ", p.ink, alert && blink ? p.lime : p.purple, true);
  const jpPart = innerWidth >= 32
    ? `${paint(" ネルフ", p.orange, undefined, true)}${paint(" / MAGI", p.dim)}`
    : innerWidth >= 24
      ? paint(" ネルフ", p.orange, undefined, true)
      : "";
  const leftHead = `${nervBadge}${jpPart}`;
  const statusText = isBusy
    ? innerWidth >= 32
      ? ` ${SPIN_FRAMES[state.frame % SPIN_FRAMES.length]} OPERANDO `
      : ` ${SPIN_FRAMES[state.frame % SPIN_FRAMES.length]} ON `
    : innerWidth >= 34
      ? " ◎ EN ESPERA "
      : " ◎ ESPERA ";
  const rightHead = isBusy
    ? paint(statusText, p.ink, p.lime, true)
    : paint(statusText, p.muted, p.chip);

  const headGap = innerWidth - visibleWidth(leftHead) - visibleWidth(rightHead);
  if (headGap >= 1) {
    header.push(line(`${leftHead}${" ".repeat(headGap)}${rightHead}`));
  } else {
    header.push(line(leftHead));
  }

  const showWave = !targetRows || targetRows >= 22;
  if (showWave) {
    const waveRows = !targetRows || targetRows >= 28 ? 3 : 2;
    for (const wline of renderWaveBanner(innerWidth, waveRows, rgb, state.frame, isBusy, alert, hasPatternBlue)) {
      header.push(line(wline));
    }
  }

  const showMagi = innerWidth >= 21 && (!targetRows || targetRows >= 18);
  if (showMagi) {
    const baseCw = Math.floor((innerWidth - 2) / 3);
    const extra = innerWidth - (baseCw * 3 + 2);
    const widths = [baseCw, baseCw + extra, baseCw];
    const names = baseCw >= 11
      ? ["MELCHIOR·1", "BALTHASAR·2", "CASPER·3"]
      : baseCw >= 8
        ? ["MELCH·1", "BALTH·2", "CASP·3"]
        : ["MEL·1", "BAL·2", "CAS·3"];
    const votes = [0, 1, 2].map((i) => {
      if (alert || (hasPatternBlue && i === 2)) {
        return { word: "◆ 否決", fg: blink ? p.lime : p.red, bg: p.chipDim, active: true };
      }
      if (isBusy && Math.floor(state.frame / 2) % 3 === i) {
        return { word: "◆ 審議", fg: p.lime, bg: p.tabBg, active: true };
      }
      if (isBusy) {
        return { word: "待機", fg: p.dim, bg: p.chipDim, active: false };
      }
      return { word: "承認", fg: p.muted, bg: p.chipDim, active: false };
    });
    const rowTop = names
      .map((name, i) => centerInCell(name, widths[i], votes[i].active ? votes[i].fg : p.text, votes[i].bg, votes[i].active))
      .join(" ");
    const rowBot = votes
      .map((v, i) => centerInCell(v.word, widths[i], v.fg, v.bg, v.active))
      .join(" ");
    header.push(line(rowTop));
    header.push(line(rowBot));
  }

  // ---- 2. Body cards ----
  const body: string[] = [];
  const cardInnerW = Math.max(8, innerWidth - 4);

  // Card A: SINCRONIZACIÓN / BATERÍA INTERNA
  const syncRows: string[] = [];
  const pilotVal = state.model
    ? paint(truncateToWidth(state.model, Math.max(4, cardInnerW - 6)), p.text, undefined, true)
    : paint("sin modelo", p.dim);
  syncRows.push(`${paint("PILOT ", p.muted)}${pilotVal}`);

  if (state.ctxPercent != null && Number.isFinite(state.ctxPercent)) {
    const pct = Math.round(state.ctxPercent);
    const pctHex = pct < 50 ? p.lime : pct < 80 ? p.amber : p.red;
    const tokLabel = state.ctxTokens != null && cardInnerW >= 26 ? ` ${formatTokens(state.ctxTokens)}` : "";
    const rightTxt = `${pct}%${tokLabel}`;
    const gaugeW = Math.max(4, cardInnerW - 6 - rightTxt.length - 1);
    syncRows.push(
      `${paint("SYNC  ", p.muted)}${syncGauge(pct, gaugeW, p)} ${paint(`${pct}%`, pctHex, undefined, true)}${tokLabel ? paint(tokLabel, p.dim) : ""}`,
    );
  } else {
    const gaugeW = Math.max(4, cardInnerW - 6 - 3);
    syncRows.push(`${paint("SYNC  ", p.muted)}${syncGauge(undefined, gaugeW, p)}${paint("  –", p.dim)}`);
  }

  const costText = `US${formatUsd(state.costUsd)}`;
  const tokenPair =
    state.tokensIn > 0 || state.tokensOut > 0
      ? ` ${paint(`↑${formatTokens(state.tokensIn)} ↓${formatTokens(state.tokensOut)}`, p.dim)}`
      : "";
  syncRows.push(
    `${paint("COSTO ", p.muted)}${paint(costText, state.costUsd > 0 ? p.text : p.dim)}${tokenPair}`,
  );

  if (alert) {
    syncRows.push(paint(`${blink ? "▲" : "△"} ACTIVE TIME REMAINING`, p.red, undefined, true));
  }

  const syncTitle = alert ? "⚠ BATERÍA INTERNA" : "⬢ SINCRONIZACIÓN";
  const syncBorder = alert ? (blink ? p.lime : p.red) : p.purple;
  body.push(blank());
  for (const r of renderCard(syncTitle, syncBorder, syncRows, innerWidth)) {
    body.push(line(r));
  }

  // Card B: ENTRY PLUG (FORGE — only when /forge / SDD is active)
  if (state.sddActive) {
    const plugRows: string[] = [];
    const hasActivePhase = PHASES.some((ph) => state.phases[ph] === "active");
    if (cardInnerW >= 26) {
      const colW = Math.floor((cardInnerW - 1) / 2);
      for (let i = 0; i < PHASES.length; i += 2) {
        const leftPhase = PHASES[i];
        const rightPhase = PHASES[i + 1];
        const fmtPhase = (ph: Phase): string => {
          const st = state.phases[ph];
          const textHex = st === "active" ? p.orange : st === "done" ? p.text : st === "error" ? p.red : p.dim;
          return `${phaseGlyphNerv(st, p)} ${paint(ph.toUpperCase(), textHex, undefined, st === "active")}`;
        };
        const leftCell = padToWidth(fmtPhase(leftPhase), colW);
        const rightCell = rightPhase ? fmtPhase(rightPhase) : "";
        plugRows.push(`${leftCell} ${rightCell}`);
      }
    } else {
      for (const ph of PHASES) {
        const st = state.phases[ph];
        const textHex = st === "active" ? p.orange : st === "done" ? p.text : st === "error" ? p.red : p.dim;
        plugRows.push(`${phaseGlyphNerv(st, p)} ${paint(ph.toUpperCase(), textHex, undefined, st === "active")}`);
      }
    }
    body.push(blank());
    for (const r of renderCard("◢ ENTRY PLUG · FORGE", hasActivePhase ? p.orange : p.violet, plugRows, innerWidth)) {
      body.push(line(r));
    }
  }

  // Card C: TAREAS / SUBAGENTES (shown when subagents exist)
  if (state.subagents.length > 0) {
    const runningCount = state.subagents.filter((s) => s.status === "running" || s.status === "stopping").length;
    const taskTitle = runningCount > 0 ? `◌ TAREAS · ${runningCount} corriendo` : "◌ TAREAS";
    const taskRows: string[] = [];
    for (const sub of state.subagents) {
      const endTs = sub.endedAt ?? now;
      const dur = formatDuration(Math.max(0, endTs - sub.startedAt));
      const tag = subagentStatusTag(sub.status);
      const rightMeta = `${paint(tag, p.dim)} ${paint(dur, p.muted)}`;
      const metaWidth = visibleWidth(rightMeta);
      const nameBudget = Math.max(4, cardInnerW - metaWidth - 3);
      const nameHex = sub.status === "running" ? p.text : sub.status === "error" ? p.red : p.muted;
      const leftPart = `${subagentGlyphNerv(sub.status, p, state.frame)} ${paint(truncateToWidth(sub.agent, nameBudget), nameHex, undefined, sub.status === "running")}`;
      const gap = Math.max(1, cardInnerW - visibleWidth(leftPart) - metaWidth);
      taskRows.push(`${leftPart}${" ".repeat(gap)}${rightMeta}`);
    }
    body.push(blank());
    for (const r of renderCard(taskTitle, runningCount > 0 ? p.lime : p.purple, taskRows, innerWidth)) {
      body.push(line(r));
    }
  }

  // Card D: ACTIVIDAD (live status + recent tools + unverified + PATTERN BLUE)
  const actRows: string[] = [];
  const runningTool = state.tools.find((t) => t.state === "running");
  if (runningTool) {
    const elapsed = runningTool.startedAt != null ? ` ${formatDuration(Math.max(0, now - runningTool.startedAt))}` : "";
    const budget = Math.max(4, cardInnerW - 2 - elapsed.length);
    actRows.push(
      `${paint("▶ ", p.lime, undefined, true)}${paint(truncateToWidth(runningTool.label, budget), p.text, undefined, true)}${elapsed ? paint(elapsed, p.muted) : ""}`,
    );
  } else if (state.working) {
    const elapsed = state.turnStartedAt != null ? ` ${formatDuration(Math.max(0, now - state.turnStartedAt))}` : "";
    actRows.push(`${paint(`${SPIN_FRAMES[state.frame % SPIN_FRAMES.length]} pensando`, p.purple, undefined, true)}${elapsed ? paint(elapsed, p.muted) : ""}`);
  } else {
    actRows.push(paint("◎ esperando tu próxima orden", p.muted));
  }

  const recentTools = state.tools.filter((t) => t !== runningTool).slice(0, runningTool ? 3 : 4);
  for (const tool of recentTools) {
    const textHex = tool.state === "error" ? p.red : p.muted;
    actRows.push(`${toolGlyphNerv(tool.state, p)} ${paint(truncateToWidth(tool.label, Math.max(4, cardInnerW - 2)), textHex)}`);
  }

  if (state.unverified.length > 0) {
    const n = state.unverified.length;
    actRows.push(paint(`⚠ ${n} archivo${n > 1 ? "s" : ""} sin verificar`, p.amber, undefined, true));
  } else if (!runningTool && !state.working) {
    actRows.push(paint("✔ cambios verificados", p.lime));
  }

  if (state.patternBlue) {
    actRows.push(
      `${paint(blink ? "◆ PATTERN BLUE" : "◇ PATTERN BLUE", p.orange, undefined, true)}${paint(` · ${state.patternBlue.count}× ${state.patternBlue.tool}`, p.orange)}`,
    );
  }

  body.push(blank());
  for (const r of renderCard("▶ ACTIVIDAD", hasPatternBlue ? p.orange : p.violet, actRows, innerWidth)) {
    body.push(line(r));
  }

  // Card E: GIT
  const gitRows: string[] = [];
  if (state.branch) {
    const dirtyTag =
      typeof state.dirtyCount === "number" && state.dirtyCount > 0
        ? ` ${paint(`●${state.dirtyCount}`, p.amber)}`
        : state.dirtyCount === 0
          ? ` ${paint("✔ limpio", p.lime)}`
          : "";
    const branchBudget = Math.max(4, cardInnerW - 2 - visibleWidth(dirtyTag));
    gitRows.push(`${paint("⎇ ", p.lime)}${paint(truncateToWidth(state.branch, branchBudget), p.text)}${dirtyTag}`);
  } else {
    gitRows.push(paint("sin rama", p.dim));
  }
  body.push(blank());
  for (const r of renderCard("⎇ GIT", p.violet, gitRows, innerWidth)) {
    body.push(line(r));
  }

  // ---- 3. Footer: EFFORT stepped half-block meter + unit tag ----
  const footer: string[] = [];
  const lvl = effortLevelIndex(state.thinkingLevel);
  const hueHex = effortHueHex(lvl, p);
  const hot = lvl === 5 && blink;
  const effName = lvl > 0 ? EFFORT_LEVELS[lvl - 1].label : (state.thinkingLevel || "OFF").toUpperCase();

  if (innerWidth >= 35) {
    const chips = NERV_THEME_IDS.map((id) => {
      const lbl = NERV_THEMES[id].label;
      return id === state.nervTheme
        ? paint(lbl, p.text, p.tabBg, true)
        : paint(lbl, p.dim, p.chipDim);
    }).join(" ");
    footer.push(line(`${paint("◈ ", p.purple)}${chips}`));
  }

  footer.push(line(paint("─".repeat(innerWidth), p.dim)));

  const leftEff = `${paint(hot ? "◈ " : "◆ ", hueHex)}${paint("EFFORT ", p.muted, undefined, true)}${
    lvl > 0
      ? paint(` ${effName} `, p.ink, hot ? p.pink : hueHex, true)
      : paint(` ${effName} `, p.dim, p.chipDim)
  }`;
  const rightEff =
    lvl === 5
      ? `${paint("▰".repeat(5), hueHex)}${paint(" MAX", hueHex, undefined, true)}`
      : `${paint("▰".repeat(lvl), hueHex)}${paint("▱".repeat(5 - lvl), p.dim)}${paint(` ${lvl}/5`, p.dim)}`;
  const effGap = innerWidth - visibleWidth(leftEff) - visibleWidth(rightEff);
  footer.push(line(effGap >= 1 ? `${leftEff}${" ".repeat(effGap)}${rightEff}` : leftEff));

  if (innerWidth >= 24 && (!targetRows || targetRows >= 20)) {
    for (const mline of renderEffortMeter(innerWidth, lvl, rgb, state.frame, isBusy)) {
      footer.push(line(mline));
    }
    const { segW, step } = effortGeom(innerWidth);
    let labels = " ";
    for (let i = 0; i < EFFORT_LEVELS.length; i++) {
      const short = EFFORT_LEVELS[i].short;
      const cellW = i === 4 ? Math.max(segW, short.length) : step;
      const padL = Math.max(0, Math.floor((Math.min(segW, cellW) - short.length) / 2));
      const formatted = `${" ".repeat(padL)}${short}`.padEnd(cellW, " ").slice(0, cellW);
      labels += paint(formatted, i === lvl - 1 ? effortHueHex(lvl, p) : p.dim, undefined, i === lvl - 1);
    }
    footer.push(line(labels));
  }

  // ---- 4. Compose header + body + bottom-docked EFFORT footer ----
  if (!targetRows) {
    return [...header, ...body, blank(), ...footer];
  }

  if (targetRows <= header.length) {
    return header.slice(0, targetRows);
  }

  // Keep footer pinned at bottom when there is enough height for header + at least the sync card + footer.
  const canDockFooter = targetRows >= header.length + footer.length + 6;
  if (!canDockFooter) {
    const combined = [...header, ...body];
    if (combined.length >= targetRows) return combined.slice(0, targetRows);
    while (combined.length < targetRows) combined.push(blank());
    return combined;
  }

  const bodyBudget = targetRows - header.length - footer.length;
  const fittedBody = body.length > bodyBudget ? body.slice(0, bodyBudget) : [...body];
  while (fittedBody.length < bodyBudget) {
    fittedBody.push(blank());
  }
  return [...header, ...fittedBody, ...footer];
}

export function parseGitPorcelainStatus(stdout: string): GitStatusInfo {
  const lines = stdout.split(/\r?\n/).filter(Boolean);
  let branch: string | undefined;
  let dirtyCount = 0;
  for (const raw of lines) {
    if (raw.startsWith("## ")) {
      const rest = raw.slice(3).trim();
      const headPart = rest.split("...")[0]?.trim() ?? "";
      if (headPart.startsWith("No commits yet on ")) {
        branch = headPart.slice("No commits yet on ".length).trim() || undefined;
      } else if (headPart && !headPart.startsWith("HEAD (no branch)")) {
        branch = headPart.split(/\s+/)[0] || undefined;
      } else {
        branch = "HEAD";
      }
      continue;
    }
    dirtyCount += 1;
  }
  return { branch, dirtyCount };
}

async function defaultReadGitStatus(cwdHint: string | undefined): Promise<GitStatusInfo | undefined> {
  const cwd = cwdHint || process.cwd();
  if (!cwd) return undefined;
  try {
    const { stdout } = await execAsync("git status --porcelain --branch", {
      cwd,
      timeout: 1500,
      windowsHide: true,
    });
    return parseGitPorcelainStatus(stdout);
  } catch {
    return undefined;
  }
}

interface MarkedRoot {
  [RAIL_ROOT_MARKER]?: { originalRoot: ComponentLike };
}

function unwrapOriginalRoot(root: ComponentLike | undefined): ComponentLike | undefined {
  let cursor = root;
  const seen = new Set<ComponentLike>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const marker = (cursor as MarkedRoot)[RAIL_ROOT_MARKER];
    if (!marker?.originalRoot) break;
    cursor = marker.originalRoot;
  }
  return cursor;
}

function hasRunningSubagent(state: RailState): boolean {
  return state.subagents.some((s) => s.status === "running" || s.status === "stopping");
}

function isEditToolName(toolName: string): boolean {
  return /^(edit|write|multiedit|notebookedit)$/i.test(toolName);
}

export default function register(pi?: PiAPI, options: RegisterOptions = {}): void {
  if (!pi || typeof pi.on !== "function") return;

  const env = options.env ?? process.env;
  const configPath = options.configPath ?? railConfigPath(env);
  const sharedThemePath = options.nervStateThemePath ?? nervSharedThemePath(env);
  const now = options.now ?? (() => Date.now());
  const readGitStatus =
    options.readGitStatus ??
    (options.readGitBranch
      ? async (cwd: string | undefined): Promise<GitStatusInfo | undefined> => {
          const branch = await options.readGitBranch!(cwd);
          return branch ? { branch } : undefined;
        }
      : defaultReadGitStatus);
  const subagentTickMs = typeof options.subagentTickMs === "number" && options.subagentTickMs > 0 ? options.subagentTickMs : 1000;

  const state = createRailState();
  const usageTracker = createUsageTracker();
  let config: RailConfig = readRailConfig(configPath);
  let enabled = resolveInitialEnabled(config, env);
  let animEnabled = resolveAnimEnabled(config, env);
  state.nervTheme = resolveNervTheme(config, env, sharedThemePath);

  let runtime: PiTuiRuntime | undefined = options.tuiRuntime;
  const runtimePromise: Promise<PiTuiRuntime | undefined> = runtime
    ? Promise.resolve(runtime)
    : import("@earendil-works/pi-tui")
        .then((mod) => {
          const m = mod as Partial<PiTuiRuntime>;
          if (typeof m.HStack !== "function" || typeof m.isViewportTUI !== "function") return undefined;
          if (typeof m.visibleWidth === "function" && typeof m.truncateToWidth === "function") {
            setWidthFns({ visibleWidth: m.visibleWidth, truncateToWidth: m.truncateToWidth });
          }
          runtime = m as PiTuiRuntime;
          return runtime;
        })
        .catch(() => undefined);

  let activeCtx: PiCtx | undefined;
  let capturedTui: ViewportTUILike | undefined;
  let originalRoot: ComponentLike | undefined;
  let mountedWrapper: ComponentLike | undefined;
  let mounted = false;
  let gitInFlight = false;
  let stateVersion = 0;
  let subagentTimer: ReturnType<typeof setInterval> | undefined;

  let cache:
    | { width: number; rows: number | undefined; version: number; secBucket: number | undefined; lines: string[] }
    | undefined;

  const shouldTick = (): boolean => hasRunningSubagent(state) || (animEnabled && state.working);

  const sidebarComponent: ComponentLike = {
    render(width: number): readonly string[] {
      const rows = capturedTui?.terminal?.rows;
      const currentNow = now();
      const secBucket = shouldTick() ? Math.floor(currentNow / 1000) : undefined;
      if (
        cache &&
        cache.width === width &&
        cache.rows === rows &&
        cache.version === stateVersion &&
        cache.secBucket === secBucket
      ) {
        return cache.lines;
      }
      try {
        const lines = renderRail(state, width, {
          theme: activeCtx?.ui?.theme,
          rows,
          now: currentNow,
        });
        cache = { width, rows, version: stateVersion, secBucket, lines };
        return lines;
      } catch {
        return [];
      }
    },
    invalidate(): void {
      stateVersion += 1;
      cache = undefined;
    },
  };

  const stopSubagentTicker = (): void => {
    if (subagentTimer !== undefined) {
      clearInterval(subagentTimer);
      subagentTimer = undefined;
    }
  };

  const requestRepaint = (): void => {
    stateVersion += 1;
    cache = undefined;
    if (!mounted || !capturedTui) return;
    const cols = capturedTui.terminal?.columns;
    if (typeof cols === "number" && cols > 0 && cols < MIN_TERMINAL_WIDTH) return;
    try {
      capturedTui.requestRender();
    } catch {
      // Never break the session on a render request failure.
    }
  };

  const syncSubagentTicker = (): void => {
    if (!mounted || !enabled || !shouldTick()) {
      stopSubagentTicker();
      return;
    }
    if (subagentTimer !== undefined) return;
    subagentTimer = setInterval(() => {
      if (!mounted || !enabled || !shouldTick()) {
        stopSubagentTicker();
        return;
      }
      if (animEnabled) state.frame += 1;
      requestRepaint();
    }, subagentTickMs);
    subagentTimer.unref?.();
  };

  const captureTui = (ctx: PiCtx): ViewportTUILike | undefined => {
    if (!runtime || !ctx?.ui?.setWidget) return undefined;
    let found: unknown;
    try {
      ctx.ui.setWidget(CAPTURE_WIDGET_ID, (tui) => {
        found = tui;
        return {
          render: () => [],
          invalidate() {},
        };
      });
      ctx.ui.setWidget(CAPTURE_WIDGET_ID, undefined);
    } catch {
      return undefined;
    }
    if (!found || !runtime.isViewportTUI(found)) {
      capturedTui = undefined;
      originalRoot = undefined;
      mountedWrapper = undefined;
      mounted = false;
      stopSubagentTicker();
      return undefined;
    }
    if (found !== capturedTui) {
      capturedTui = found;
      originalRoot = undefined;
      mountedWrapper = undefined;
      mounted = false;
      stopSubagentTicker();
    } else if (mounted && mountedWrapper && found.layoutRoot !== mountedWrapper) {
      mounted = false;
      mountedWrapper = undefined;
      stopSubagentTicker();
    }
    return capturedTui;
  };

  const unmount = (ctx?: PiCtx): void => {
    stopSubagentTicker();
    if (ctx) captureTui(ctx);
    if (!capturedTui) {
      mounted = false;
      mountedWrapper = undefined;
      return;
    }
    try {
      const current = capturedTui.layoutRoot;
      const isOurRoot =
        (mountedWrapper !== undefined && current === mountedWrapper) ||
        Boolean((current as MarkedRoot | undefined)?.[RAIL_ROOT_MARKER]);
      if (isOurRoot) {
        const target = originalRoot ?? unwrapOriginalRoot(current);
        if (target && current !== target) {
          capturedTui.setLayoutRoot(target);
        }
      } else {
        stateVersion += 1;
        cache = undefined;
        capturedTui.requestRender();
      }
    } catch {
      // Ignore shutdown/unmount errors.
    } finally {
      mounted = false;
      mountedWrapper = undefined;
    }
  };

  const mount = async (ctx: PiCtx): Promise<boolean> => {
    if (ctx?.mode && ctx.mode !== "tui") return false;
    if (!runtime) runtime = await runtimePromise;
    if (!runtime) return false;
    const tui = captureTui(ctx);
    if (!tui) return false;

    const baseRoot = unwrapOriginalRoot(tui.layoutRoot);
    if (!baseRoot) return false;
    originalRoot = baseRoot;

    if (mounted && mountedWrapper && tui.layoutRoot === mountedWrapper) {
      syncSubagentTicker();
      return true;
    }

    const wrapper = new runtime.HStack([
      { component: originalRoot, basis: 0, grow: 1, shrink: 1, minSize: 20 },
      {
        component: sidebarComponent,
        basis: DEFAULT_RAIL_WIDTH,
        grow: 0,
        shrink: 0,
        visible: (viewport) => enabled && viewport.width >= MIN_TERMINAL_WIDTH,
      },
    ]);
    (wrapper as MarkedRoot)[RAIL_ROOT_MARKER] = { originalRoot };

    try {
      tui.setLayoutRoot(wrapper);
      mountedWrapper = wrapper;
      mounted = true;
      syncSubagentTicker();
      return true;
    } catch {
      return false;
    }
  };

  const ensureMounted = (ctx: PiCtx): void => {
    if (!enabled) return;
    if (mounted && capturedTui && mountedWrapper && capturedTui.layoutRoot === mountedWrapper) return;
    void mount(ctx).then((ok) => {
      if (ok) requestRepaint();
    });
  };

  const syncMetrics = (ctx: PiCtx): boolean => {
    let changed = false;

    const nextModel = shortModel(ctx.model?.id ?? ctx.model?.name);
    const nextProvider = ctx.model?.provider;
    if (nextModel !== state.model || nextProvider !== state.provider) {
      state.model = nextModel;
      state.provider = nextProvider;
      changed = true;
    }

    const nextThinking = ctx.thinkingLevel ?? pi.getThinkingLevel?.() ?? state.thinkingLevel;
    if (nextThinking !== state.thinkingLevel) {
      state.thinkingLevel = nextThinking;
      changed = true;
    }

    const ctxUsage = ctx.getContextUsage?.();
    const ctxWindow =
      (ctxUsage?.contextWindow && ctxUsage.contextWindow > 0 ? ctxUsage.contextWindow : undefined) ??
      (ctx.model?.contextWindow && ctx.model.contextWindow > 0 ? ctx.model.contextWindow : undefined);
    const ctxTokens = typeof ctxUsage?.tokens === "number" && ctxUsage.tokens >= 0 ? ctxUsage.tokens : undefined;
    let ctxPercent: number | undefined;
    if (typeof ctxUsage?.percent === "number" && Number.isFinite(ctxUsage.percent)) {
      ctxPercent = Math.max(0, Math.min(100, ctxUsage.percent));
    } else if (ctxTokens !== undefined && ctxWindow && ctxWindow > 0) {
      ctxPercent = Math.max(0, Math.min(100, (ctxTokens / ctxWindow) * 100));
    }
    if (ctxTokens !== state.ctxTokens || ctxWindow !== state.ctxWindow || ctxPercent !== state.ctxPercent) {
      state.ctxTokens = ctxTokens;
      state.ctxWindow = ctxWindow;
      state.ctxPercent = ctxPercent;
      changed = true;
    }

    const usage = usageTracker.usage(ctx.sessionManager);
    if (usage.input !== state.tokensIn || usage.output !== state.tokensOut || usage.costUsd !== state.costUsd) {
      state.tokensIn = usage.input;
      state.tokensOut = usage.output;
      state.costUsd = usage.costUsd;
      changed = true;
    }

    return changed;
  };

  const refreshGit = (cwd: string | undefined): void => {
    if (gitInFlight) return;
    gitInFlight = true;
    void readGitStatus(cwd)
      .then((info) => {
        const nextBranch = info?.branch;
        const nextDirty = info?.dirtyCount;
        if (nextBranch !== state.branch || nextDirty !== state.dirtyCount) {
          state.branch = nextBranch;
          state.dirtyCount = nextDirty;
          requestRepaint();
        }
      })
      .catch(() => {
        // Ignore git errors.
      })
      .finally(() => {
        gitInFlight = false;
      });
  };

  const resetSessionData = (): void => {
    state.tokensIn = 0;
    state.tokensOut = 0;
    state.costUsd = 0;
    state.ctxTokens = undefined;
    state.ctxPercent = undefined;
    state.working = false;
    state.turnStartedAt = undefined;
    state.unverified = [];
    state.patternBlue = undefined;
    state.lastErrorTool = undefined;
    state.consecutiveErrors = 0;
    state.subagents = [];
    state.tools = [];
    resetPhases(state);
  };

  const busEvents = [
    "subagent:async-started",
    "subagent:async-complete",
    "subagent:foreground-complete",
    "subagent:child-status",
    "task:subagent:lifecycle",
  ] as const;
  const unsubscribes: Array<() => void> = [];
  if (pi.events && typeof pi.events.on === "function") {
    for (const eventName of busEvents) {
      const unsub = pi.events.on(eventName, (data) => {
        if (applySubagentBusEvent(state, eventName, data, now())) {
          syncSubagentTicker();
          requestRepaint();
        }
      });
      if (typeof unsub === "function") unsubscribes.push(unsub);
    }
  }

  const persistWithNotice = (ctx: PiCtx, okMessage: string, okLevel: "info" | "warning" = "info"): void => {
    const saved = writeRailConfig(config, configPath);
    if (!saved) {
      ctx.ui?.notify?.(
        `${okMessage} No pude guardar la preferencia en ${configPath} (cambio aplicado solo en esta sesión).`,
        "warning",
      );
      return;
    }
    ctx.ui?.notify?.(okMessage, okLevel);
  };

  pi.registerCommand?.("rail", {
    description: "Barra lateral NERV (/rail on|off|toggle|tema eva01|eva00|eva02|eva08|mark06|auto|anim on|off|herdr on|off).",
    handler: async (args, ctx) => {
      activeCtx = ctx;
      const parts = (args ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
      const sub = parts[0] ?? "";

      if (sub === "on") {
        enabled = true;
        config = { ...config, enabled: true };
        syncMetrics(ctx);
        const ok = await mount(ctx);
        requestRepaint();
        persistWithNotice(
          ctx,
          ok
            ? `NERV rail (${NERV_THEMES[state.nervTheme].label}) activada (se oculta con < ${MIN_TERMINAL_WIDTH} cols).`
            : "Preferencia guardada (on), pero NERV rail requiere modo fullscreen.",
          ok ? "info" : "warning",
        );
        return;
      }

      if (sub === "off") {
        enabled = false;
        config = { ...config, enabled: false };
        unmount(ctx);
        persistWithNotice(ctx, "NERV rail desactivada.");
        return;
      }

      if (sub === "toggle") {
        enabled = !enabled;
        config = { ...config, enabled };
        if (enabled) {
          syncMetrics(ctx);
          const ok = await mount(ctx);
          requestRepaint();
          persistWithNotice(
            ctx,
            ok ? `NERV rail (${NERV_THEMES[state.nervTheme].label}) activada.` : "NERV rail guardada como activa (requiere fullscreen).",
            ok ? "info" : "warning",
          );
        } else {
          unmount(ctx);
          persistWithNotice(ctx, "NERV rail desactivada.");
        }
        return;
      }

      if (sub === "tema" || sub === "theme") {
        const choice = parts[1] ?? "";
        if (!choice) {
          ctx.ui?.notify?.(
            `Unidad NERV activa: ${NERV_THEMES[state.nervTheme].label} (${state.nervTheme}). Disponibles: ${NERV_THEME_IDS.join(" | ")} | auto`,
            "info",
          );
          return;
        }
        if (choice === "auto") {
          config = { ...config, theme: "auto" };
          state.nervTheme = resolveNervTheme(config, env, sharedThemePath);
          requestRepaint();
          persistWithNotice(ctx, `NERV rail tema: auto (${NERV_THEMES[state.nervTheme].label}).`);
          return;
        }
        if (!isNervThemeId(choice)) {
          ctx.ui?.notify?.(`Unidad desconocida "${choice}". Usá: ${NERV_THEME_IDS.join(" | ")} | auto`, "warning");
          return;
        }
        config = { ...config, theme: choice };
        state.nervTheme = choice;
        requestRepaint();
        persistWithNotice(ctx, `NERV rail unidad: ${NERV_THEMES[choice].label}.`);
        return;
      }

      if (sub === "anim") {
        const flag = parseBoolFlag(parts[1]);
        if (flag === undefined) {
          ctx.ui?.notify?.(`Animación NERV: ${animEnabled ? "on" : "off"}. Uso: /rail anim on|off`, "info");
          return;
        }
        animEnabled = flag;
        config = { ...config, anim: flag };
        syncSubagentTicker();
        requestRepaint();
        persistWithNotice(ctx, `Animación NERV: ${flag ? "on" : "off"}.`);
        return;
      }

      if (sub === "herdr" || sub === "herdr-off") {
        const flag = parseBoolFlag(parts[1]);
        if (flag === undefined) {
          ctx.ui?.notify?.(
            `Auto-apagado en Herdr: ${config.autoOffInHerdr ? "on" : "off"}. Uso: /rail herdr on|off`,
            "info",
          );
          return;
        }
        config = { ...config, autoOffInHerdr: flag };
        if (flag && env.HERDR_PANE_ID) {
          enabled = false;
          unmount(ctx);
          persistWithNotice(ctx, "Auto-apagado en Herdr activado; NERV rail ocultada en esta sesión.");
        } else if (!flag && env.HERDR_PANE_ID && config.enabled && !enabled) {
          enabled = true;
          syncMetrics(ctx);
          const ok = await mount(ctx);
          requestRepaint();
          persistWithNotice(
            ctx,
            ok ? "Auto-apagado en Herdr desactivado; NERV rail activada." : "Auto-apagado en Herdr: off (requiere fullscreen).",
            ok ? "info" : "warning",
          );
        } else {
          persistWithNotice(ctx, `Auto-apagado en Herdr: ${flag ? "on" : "off"}.`);
        }
        return;
      }

      if (!runtime) runtime = await runtimePromise;
      const liveTui = captureTui(ctx);
      const isMountedNow = Boolean(liveTui && mounted && mountedWrapper && liveTui.layoutRoot === mountedWrapper);
      const cols = liveTui?.terminal?.columns;
      const narrowNote =
        typeof cols === "number" && cols > 0 && cols < MIN_TERMINAL_WIDTH
          ? ` (oculta ahora: ${cols} < ${MIN_TERMINAL_WIDTH} cols)`
          : "";
      const modeNote = !isMountedNow && enabled ? " (inactiva: requiere fullscreen)" : "";
      ctx.ui?.notify?.(
        `NERV rail: ${enabled ? "on" : "off"}${narrowNote}${modeNote} · unidad: ${NERV_THEMES[state.nervTheme].label} · anim: ${animEnabled ? "on" : "off"} · herdr auto-off: ${config.autoOffInHerdr ? "on" : "off"}\nUso: /rail on|off|toggle|tema <eva01|eva00|eva02|eva08|mark06|auto>|anim on|off|herdr on|off`,
        "info",
      );
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    activeCtx = ctx;
    config = readRailConfig(configPath);
    enabled = resolveInitialEnabled(config, env);
    animEnabled = resolveAnimEnabled(config, env);
    resetSessionData();
    state.nervTheme = resolveNervTheme(config, env, sharedThemePath);
    syncMetrics(ctx);
    if (enabled) {
      await mount(ctx);
    } else {
      unmount(ctx);
    }
    requestRepaint();
    refreshGit(ctx?.cwd);
  });

  pi.on("model_select", (_event, ctx) => {
    activeCtx = ctx;
    ensureMounted(ctx);
    if (syncMetrics(ctx)) requestRepaint();
  });

  pi.on("thinking_level_select", (event, ctx) => {
    activeCtx = ctx;
    ensureMounted(ctx);
    const level = (event as { level?: string })?.level;
    let changed = false;
    if (typeof level === "string" && level !== state.thinkingLevel) {
      state.thinkingLevel = level;
      changed = true;
    }
    if (syncMetrics(ctx) || changed) requestRepaint();
  });

  pi.on("input", (event, ctx) => {
    activeCtx = ctx;
    ensureMounted(ctx);
    const text = String((event as { text?: unknown })?.text ?? "");
    let changed = false;
    if (isForgeInput(text)) {
      resetPhases(state);
      state.sddActive = true;
      changed = true;
    } else if (state.sddActive) {
      const anyRunningSub = hasRunningSubagent(state);
      const anyActivePhase = PHASES.some((p) => state.phases[p] === "active");
      if (!anyRunningSub && !anyActivePhase) {
        resetPhases(state);
        changed = true;
      }
    }
    if (changed) requestRepaint();
  });

  pi.on("agent_start", (_event, ctx) => {
    activeCtx = ctx;
    ensureMounted(ctx);
    state.working = true;
    state.turnStartedAt = now();
    syncSubagentTicker();
    requestRepaint();
  });

  pi.on("tool_execution_start", (event, ctx) => {
    activeCtx = ctx;
    ensureMounted(ctx);
    const e = event as { toolCallId?: string; toolName?: string; args?: unknown };
    const toolName = e.toolName ?? "tool";
    const id = e.toolCallId ?? `${now()}-${Math.random().toString(36).slice(2, 6)}`;

    if (toolName === "subagent") {
      const phase = phaseFromSubagentArgs(e.args);
      if (phase) markPhaseActive(state, phase);
      upsertSubagent(state, {
        id,
        agent: subagentNameFromArgs(e.args),
        status: "running",
        startedAt: now(),
        source: "tool",
      });
      syncSubagentTicker();
    }

    upsertTool(state, {
      id,
      name: toolName,
      label: toolLabel(toolName, e.args),
      state: "running",
      startedAt: now(),
    });
    requestRepaint();
  });

  pi.on("tool_execution_end", (event, ctx) => {
    activeCtx = ctx;
    const e = event as { toolCallId?: string; toolName?: string; isError?: boolean; args?: unknown };
    const id = e.toolCallId ?? "";
    const toolName = e.toolName ?? "tool";
    const failed = Boolean(e.isError);

    const idx = state.tools.findIndex((tool) => tool.id === id);
    if (idx >= 0) state.tools[idx].state = failed ? "error" : "ok";

    if (failed) {
      if (state.lastErrorTool === toolName) {
        state.consecutiveErrors += 1;
      } else {
        state.lastErrorTool = toolName;
        state.consecutiveErrors = 1;
      }
      if (state.consecutiveErrors >= 3) {
        state.patternBlue = { tool: toolName, count: state.consecutiveErrors };
      }
    } else {
      if (state.lastErrorTool === toolName) {
        state.lastErrorTool = undefined;
        state.consecutiveErrors = 0;
        state.patternBlue = undefined;
      }
      if (isEditToolName(toolName)) {
        const pathArg =
          e.args && typeof e.args === "object" ? String((e.args as Record<string, unknown>).path ?? "") : "";
        const label = pathArg ? basename(pathArg) : (idx >= 0 ? state.tools[idx].label : toolName);
        if (label && !state.unverified.includes(label)) {
          state.unverified.push(label);
        }
      } else if (toolName === "bash") {
        state.unverified = [];
      }
    }

    if (toolName === "subagent") {
      updateSubagentStatus(state, id, failed ? "error" : "done", now());
      const hasRunningBusSubagent = state.subagents.some(
        (s) => s.source === "bus" && (s.status === "running" || s.status === "stopping"),
      );
      if (!hasRunningBusSubagent) {
        finishActivePhase(state, failed);
      }
      syncSubagentTicker();
    }

    syncMetrics(ctx);
    requestRepaint();

    if (toolName === "bash" || isEditToolName(toolName) || toolName === "subagent") {
      refreshGit(ctx?.cwd);
    }
  });

  pi.on("message_end", (_event, ctx) => {
    activeCtx = ctx;
    ensureMounted(ctx);
    if (syncMetrics(ctx)) requestRepaint();
  });

  pi.on("agent_end", (_event, ctx) => {
    activeCtx = ctx;
    ensureMounted(ctx);
    state.working = false;
    state.turnStartedAt = undefined;
    syncMetrics(ctx);
    syncSubagentTicker();
    requestRepaint();
    refreshGit(ctx?.cwd);
  });

  pi.on("session_before_switch", (_event, ctx) => {
    activeCtx = ctx;
    stopSubagentTicker();
    resetSessionData();
    requestRepaint();
  });

  pi.on("session_shutdown", (event, ctx) => {
    activeCtx = ctx;
    stopSubagentTicker();
    const reason = (event as { reason?: string } | undefined)?.reason;
    if (!reason || reason === "quit") {
      unmount(ctx);
    }
    for (const unsub of unsubscribes.splice(0)) {
      try { unsub(); } catch { /* ignore */ }
    }
    resetSessionData();
  });
}
