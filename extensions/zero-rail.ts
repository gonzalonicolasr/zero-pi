// zero-pi — native right-hand sidebar rail for pi 1.9.1 fullscreen TUI.
//
// Wraps ViewportTUI's layoutRoot in an HStack via `tui.setLayoutRoot()` so the
// chat shrinks cleanly beside a 34-column live rail with zero terminal.write
// hacks and zero flicker. Automatically hides below 110 terminal columns or
// outside fullscreen mode, restores the original layout root on `/rail off` and
// `session_shutdown`, and uses the active pi theme colors.
//
// Attribution: inspired by gentle-pi's `lib/shell-sidebar*.ts` (MIT) and
// zero-pi's own `zero-activity-panel.ts` / `zero-hud.ts` state patterns.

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

export const DEFAULT_RAIL_WIDTH = 34;
export const MIN_TERMINAL_WIDTH = 110;
export const MAX_TOOLS = 6;
export const MAX_SUBAGENTS = 6;
export const RAIL_ROOT_MARKER = Symbol.for("gon.pi.zero-rail.root");

const CAPTURE_WIDGET_ID = "zero-rail-capture";

export const PHASES = ["clarify", "explore", "plan", "analyze", "build", "veredicto"] as const;
export type Phase = (typeof PHASES)[number];
export type PhaseState = "pending" | "active" | "done" | "error";
export type ToolState = "running" | "ok" | "error";
export type SubagentState = "running" | "stopping" | "done" | "error";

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
}

export interface SubagentItem {
  id: string;
  agent: string;
  status: SubagentState;
  startedAt: number;
  endedAt?: number;
  source?: "tool" | "bus";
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
  sddActive: boolean;
  phases: Record<Phase, PhaseState>;
  subagents: SubagentItem[];
  tools: ToolItem[];
}

export interface RailConfig {
  enabled: boolean;
  autoOffInHerdr: boolean;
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

export interface RegisterOptions {
  tuiRuntime?: PiTuiRuntime;
  configPath?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  readGitBranch?: (cwd: string | undefined) => Promise<string | undefined>;
  subagentTickMs?: number;
}

const DEFAULT_CONFIG: RailConfig = {
  enabled: true,
  autoOffInHerdr: false,
};

export function createRailState(): RailState {
  return {
    tokensIn: 0,
    tokensOut: 0,
    costUsd: 0,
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

export function readRailConfig(path: string = railConfigPath()): RailConfig {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    return {
      enabled: typeof raw?.enabled === "boolean" ? raw.enabled : DEFAULT_CONFIG.enabled,
      autoOffInHerdr: typeof raw?.autoOffInHerdr === "boolean" ? raw.autoOffInHerdr : DEFAULT_CONFIG.autoOffInHerdr,
    };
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
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(tmp, `${JSON.stringify({ enabled: config.enabled, autoOffInHerdr: config.autoOffInHerdr }, null, 2)}\n`, "utf8");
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
  // Keep running/stopping subagents first, then most recently finished.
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

/**
 * Replace a fresh `tool_execution_start` placeholder when `pi-subagents` emits
 * the real bus lifecycle event with its own run/child id, avoiding duplicates.
 */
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

function safeFg(theme: RailTheme | undefined, role: string, text: string): string {
  if (!theme || typeof theme.fg !== "function") return text;
  try {
    return theme.fg(role, text);
  } catch {
    return text;
  }
}

function safeBold(theme: RailTheme | undefined, text: string): string {
  if (!theme || typeof theme.bold !== "function") return text;
  try {
    return theme.bold(text);
  } catch {
    return text;
  }
}

function ctxBar(percent: number | undefined, slots: number, theme: RailTheme | undefined): string {
  if (percent == null || !Number.isFinite(percent) || slots <= 0) return "";
  const clamped = Math.max(0, Math.min(100, percent));
  const filled = Math.round((clamped / 100) * slots);
  const role = clamped < 50 ? "success" : clamped < 80 ? "warning" : "error";
  return `${safeFg(theme, role, "▓".repeat(filled))}${safeFg(theme, "dim", "░".repeat(Math.max(0, slots - filled)))}`;
}

function phaseGlyph(status: PhaseState, theme: RailTheme | undefined): string {
  switch (status) {
    case "active": return safeFg(theme, "accent", "▸");
    case "done": return safeFg(theme, "success", "✓");
    case "error": return safeFg(theme, "error", "✗");
    default: return safeFg(theme, "dim", "·");
  }
}

function subagentGlyph(status: SubagentState, theme: RailTheme | undefined): string {
  switch (status) {
    case "running": return safeFg(theme, "accent", "●");
    case "stopping": return safeFg(theme, "warning", "◐");
    case "done": return safeFg(theme, "success", "✓");
    case "error": return safeFg(theme, "error", "✗");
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

function toolGlyph(status: ToolState, theme: RailTheme | undefined): string {
  switch (status) {
    case "running": return safeFg(theme, "accent", "▸");
    case "ok": return safeFg(theme, "success", "✓");
    case "error": return safeFg(theme, "error", "✗");
  }
}

export interface RenderRailOptions {
  theme?: RailTheme;
  rows?: number;
  now?: number;
}

/**
 * Render the right-hand rail at exactly `width` columns per line.
 *
 * Each line starts with a 1-cell themed left divider `│ ` so the column reads
 * as a native sidebar beside pi's chat viewport. Never exceeds `width` cells or
 * `rows` height when `rows` is provided.
 */
export function renderRail(state: RailState, width: number, options: RenderRailOptions = {}): string[] {
  if (!Number.isFinite(width) || width <= 0) return [];
  const theme = options.theme;
  const now = options.now ?? Date.now();
  const safeWidth = Math.floor(width);

  if (safeWidth < 12) {
    const border = safeFg(theme, "borderMuted", "│");
    const line = padToWidth(`${border}${safeFg(theme, "accent", "Z")}`, safeWidth);
    return [line];
  }

  const sep = safeFg(theme, "borderMuted", "│");
  const innerWidth = safeWidth - 2; // "│ " prefix
  const line = (content: string): string => `${sep} ${padToWidth(content, innerWidth)}`;
  const blank = (): string => `${sep} ${" ".repeat(innerWidth)}`;
  const section = (title: string): string => {
    const label = safeFg(theme, "accent", title);
    const fillLen = Math.max(0, innerWidth - visibleWidth(title) - 1);
    const rule = fillLen > 0 ? ` ${safeFg(theme, "borderMuted", "─".repeat(fillLen))}` : "";
    return line(`${label}${rule}`);
  };
  const kv = (label: string, value: string): string => {
    const lbl = safeFg(theme, "muted", `${label} `);
    return line(`${lbl}${value}`);
  };

  const out: string[] = [];

  // Title header
  out.push(line(`${safeBold(theme, safeFg(theme, "accent", "ZERO"))} ${safeFg(theme, "muted", "rail")}`));
  out.push(line(safeFg(theme, "borderMuted", "─".repeat(innerWidth))));

  // Session block: model, thinking, context, cost
  out.push(section("SESIÓN"));
  const modelText = state.model
    ? safeFg(theme, "text", state.model)
    : safeFg(theme, "dim", "sin modelo");
  out.push(kv("mod  ", modelText));

  const thinkRole = state.thinkingLevel && state.thinkingLevel !== "off" ? "accent" : "dim";
  out.push(kv("think", safeFg(theme, thinkRole, state.thinkingLevel || "off")));

  if (state.ctxPercent != null && Number.isFinite(state.ctxPercent)) {
    const pct = Math.round(state.ctxPercent);
    const pctRole = pct < 50 ? "success" : pct < 80 ? "warning" : "error";
    const pctStr = safeFg(theme, pctRole, `${pct}%`);
    const tokStr = state.ctxTokens != null ? ` ${safeFg(theme, "dim", formatTokens(state.ctxTokens))}` : "";
    const barSlots = innerWidth >= 28 ? 8 : innerWidth >= 22 ? 5 : 0;
    const bar = barSlots > 0 ? ` ${ctxBar(pct, barSlots, theme)}` : "";
    out.push(kv("ctx  ", `${pctStr}${bar}${tokStr}`));
  } else {
    out.push(kv("ctx  ", safeFg(theme, "dim", "—")));
  }

  const costRole = state.costUsd > 0 ? "text" : "dim";
  const tokenPair = state.tokensIn > 0 || state.tokensOut > 0
    ? ` ${safeFg(theme, "dim", `↑${formatTokens(state.tokensIn)} ↓${formatTokens(state.tokensOut)}`)}`
    : "";
  out.push(kv("cost ", `${safeFg(theme, costRole, formatUsd(state.costUsd))}${tokenPair}`));

  // Git block
  out.push(blank());
  out.push(section("GIT"));
  const branchText = state.branch
    ? `${safeFg(theme, "success", "⎇")} ${safeFg(theme, "text", state.branch)}`
    : safeFg(theme, "dim", "sin rama");
  out.push(line(branchText));

  // Forge phases block (only when a /forge run is active)
  if (state.sddActive) {
    out.push(blank());
    out.push(section("FORGE"));
    if (innerWidth >= 26) {
      const colW = Math.floor((innerWidth - 1) / 2);
      for (let i = 0; i < PHASES.length; i += 2) {
        const leftPhase = PHASES[i];
        const rightPhase = PHASES[i + 1];
        const formatPhase = (p: Phase): string => {
          const st = state.phases[p];
          const textRole = st === "active" ? "accent" : st === "done" ? "text" : st === "error" ? "error" : "dim";
          return `${phaseGlyph(st, theme)} ${safeFg(theme, textRole, p)}`;
        };
        const leftCell = padToWidth(formatPhase(leftPhase), colW);
        const rightCell = rightPhase ? formatPhase(rightPhase) : "";
        out.push(line(`${leftCell} ${rightCell}`));
      }
    } else {
      for (const p of PHASES) {
        const st = state.phases[p];
        const textRole = st === "active" ? "accent" : st === "done" ? "text" : st === "error" ? "error" : "dim";
        out.push(line(`${phaseGlyph(st, theme)} ${safeFg(theme, textRole, p)}`));
      }
    }
  }

  // Subagents block
  out.push(blank());
  const runningCount = state.subagents.filter((s) => s.status === "running" || s.status === "stopping").length;
  out.push(section(runningCount > 0 ? `SUBAGENTES (${runningCount})` : "SUBAGENTES"));
  if (state.subagents.length === 0) {
    out.push(line(safeFg(theme, "dim", "· ninguno")));
  } else {
    for (const sub of state.subagents) {
      const endTs = sub.endedAt ?? now;
      const dur = formatDuration(Math.max(0, endTs - sub.startedAt));
      const tag = subagentStatusTag(sub.status);
      const rightMeta = `${safeFg(theme, "dim", tag)} ${safeFg(theme, "muted", dur)}`;
      const metaWidth = visibleWidth(rightMeta);
      const nameBudget = Math.max(4, innerWidth - metaWidth - 3);
      const nameRole = sub.status === "running" ? "toolTitle" : sub.status === "error" ? "error" : "muted";
      const leftPart = `${subagentGlyph(sub.status, theme)} ${safeFg(theme, nameRole, truncateToWidth(sub.agent, nameBudget))}`;
      const gap = Math.max(1, innerWidth - visibleWidth(leftPart) - metaWidth);
      out.push(line(`${leftPart}${" ".repeat(gap)}${rightMeta}`));
    }
  }

  // Recent tools block
  out.push(blank());
  out.push(section("TOOLS"));
  if (state.tools.length === 0) {
    out.push(line(safeFg(theme, "dim", "· sin tools")));
  } else {
    for (const tool of state.tools) {
      const labelRole = tool.state === "running" ? "toolTitle" : tool.state === "error" ? "error" : "muted";
      out.push(line(`${toolGlyph(tool.state, theme)} ${safeFg(theme, labelRole, tool.label)}`));
    }
  }

  // Fill or clamp to terminal rows so the left rail border runs cleanly to the bottom.
  const targetRows = options.rows;
  if (typeof targetRows === "number" && Number.isFinite(targetRows) && targetRows > 0) {
    const maxRows = Math.floor(targetRows);
    if (out.length > maxRows) {
      return out.slice(0, maxRows);
    }
    while (out.length < maxRows) {
      out.push(blank());
    }
  }

  return out;
}

async function defaultReadGitBranch(cwdHint: string | undefined): Promise<string | undefined> {
  const cwd = cwdHint || process.cwd();
  if (!cwd) return undefined;
  try {
    const { stdout } = await execAsync("git rev-parse --abbrev-ref HEAD", {
      cwd,
      timeout: 1500,
      windowsHide: true,
    });
    return stdout.trim() || undefined;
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

export default function register(pi?: PiAPI, options: RegisterOptions = {}): void {
  if (!pi || typeof pi.on !== "function") return;

  const env = options.env ?? process.env;
  const configPath = options.configPath ?? railConfigPath(env);
  const now = options.now ?? (() => Date.now());
  const readGitBranch = options.readGitBranch ?? defaultReadGitBranch;
  const subagentTickMs = typeof options.subagentTickMs === "number" && options.subagentTickMs > 0 ? options.subagentTickMs : 1000;

  const state = createRailState();
  const usageTracker = createUsageTracker();
  let config: RailConfig = readRailConfig(configPath);
  let enabled = resolveInitialEnabled(config, env);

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

  const sidebarComponent: ComponentLike = {
    render(width: number): readonly string[] {
      const rows = capturedTui?.terminal?.rows;
      const currentNow = now();
      const secBucket = hasRunningSubagent(state) ? Math.floor(currentNow / 1000) : undefined;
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
    if (!mounted || !enabled || !hasRunningSubagent(state)) {
      stopSubagentTicker();
      return;
    }
    if (subagentTimer !== undefined) return;
    subagentTimer = setInterval(() => {
      if (!mounted || !enabled || !hasRunningSubagent(state)) {
        stopSubagentTicker();
        return;
      }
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
        // Another extension wrapped our HStack; hide our column via `visible`
        // without replacing the outer wrapper.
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
    void readGitBranch(cwd)
      .then((branch) => {
        if (branch !== state.branch) {
          state.branch = branch;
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
    state.subagents = [];
    state.tools = [];
    resetPhases(state);
  };

  // Subscribe to pi-subagents lifecycle events on pi.events when available.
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
    description: "Prende o apaga la barra lateral derecha (/rail on|off|toggle|herdr on|off).",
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
            ? "ZERO rail activada (se oculta automáticamente con menos de 110 cols)."
            : "Preferencia guardada (on), pero ZERO rail requiere modo fullscreen.",
          ok ? "info" : "warning",
        );
        return;
      }

      if (sub === "off") {
        enabled = false;
        config = { ...config, enabled: false };
        unmount(ctx);
        persistWithNotice(ctx, "ZERO rail desactivada.");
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
            ok ? "ZERO rail activada." : "ZERO rail guardada como activa (requiere fullscreen).",
            ok ? "info" : "warning",
          );
        } else {
          unmount(ctx);
          persistWithNotice(ctx, "ZERO rail desactivada.");
        }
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
          persistWithNotice(ctx, "Auto-apagado en Herdr activado; ZERO rail ocultada en esta sesión.");
        } else if (!flag && env.HERDR_PANE_ID && config.enabled && !enabled) {
          enabled = true;
          syncMetrics(ctx);
          const ok = await mount(ctx);
          requestRepaint();
          persistWithNotice(
            ctx,
            ok ? "Auto-apagado en Herdr desactivado; ZERO rail activada." : "Auto-apagado en Herdr: off (requiere fullscreen).",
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
        `ZERO rail: ${enabled ? "on" : "off"}${narrowNote}${modeNote} · herdr auto-off: ${config.autoOffInHerdr ? "on" : "off"}\nUso: /rail on|off|toggle|herdr on|off`,
        "info",
      );
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    activeCtx = ctx;
    config = readRailConfig(configPath);
    enabled = resolveInitialEnabled(config, env);
    resetSessionData();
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
    });
    requestRepaint();
  });

  pi.on("tool_execution_end", (event, ctx) => {
    activeCtx = ctx;
    const e = event as { toolCallId?: string; toolName?: string; isError?: boolean };
    const id = e.toolCallId ?? "";
    const failed = Boolean(e.isError);

    const idx = state.tools.findIndex((tool) => tool.id === id);
    if (idx >= 0) state.tools[idx].state = failed ? "error" : "ok";

    if (e.toolName === "subagent") {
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

    if (e.toolName === "bash" || e.toolName === "edit" || e.toolName === "write" || e.toolName === "subagent") {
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
    // Restore original layout on final quit (or unknown reason); keep the
    // marked HStack across reload/new/resume/fork so the next session_start
    // replaces it in one step without flashing full-width.
    if (!reason || reason === "quit") {
      unmount(ctx);
    }
    for (const unsub of unsubscribes.splice(0)) {
      try { unsub(); } catch { /* ignore */ }
    }
    resetSessionData();
  });
}
