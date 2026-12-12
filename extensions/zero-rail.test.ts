import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, lstatSync, mkdtempSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import register, {
  BATTERY_ALERT_AT,
  DEFAULT_RAIL_WIDTH,
  MIN_TERMINAL_WIDTH,
  NERV_THEMES,
  RAIL_ROOT_MARKER,
  applySubagentBusEvent,
  createRailState,
  createUsageTracker,
  effortLevelIndex,
  finishActivePhase,
  formatDuration,
  formatTokens,
  formatUsd,
  isForgeInput,
  markPhaseActive,
  parseGitPorcelainStatus,
  phaseFromSubagentArgs,
  readRailConfig,
  renderRail,
  resolveInitialEnabled,
  resolveNervTheme,
  shortModel,
  subagentNameFromArgs,
  toolLabel,
  upsertSubagent,
  upsertTool,
  writeRailConfig,
  type ComponentLike,
  type HStackEntry,
  type PiTuiRuntime,
  type RailTheme,
  type ViewportTUILike,
} from "./zero-rail.ts";
import { stripAnsi, visibleWidth } from "./zero-tui-layout.ts";

class FakeHStack implements ComponentLike {
  entries: HStackEntry[];
  constructor(entries: HStackEntry[]) {
    this.entries = entries;
  }
  render(width: number): readonly string[] {
    return this.entries.flatMap((entry) => entry.component.render(width));
  }
  invalidate(): void {
    for (const entry of this.entries) entry.component.invalidate();
  }
}

interface FakeHarness {
  handlers: Map<string, (event: unknown, ctx: unknown) => Promise<void> | void>;
  commands: Map<string, (args: string, ctx: unknown) => Promise<void> | void>;
  busListeners: Map<string, Array<(data: unknown) => void>>;
  emitBus: (event: string, data: unknown) => void;
  originalRoot: ComponentLike;
  tui: ViewportTUILike & { isViewport: boolean; renderRequests: number; layoutHistory: Array<ComponentLike | undefined> };
  notifications: Array<{ message: string; level?: string }>;
  widgets: Map<string, unknown>;
  themeCalls: Array<{ role: string; text: string }>;
  ctx: {
    mode: string;
    cwd: string;
    model: { id: string; provider: string; contextWindow: number };
    thinkingLevel: string;
    sessionManager: { getEntries: () => unknown[]; getSessionId: () => string };
    getContextUsage: () => { tokens: number; contextWindow: number };
    ui: {
      theme: RailTheme;
      setWidget: (key: string, content: unknown) => void;
      notify: (message: string, level?: string) => void;
    };
  };
  runtime: PiTuiRuntime;
  configPath: string;
  cleanup: () => void;
  advanceClock: (ms: number) => void;
  setEntries: (entries: unknown[]) => void;
  setBranch: (branch: string | undefined) => void;
  swapTui: (next: ViewportTUILike & { isViewport: boolean; renderRequests: number; layoutHistory: Array<ComponentLike | undefined> }) => void;
}

function createHarness(opts: {
  isViewport?: boolean;
  columns?: number;
  rows?: number;
  mode?: string;
  env?: NodeJS.ProcessEnv;
  branch?: string;
} = {}): FakeHarness {
  const dir = mkdtempSync(join(tmpdir(), "zero-rail-test-"));
  const configPath = join(dir, "zero-rail.json");
  let clock = 1_000_000;
  let entries: unknown[] = [];
  let branch: string | undefined = opts.branch ?? "orq/pi-barra-derecha";

  const originalRoot: ComponentLike = {
    render: (w) => [`root:${w}`],
    invalidate() {},
  };

  let currentTui = {
    isViewport: opts.isViewport ?? true,
    layoutRoot: originalRoot as ComponentLike | undefined,
    terminal: { columns: opts.columns ?? 140, rows: opts.rows ?? 32 },
    renderRequests: 0,
    layoutHistory: [] as Array<ComponentLike | undefined>,
    setLayoutRoot(component: ComponentLike | undefined) {
      this.layoutRoot = component;
      this.layoutHistory.push(component);
    },
    requestRender() {
      this.renderRequests += 1;
    },
  };

  const runtime: PiTuiRuntime = {
    HStack: FakeHStack as unknown as PiTuiRuntime["HStack"],
    isViewportTUI: (candidate): candidate is ViewportTUILike =>
      Boolean(candidate && (candidate as { isViewport?: boolean }).isViewport === true),
  };

  const handlers = new Map<string, (event: unknown, ctx: unknown) => Promise<void> | void>();
  const commands = new Map<string, (args: string, ctx: unknown) => Promise<void> | void>();
  const busListeners = new Map<string, Array<(data: unknown) => void>>();
  const notifications: Array<{ message: string; level?: string }> = [];
  const widgets = new Map<string, unknown>();
  const themeCalls: Array<{ role: string; text: string }> = [];

  const theme: RailTheme = {
    fg(role, text) {
      themeCalls.push({ role, text });
      return `\x1b[36m${text}\x1b[0m`;
    },
    bold(text) {
      return `\x1b[1m${text}\x1b[0m`;
    },
  };

  const ctx = {
    mode: opts.mode ?? "tui",
    cwd: dir,
    model: { id: "anthropic/claude-opus-4-7", provider: "anthropic", contextWindow: 200_000 },
    thinkingLevel: "high",
    sessionManager: {
      getEntries: () => entries,
      getSessionId: () => "sess-1",
    },
    getContextUsage: () => ({ tokens: 50_000, contextWindow: 200_000 }),
    ui: {
      theme,
      setWidget(key: string, content: unknown) {
        if (content === undefined) {
          widgets.delete(key);
          return;
        }
        widgets.set(key, content);
        if (typeof content === "function") {
          (content as (t: unknown, th: RailTheme) => ComponentLike)(currentTui, theme);
        }
      },
      notify(message: string, level?: string) {
        notifications.push({ message, level });
      },
    },
  };

  const pi = {
    on(event: string, handler: (event: unknown, ctx: unknown) => Promise<void> | void) {
      handlers.set(event, handler);
    },
    registerCommand(name: string, def: { description: string; handler: (args: string, ctx: unknown) => Promise<void> | void }) {
      commands.set(name, def.handler);
    },
    getThinkingLevel() {
      return ctx.thinkingLevel;
    },
    events: {
      on(event: string, handler: (data: unknown) => void) {
        const list = busListeners.get(event) ?? [];
        list.push(handler);
        busListeners.set(event, list);
        return () => {
          const cur = busListeners.get(event);
          if (!cur) return;
          const idx = cur.indexOf(handler);
          if (idx >= 0) cur.splice(idx, 1);
        };
      },
    },
  };

  register(pi as never, {
    tuiRuntime: runtime,
    configPath,
    env: opts.env ?? {},
    now: () => clock,
    readGitBranch: async () => branch,
  });

  return {
    handlers,
    commands,
    busListeners,
    emitBus(event: string, data: unknown) {
      for (const fn of busListeners.get(event) ?? []) fn(data);
    },
    originalRoot,
    get tui() {
      return currentTui;
    },
    notifications,
    widgets,
    themeCalls,
    ctx,
    runtime,
    configPath,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
    advanceClock: (ms: number) => {
      clock += ms;
    },
    setEntries: (next: unknown[]) => {
      entries = next;
    },
    setBranch: (next: string | undefined) => {
      branch = next;
    },
    swapTui: (next) => {
      currentTui = next;
    },
  };
}

// ---------------------------------------------------------------------------
// Formatting & pure helpers
// ---------------------------------------------------------------------------

test("format helpers format tokens, usd, duration, and short model ids", () => {
  assert.equal(formatTokens(420), "420");
  assert.equal(formatTokens(12_400), "12.4K");
  assert.equal(formatTokens(1_500_000), "1.5M");
  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(0.0042), "$0.0042");
  assert.equal(formatUsd(0.245), "$0.245");
  assert.equal(formatUsd(12.345), "$12.35");
  assert.equal(formatDuration(4500), "4s");
  assert.equal(formatDuration(65_000), "1m5s");
  assert.equal(formatDuration(3_660_000), "1h1m");
  assert.equal(shortModel("anthropic/claude-opus-4-7"), "claude-opus-4-7");
  assert.equal(shortModel("gemini-4-neon"), "gemini-4-neon");
});

test("isForgeInput and phaseFromSubagentArgs parse SDD signals and agent layouts", () => {
  assert.equal(isForgeInput("/forge barra derecha"), true);
  assert.equal(isForgeInput("hacelo con sdd"), true);
  assert.equal(isForgeInput("explicame este archivo"), false);

  assert.equal(phaseFromSubagentArgs({ agent: "zero-explore" }), "explore");
  assert.equal(phaseFromSubagentArgs({ agent: "pkg.zero-veredicto" }), "veredicto");
  assert.equal(phaseFromSubagentArgs({ chain: [{ agent: "zero-plan" }] }), "plan");
  assert.equal(phaseFromSubagentArgs({ tasks: [{ parallel: [{ agent: "zero-build" }] }] }), "build");
  assert.equal(phaseFromSubagentArgs({ workflow: ".sdd/foo/workflows/analyze-1.js" }), "analyze");
  assert.equal(phaseFromSubagentArgs({ agent: "worker" }), undefined);

  assert.equal(subagentNameFromArgs({ agent: "zero-build" }), "zero-build");
  assert.equal(subagentNameFromArgs({ tasks: [{ agent: "a" }, { agent: "b" }] }), "a+1");
  assert.equal(subagentNameFromArgs({ workflow: "/tmp/explore-step.js" }), "explore-step");
});

test("toolLabel formats bash, read, edit, subagent, and mcp tool calls", () => {
  assert.equal(toolLabel("bash", { command: "npm test -- --watch" }), "bash npm test");
  assert.equal(toolLabel("read", { path: "/repo/extensions/zero-rail.ts" }), "read zero-rail.ts");
  assert.equal(toolLabel("edit", { path: "/repo/package.json" }), "edit package.json");
  assert.equal(toolLabel("subagent", { agent: "zero-plan" }), "subagent zero-plan");
  assert.equal(toolLabel("mcp__cortex__memoria_search", {}), "cortex:memoria_search");
});

test("createUsageTracker sums assistant, usage, compaction, and branch_summary entries incrementally", () => {
  const tracker = createUsageTracker();
  const entries: unknown[] = [
    { type: "message", message: { role: "user" } },
    { type: "message", message: { role: "assistant", usage: { input: 1000, output: 200, cost: { total: 0.015 } } } },
    { type: "usage", usage: { input: 500, output: 0, cost: { total: 0.005 } } },
    { type: "compaction", usage: { input: 300, output: 100, cost: 0.002 } },
  ];
  const sm = { getEntries: () => entries, getSessionId: () => "s1" };
  const first = tracker.usage(sm as never);
  assert.equal(first.input, 1800);
  assert.equal(first.output, 300);
  assert.equal(first.costUsd, 0.022);

  entries.push({ type: "branch_summary", usage: { input: 200, output: 50, cost: { input: 0.001, output: 0.002 } } });
  const second = tracker.usage(sm as never);
  assert.equal(second.input, 2000);
  assert.equal(second.output, 350);
  assert.equal(second.costUsd, 0.025);
});

// ---------------------------------------------------------------------------
// Rendering across widths, heights, themes, and state
// ---------------------------------------------------------------------------

test("renderRail fits every width cleanly and draws a continuous left border", () => {
  const state = createRailState();
  state.model = "claude-opus-4-7-very-long-identifier";
  state.thinkingLevel = "high";
  state.ctxTokens = 64_200;
  state.ctxWindow = 200_000;
  state.ctxPercent = 32.1;
  state.tokensIn = 128_000;
  state.tokensOut = 9_400;
  state.costUsd = 0.42;
  state.branch = "feat/barra-lateral-muy-larga";
  markPhaseActive(state, "build");
  upsertSubagent(state, { id: "s1", agent: "zero-build", status: "running", startedAt: 10_000 });
  upsertSubagent(state, { id: "s2", agent: "zero-explore", status: "done", startedAt: 2_000, endedAt: 8_000 });
  upsertTool(state, { id: "t1", name: "bash", label: "bash npm test -- --grep rail", state: "running" });
  upsertTool(state, { id: "t2", name: "read", label: "read zero-rail.ts", state: "ok" });

  const theme: RailTheme = {
    fg: (_role, text) => `\x1b[35m${text}\x1b[0m`,
    bold: (text) => `\x1b[1m${text}\x1b[0m`,
  };

  for (const width of [20, 26, 30, DEFAULT_RAIL_WIDTH, 42]) {
    const lines = renderRail(state, width, { theme, rows: 36, now: 22_000 });
    assert.equal(lines.length, 36, `altura fija para width=${width}`);
    for (const line of lines) {
      assert.equal(visibleWidth(line), width, `width=${width}: línea midió ${visibleWidth(line)}`);
      assert.ok(stripAnsi(line).startsWith("│"), `falta divisor izquierdo: ${JSON.stringify(stripAnsi(line))}`);
    }
  }

  const plain = stripAnsi(renderRail(state, DEFAULT_RAIL_WIDTH, { theme, now: 22_000 }).join("\n"));
  assert.match(plain, /NERV/);
  assert.match(plain, /ネルフ/);
  assert.match(plain, /MELCHIOR·1/);
  assert.match(plain, /BALTHASAR·2/);
  assert.match(plain, /CASPER·3/);
  assert.match(plain, /SINCRONIZACIÓN/);
  assert.match(plain, /PILOT/);
  assert.match(plain, /SYNC/);
  assert.match(plain, /HIGH/);
  assert.match(plain, /32%/);
  assert.match(plain, /\$0\.42/);
  assert.match(plain, /ENTRY PLUG · FORGE/);
  assert.match(plain, /▸ BUILD/);
  assert.match(plain, /TAREAS · 1 corriendo/);
  assert.match(plain, /zero-build/);
  assert.match(plain, /12s/);
  assert.match(plain, /ACTIVIDAD/);
  assert.match(plain, /read zero-rail\.ts/);
  assert.match(plain, /GIT/);
  assert.match(plain, /EFFORT/);
});

test("renderRail omits ENTRY PLUG block when inactive and degrades safely on tiny widths and short heights", () => {
  const state = createRailState();
  state.model = "gemini-4-neon";
  const plain = stripAnsi(renderRail(state, DEFAULT_RAIL_WIDTH).join("\n"));
  assert.doesNotMatch(plain, /ENTRY PLUG/);
  assert.match(plain, /gemini-4-neon/);
  assert.match(plain, /esperando tu próxima orden/);
  assert.match(plain, /cambios verificados/);

  for (const width of [0, 1, 4, 10]) {
    const lines = renderRail(state, width);
    for (const line of lines) {
      assert.ok(visibleWidth(line) <= Math.max(0, width));
    }
  }

  const shortLines = renderRail(state, DEFAULT_RAIL_WIDTH, { rows: 6 });
  assert.equal(shortLines.length, 6);
});

// ---------------------------------------------------------------------------
// Config persistence & Herdr option
// ---------------------------------------------------------------------------

test("config read/write persists preferences and resolveInitialEnabled honors env and Herdr option", () => {
  const dir = mkdtempSync(join(tmpdir(), "zero-rail-cfg-"));
  const path = join(dir, "zero-rail.json");
  try {
    assert.deepEqual(readRailConfig(path), { enabled: true, autoOffInHerdr: false });
    assert.equal(writeRailConfig({ enabled: false, autoOffInHerdr: true }, path), true);
    assert.deepEqual(readRailConfig(path), { enabled: false, autoOffInHerdr: true });

    assert.equal(resolveInitialEnabled({ enabled: true, autoOffInHerdr: false }, {}), true);
    assert.equal(resolveInitialEnabled({ enabled: false, autoOffInHerdr: false }, {}), false);
    assert.equal(resolveInitialEnabled({ enabled: false, autoOffInHerdr: false }, { ZERO_RAIL: "on" }), true);
    assert.equal(resolveInitialEnabled({ enabled: true, autoOffInHerdr: false }, { ZERO_RAIL: "off" }), false);
    assert.equal(
      resolveInitialEnabled({ enabled: true, autoOffInHerdr: true }, { HERDR_PANE_ID: "p123" }),
      false,
      "apaga en Herdr cuando autoOffInHerdr está activo",
    );
    assert.equal(
      resolveInitialEnabled({ enabled: true, autoOffInHerdr: false }, { HERDR_PANE_ID: "p123" }),
      true,
      "no apaga en Herdr si la opción está desactivada",
    );
    assert.equal(
      resolveInitialEnabled({ enabled: true, autoOffInHerdr: false }, { HERDR_PANE_ID: "p123", ZERO_RAIL_HERDR_AUTO_OFF: "1" }),
      false,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Lifecycle: mount in HStack, narrow auto-hide, non-fullscreen, restore, reload
// ---------------------------------------------------------------------------

test("session_start wraps layoutRoot in HStack, hides below 110 cols, and restores on /rail off and shutdown", async () => {
  const h = createHarness({ isViewport: true, columns: 140, rows: 28 });
  try {
    await h.handlers.get("session_start")!({}, h.ctx);

    // Temporary capture widget must be removed immediately.
    assert.equal(h.widgets.size, 0, "no deja ningún widget fantasma");

    // layoutRoot is now our marked HStack wrapping originalRoot + sidebar.
    const wrapper = h.tui.layoutRoot as unknown as FakeHStack & Record<symbol, { originalRoot: ComponentLike }>;
    assert.ok(wrapper instanceof FakeHStack);
    assert.equal(wrapper[RAIL_ROOT_MARKER]?.originalRoot, h.originalRoot);
    assert.equal(wrapper.entries.length, 2);
    assert.equal(wrapper.entries[0].component, h.originalRoot);
    assert.equal(wrapper.entries[1].basis, DEFAULT_RAIL_WIDTH);

    // Responsive visibility gate: hidden below MIN_TERMINAL_WIDTH, visible at/above it.
    const visibleFn = wrapper.entries[1].visible!;
    assert.equal(visibleFn({ width: MIN_TERMINAL_WIDTH - 1, height: 30 }), false);
    assert.equal(visibleFn({ width: 80, height: 30 }), false);
    assert.equal(visibleFn({ width: MIN_TERMINAL_WIDTH, height: 30 }), true);
    assert.equal(visibleFn({ width: 160, height: 30 }), true);

    // Sidebar renders with pi theme and caches identical frames.
    const sidebar = wrapper.entries[1].component;
    const frame1 = sidebar.render(DEFAULT_RAIL_WIDTH);
    const frame2 = sidebar.render(DEFAULT_RAIL_WIDTH);
    assert.equal(frame1, frame2, "reusa el frame mientras no cambia nada");
    assert.ok(h.themeCalls.length > 0, "usa colores del tema de pi");

    // Theme invalidation clears cache and forces fresh render.
    sidebar.invalidate();
    const frame3 = sidebar.render(DEFAULT_RAIL_WIDTH);
    assert.notEqual(frame3, frame1);

    // /rail off restores originalRoot and persists enabled=false.
    await h.commands.get("rail")!("off", h.ctx);
    assert.equal(h.tui.layoutRoot, h.originalRoot);
    assert.equal(JSON.parse(readFileSync(h.configPath, "utf8")).enabled, false);

    // /rail on re-mounts and persists enabled=true.
    await h.commands.get("rail")!("on", h.ctx);
    assert.ok(h.tui.layoutRoot instanceof FakeHStack);
    assert.equal(JSON.parse(readFileSync(h.configPath, "utf8")).enabled, true);

    // session_shutdown restores originalRoot cleanly.
    await h.handlers.get("session_shutdown")!({}, h.ctx);
    assert.equal(h.tui.layoutRoot, h.originalRoot);
  } finally {
    h.cleanup();
  }
});

test("does not mount when not fullscreen (!isViewportTUI) or outside tui mode", async () => {
  const nonFullscreen = createHarness({ isViewport: false });
  try {
    await nonFullscreen.handlers.get("session_start")!({}, nonFullscreen.ctx);
    assert.equal(nonFullscreen.tui.layoutRoot, nonFullscreen.originalRoot);
    assert.equal(nonFullscreen.tui.layoutHistory.length, 0);
  } finally {
    nonFullscreen.cleanup();
  }

  const rpcMode = createHarness({ isViewport: true, mode: "rpc" });
  try {
    await rpcMode.handlers.get("session_start")!({}, rpcMode.ctx);
    assert.equal(rpcMode.tui.layoutRoot, rpcMode.originalRoot);
    assert.equal(rpcMode.tui.layoutHistory.length, 0);
  } finally {
    rpcMode.cleanup();
  }
});

test("reloading extension unwraps existing zero-rail HStack instead of nesting", async () => {
  const h = createHarness({ isViewport: true });
  try {
    await h.handlers.get("session_start")!({}, h.ctx);
    const firstWrapper = h.tui.layoutRoot as unknown as FakeHStack;
    assert.ok(firstWrapper instanceof FakeHStack);

    // Simulate a second registration (like /reload) seeing the already-wrapped tui.layoutRoot.
    const reloadHandlers = new Map<string, (e: unknown, c: unknown) => Promise<void> | void>();
    register(
      {
        on: (ev, fn) => { reloadHandlers.set(ev, fn as never); },
      },
      {
        tuiRuntime: h.runtime,
        configPath: h.configPath,
        env: {},
        readGitBranch: async () => "main",
      },
    );
    await reloadHandlers.get("session_start")!({}, h.ctx);

    const secondWrapper = h.tui.layoutRoot as unknown as FakeHStack;
    assert.ok(secondWrapper instanceof FakeHStack);
    assert.equal(secondWrapper.entries[0].component, h.originalRoot, "no anida dos HStack");

    await reloadHandlers.get("session_shutdown")!({}, h.ctx);
    assert.equal(h.tui.layoutRoot, h.originalRoot);
  } finally {
    h.cleanup();
  }
});

test("events update model, thinking, usage, forge phases, subagents, tools, and git branch", async () => {
  const h = createHarness({ isViewport: true, columns: 150, rows: 42, branch: "feat/rail" });
  try {
    await h.handlers.get("session_start")!({}, h.ctx);
    // Let async git branch resolve.
    await new Promise((r) => setImmediate(r));

    const wrapper = h.tui.layoutRoot as unknown as FakeHStack;
    const sidebar = wrapper.entries[1].component;

    // Model + thinking + message usage update.
    h.ctx.model = { id: "google/gemini-4-neon", provider: "google-ai-ultra", contextWindow: 1_000_000 };
    h.handlers.get("model_select")!({}, h.ctx);
    h.ctx.thinkingLevel = "medium";
    h.handlers.get("thinking_level_select")!({ level: "medium" }, h.ctx);
    h.setEntries([
      { type: "message", message: { role: "assistant", usage: { input: 25_000, output: 1_500, cost: { total: 0.12 } } } },
    ]);
    h.handlers.get("message_end")!({}, h.ctx);

    // /forge input + async subagent lifecycle (tool launch + bus started + tool end + bus complete).
    h.handlers.get("input")!({ text: "/forge barra lateral" }, h.ctx);
    h.handlers.get("tool_execution_start")!(
      { toolCallId: "tc-1", toolName: "subagent", args: { agent: "zero-build" } },
      h.ctx,
    );
    h.advanceClock(500);
    h.emitBus("subagent:async-started", { id: "run-99", agent: "zero-build" });
    h.handlers.get("tool_execution_end")!(
      { toolCallId: "tc-1", toolName: "subagent", isError: false },
      h.ctx,
    );
    h.advanceClock(9_500);

    // While async subagent is still running, phase stays active and subagent is NOT duplicated.
    const duringText = stripAnsi(sidebar.render(DEFAULT_RAIL_WIDTH).join("\n"));
    assert.match(duringText, /gemini-4-neon/);
    assert.match(duringText, /MEDIUM/);
    assert.match(duringText, /\$0\.12/);
    assert.match(duringText, /feat\/rail/);
    assert.match(duringText, /ENTRY PLUG · FORGE/);
    assert.match(duringText, /▸ BUILD/);
    assert.match(duringText, /TAREAS · 1 corriendo/);
    assert.match(duringText, /zero-build.*run 10s/);

    // Complete async subagent via bus.
    h.advanceClock(5_000);
    h.emitBus("subagent:async-complete", { runId: "run-99", agent: "zero-build", status: "completed" });
    const afterText = stripAnsi(sidebar.render(DEFAULT_RAIL_WIDTH).join("\n"));
    assert.match(afterText, /✓ BUILD/);
    assert.match(afterText, /zero-build.*ok 15s/);
  } finally {
    h.cleanup();
  }
});

test("narrow terminal suppresses requestRender calls while hidden", async () => {
  const h = createHarness({ isViewport: true, columns: 90, rows: 24 });
  try {
    await h.handlers.get("session_start")!({}, h.ctx);
    const before = h.tui.renderRequests;
    h.handlers.get("tool_execution_start")!(
      { toolCallId: "t1", toolName: "read", args: { path: "README.md" } },
      h.ctx,
    );
    assert.equal(h.tui.renderRequests, before, "no pide repintar mientras está oculta por ancho");
  } finally {
    h.cleanup();
  }
});

test("applySubagentBusEvent handles child-status and task:subagent:lifecycle events", () => {
  const state = createRailState();
  assert.equal(
    applySubagentBusEvent(state, "task:subagent:lifecycle", { id: "fg-1", status: "started", agent: "zero-explore" }, 1000),
    true,
  );
  assert.equal(state.phases.explore, "active");
  assert.equal(state.subagents[0].status, "running");

  assert.equal(
    applySubagentBusEvent(state, "task:subagent:lifecycle", { id: "fg-1", status: "failed", agent: "zero-explore" }, 6000),
    true,
  );
  assert.equal(state.phases.explore, "error");
  assert.equal(state.subagents[0].status, "error");
  assert.equal(state.subagents[0].endedAt, 6000);

  assert.equal(
    applySubagentBusEvent(state, "subagent:child-status", { childId: "c1", status: "started", agent: "worker", ts: 7000 }, 7000),
    true,
  );
  assert.equal(
    applySubagentBusEvent(state, "subagent:child-status", { childId: "c1", status: "stopping", agent: "worker" }, 9000),
    true,
  );
  assert.equal(state.subagents.find((s) => s.id === "c1")?.status, "stopping");
});

test("/rail herdr on persists autoOffInHerdr and immediately hides rail when HERDR_PANE_ID is set", async () => {
  const h = createHarness({ isViewport: true, env: { HERDR_PANE_ID: "p-herdr-1" } });
  try {
    await h.handlers.get("session_start")!({}, h.ctx);
    assert.ok(h.tui.layoutRoot instanceof FakeHStack);

    await h.commands.get("rail")!("herdr on", h.ctx);
    assert.equal(h.tui.layoutRoot, h.originalRoot);
    assert.equal(JSON.parse(readFileSync(h.configPath, "utf8")).autoOffInHerdr, true);
  } finally {
    h.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Review fixes: M1, M2, m1, m2, m3, m4
// ---------------------------------------------------------------------------

test("M1: running subagent duration advances across renders and ticks every 1s only while active", async () => {
  const h = createHarness({ isViewport: true, columns: 140, rows: 28 });
  try {
    await h.handlers.get("session_start")!({}, h.ctx);
    const wrapper = h.tui.layoutRoot as unknown as FakeHStack;
    const sidebar = wrapper.entries[1].component;

    h.handlers.get("tool_execution_start")!(
      { toolCallId: "sub-1", toolName: "subagent", args: { agent: "worker" } },
      h.ctx,
    );
    const at0 = stripAnsi(sidebar.render(DEFAULT_RAIL_WIDTH).join("\n"));
    assert.match(at0, /worker\s+run 0s/);

    // Advance clock without emitting any new events — cache must refresh by second bucket.
    h.advanceClock(125_000);
    const at125 = stripAnsi(sidebar.render(DEFAULT_RAIL_WIDTH).join("\n"));
    assert.match(at125, /worker\s+run 2m5s/);

    // Finish subagent: duration freezes at endedAt and stops ticking.
    h.handlers.get("tool_execution_end")!(
      { toolCallId: "sub-1", toolName: "subagent", isError: false },
      h.ctx,
    );
    h.advanceClock(60_000);
    const afterDone = stripAnsi(sidebar.render(DEFAULT_RAIL_WIDTH).join("\n"));
    assert.match(afterDone, /worker\s+ok 2m5s/);
  } finally {
    await h.handlers.get("session_shutdown")!({ reason: "quit" }, h.ctx);
    h.cleanup();
  }
});

test("M1: 1s ticker requests repaints only while a subagent is running and stops when idle", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zero-rail-tick-"));
  const configPath = join(dir, "zero-rail.json");
  let clock = 5_000;
  const originalRoot: ComponentLike = { render: () => ["root"], invalidate() {} };
  const tui = {
    isViewport: true,
    layoutRoot: originalRoot as ComponentLike | undefined,
    terminal: { columns: 140, rows: 28 },
    renderRequests: 0,
    setLayoutRoot(c: ComponentLike | undefined) { this.layoutRoot = c; },
    requestRender() { this.renderRequests += 1; },
  };
  const runtime: PiTuiRuntime = {
    HStack: FakeHStack as unknown as PiTuiRuntime["HStack"],
    isViewportTUI: (c): c is ViewportTUILike => Boolean(c && (c as { isViewport?: boolean }).isViewport),
  };
  const handlers = new Map<string, (e: unknown, c: unknown) => Promise<void> | void>();
  const ctx = {
    mode: "tui",
    cwd: dir,
    ui: {
      setWidget: (_k: string, content: unknown) => {
        if (typeof content === "function") (content as (t: unknown) => void)(tui);
      },
    },
  };
  try {
    register(
      { on: (ev, fn) => { handlers.set(ev, fn as never); } },
      { tuiRuntime: runtime, configPath, env: {}, now: () => clock, readGitBranch: async () => undefined, subagentTickMs: 25 } as never,
    );
    await handlers.get("session_start")!({}, ctx);
    const idleBefore = tui.renderRequests;
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(tui.renderRequests, idleBefore, "sin subagentes no hay ticks");

    handlers.get("tool_execution_start")!(
      { toolCallId: "t1", toolName: "subagent", args: { agent: "worker" } },
      ctx,
    );
    const runningBefore = tui.renderRequests;
    clock += 2_000;
    await new Promise((r) => setTimeout(r, 70));
    assert.ok(tui.renderRequests > runningBefore, "con subagente corriendo repinta periódicamente");

    handlers.get("tool_execution_end")!(
      { toolCallId: "t1", toolName: "subagent", isError: false },
      ctx,
    );
    const afterEnd = tui.renderRequests;
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(tui.renderRequests, afterEnd, "al terminar el subagente se detiene el timer");
  } finally {
    await handlers.get("session_shutdown")!({ reason: "quit" }, ctx);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("M2: switching TUI mode in /settings (fullscreen -> regular -> fullscreen) recovers cleanly", async () => {
  const h = createHarness({ isViewport: true, columns: 140, rows: 28 });
  try {
    await h.handlers.get("session_start")!({}, h.ctx);
    assert.ok(h.tui.layoutRoot instanceof FakeHStack);

    // 1. pi switchTuiMode(regular): detaches old ViewportTUI and installs a non-viewport TUI.
    const oldTui = h.tui;
    oldTui.setLayoutRoot(undefined);
    const regularTui = {
      isViewport: false,
      layoutRoot: undefined as ComponentLike | undefined,
      terminal: { columns: 140, rows: 28 },
      renderRequests: 0,
      layoutHistory: [] as Array<ComponentLike | undefined>,
      setLayoutRoot(c: ComponentLike | undefined) { this.layoutRoot = c; this.layoutHistory.push(c); },
      requestRender() { this.renderRequests += 1; },
    };
    h.swapTui(regularTui);

    // /rail status must report inactive while in regular mode.
    h.notifications.length = 0;
    await h.commands.get("rail")!("", h.ctx);
    assert.match(h.notifications[0].message, /requiere fullscreen/);

    // 2. pi switchTuiMode(fullscreen): creates a brand new ViewportTUI with a fresh layoutRoot.
    const newRoot: ComponentLike = { render: (w) => [`fresh-root:${w}`], invalidate() {} };
    const newFullscreenTui = {
      isViewport: true,
      layoutRoot: newRoot as ComponentLike | undefined,
      terminal: { columns: 140, rows: 28 },
      renderRequests: 0,
      layoutHistory: [] as Array<ComponentLike | undefined>,
      setLayoutRoot(c: ComponentLike | undefined) { this.layoutRoot = c; this.layoutHistory.push(c); },
      requestRender() { this.renderRequests += 1; },
    };
    h.swapTui(newFullscreenTui);

    // /rail on must capture the new ViewportTUI and wrap newRoot (not say "requiere fullscreen").
    h.notifications.length = 0;
    await h.commands.get("rail")!("on", h.ctx);
    assert.ok(newFullscreenTui.layoutRoot instanceof FakeHStack, "envuelve el root del TUI nuevo");
    assert.equal((newFullscreenTui.layoutRoot as unknown as FakeHStack).entries[0].component, newRoot);
    assert.doesNotMatch(h.notifications[0].message, /requiere fullscreen/);

    // Even without /rail on, a subsequent mode swap back to fullscreen auto-recovers on next event.
    newFullscreenTui.setLayoutRoot(undefined);
    const thirdRoot: ComponentLike = { render: () => ["third"], invalidate() {} };
    const thirdTui = {
      isViewport: true,
      layoutRoot: thirdRoot as ComponentLike | undefined,
      terminal: { columns: 140, rows: 28 },
      renderRequests: 0,
      layoutHistory: [] as Array<ComponentLike | undefined>,
      setLayoutRoot(c: ComponentLike | undefined) { this.layoutRoot = c; this.layoutHistory.push(c); },
      requestRender() { this.renderRequests += 1; },
    };
    h.swapTui(thirdTui);
    await h.handlers.get("input")!({ text: "hola" }, h.ctx);
    assert.ok(thirdTui.layoutRoot instanceof FakeHStack, "se recupera sola al volver a fullscreen");
    assert.equal((thirdTui.layoutRoot as unknown as FakeHStack).entries[0].component, thirdRoot);
  } finally {
    h.cleanup();
  }
});

test("m1: session_shutdown keeps HStack on session switch/reload to avoid flicker, restores on quit", async () => {
  const h = createHarness({ isViewport: true });
  try {
    await h.handlers.get("session_start")!({}, h.ctx);
    const wrapper = h.tui.layoutRoot;
    assert.ok(wrapper instanceof FakeHStack);

    // Switch/reload shutdown does NOT restore originalRoot (no full-width flash).
    const beforeHistory = h.tui.layoutHistory.length;
    await h.handlers.get("session_shutdown")!({ reason: "new" }, h.ctx);
    assert.equal(h.tui.layoutRoot, wrapper);
    assert.equal(h.tui.layoutHistory.length, beforeHistory);

    // Quit shutdown DOES restore originalRoot.
    await h.handlers.get("session_shutdown")!({ reason: "quit" }, h.ctx);
    assert.equal(h.tui.layoutRoot, h.originalRoot);
  } finally {
    h.cleanup();
  }
});

test("m2: /rail off does not clobber another extension's outer layoutRoot wrapper", async () => {
  const h = createHarness({ isViewport: true });
  try {
    await h.handlers.get("session_start")!({}, h.ctx);
    const railWrapper = h.tui.layoutRoot as unknown as FakeHStack;
    assert.ok(railWrapper instanceof FakeHStack);

    // Simulate a third-party extension wrapping our HStack.
    const foreignWrapper: ComponentLike = {
      render: (w) => railWrapper.render(w),
      invalidate() { railWrapper.invalidate(); },
    };
    h.tui.setLayoutRoot(foreignWrapper);

    await h.commands.get("rail")!("off", h.ctx);
    assert.equal(h.tui.layoutRoot, foreignWrapper, "no pisa el wrapper ajeno");
    // Our sidebar entry inside the nested HStack still hides itself via visible().
    assert.equal(railWrapper.entries[1].visible!({ width: 160, height: 30 }), false);
  } finally {
    h.cleanup();
  }
});

test("m3: writeRailConfig writes through symlinks (including dangling), keeps permissions, and cleans tmp on failure", () => {
  const dir = mkdtempSync(join(tmpdir(), "zero-rail-sym-"));
  try {
    // 1. Existing symlink target keeps link intact and preserves file permissions.
    const realFile = join(dir, "real.json");
    const linkFile = join(dir, "zero-rail.json");
    writeFileSync(realFile, '{"enabled":true,"autoOffInHerdr":false}\n', { mode: 0o600 });
    chmodSync(realFile, 0o600);
    symlinkSync(realFile, linkFile);

    assert.equal(writeRailConfig({ enabled: false, autoOffInHerdr: true }, linkFile), true);
    assert.equal(lstatSync(linkFile).isSymbolicLink(), true, "el symlink sigue siendo symlink");
    assert.equal(readlinkSync(linkFile), realFile);
    assert.deepEqual(JSON.parse(readFileSync(realFile, "utf8")), { enabled: false, autoOffInHerdr: true });
    assert.equal(statSync(realFile).mode & 0o777, 0o600, "conserva permisos del destino");

    // 2. Dangling symlink creates target instead of replacing link.
    const danglingTarget = join(dir, "missing-dir", "target.json");
    const danglingLink = join(dir, "dangling.json");
    symlinkSync(danglingTarget, danglingLink);

    assert.equal(writeRailConfig({ enabled: true, autoOffInHerdr: false }, danglingLink), true);
    assert.equal(lstatSync(danglingLink).isSymbolicLink(), true, "symlink colgante sigue siendo symlink");
    assert.deepEqual(JSON.parse(readFileSync(danglingTarget, "utf8")), { enabled: true, autoOffInHerdr: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("m4: /rail warns the user when persisting zero-rail.json fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zero-rail-err-"));
  // Point configPath at a directory path so rename/write fails deterministically.
  const badConfigPath = dir;
  const originalRoot: ComponentLike = { render: () => ["root"], invalidate() {} };
  const tui = {
    isViewport: true,
    layoutRoot: originalRoot as ComponentLike | undefined,
    terminal: { columns: 140, rows: 28 },
    setLayoutRoot(c: ComponentLike | undefined) { this.layoutRoot = c; },
    requestRender() {},
  };
  const runtime: PiTuiRuntime = {
    HStack: FakeHStack as unknown as PiTuiRuntime["HStack"],
    isViewportTUI: (c): c is ViewportTUILike => Boolean(c && (c as { isViewport?: boolean }).isViewport),
  };
  const commands = new Map<string, (args: string, ctx: unknown) => Promise<void> | void>();
  const handlers = new Map<string, (e: unknown, ctx: unknown) => Promise<void> | void>();
  const notices: Array<{ message: string; level?: string }> = [];
  const ctx = {
    mode: "tui",
    cwd: dir,
    ui: {
      setWidget: (_k: string, content: unknown) => {
        if (typeof content === "function") (content as (t: unknown) => void)(tui);
      },
      notify: (message: string, level?: string) => { notices.push({ message, level }); },
    },
  };
  try {
    register(
      {
        on: (ev, fn) => { handlers.set(ev, fn as never); },
        registerCommand: (name, def) => { commands.set(name, def.handler as never); },
      },
      { tuiRuntime: runtime, configPath: badConfigPath, env: {}, readGitBranch: async () => undefined },
    );
    await handlers.get("session_start")!({}, ctx);
    await commands.get("rail")!("off", ctx);
    assert.equal(tui.layoutRoot, originalRoot, "aplica igual en esta sesión");
    assert.equal(notices.length, 1);
    assert.equal(notices[0].level, "warning");
    assert.match(notices[0].message, /no pude guardar/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// NERV aesthetics: EVA themes, BATERÍA INTERNA, PATTERN BLUE, EFFORT, git
// ---------------------------------------------------------------------------

test("NERV: battery alert (>=85%), PATTERN BLUE, unverified edits, and EFFORT levels", () => {
  assert.equal(effortLevelIndex("off"), 0);
  assert.equal(effortLevelIndex("minimal"), 1);
  assert.equal(effortLevelIndex("low"), 1);
  assert.equal(effortLevelIndex("medium"), 2);
  assert.equal(effortLevelIndex("high"), 3);
  assert.equal(effortLevelIndex("xhigh"), 4);
  assert.equal(effortLevelIndex("max"), 5);

  const state = createRailState();
  state.model = "claude-opus-5-5";
  state.thinkingLevel = "max";
  state.ctxPercent = BATTERY_ALERT_AT;
  state.ctxTokens = 170_000;
  state.unverified = ["zero-rail.ts"];
  state.patternBlue = { tool: "bash", count: 3 };
  state.branch = "main";
  state.dirtyCount = 2;

  const rendered = renderRail(state, DEFAULT_RAIL_WIDTH, { rows: 40 });
  assert.equal(rendered.length, 40);
  for (const row of rendered) {
    assert.equal(visibleWidth(row), DEFAULT_RAIL_WIDTH);
  }

  const plain = stripAnsi(rendered.join("\n"));
  assert.match(plain, /BATERÍA INTERNA/);
  assert.match(plain, /ACTIVE TIME REMAINING/);
  assert.match(plain, /否決/);
  assert.match(plain, /1 archivo sin verificar/);
  assert.match(plain, /PATTERN BLUE · 3× bash/);
  assert.match(plain, /●2/);
  assert.match(plain, /EFFORT/);
  assert.match(plain, /MAX/);
});

test("NERV: /rail tema switches and persists EVA unit and reads shared theme.json on auto", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zero-rail-nerv-theme-"));
  const sharedPath = join(dir, "theme.json");
  writeFileSync(sharedPath, JSON.stringify({ id: "eva02" }), "utf8");
  try {
    assert.equal(resolveNervTheme({ enabled: true, autoOffInHerdr: false }, {}, sharedPath), "eva02");
    assert.equal(resolveNervTheme({ enabled: true, autoOffInHerdr: false, theme: "eva08" }, {}, sharedPath), "eva08");
    assert.equal(resolveNervTheme({ enabled: true, autoOffInHerdr: false, theme: "eva08" }, { ZERO_RAIL_THEME: "mark06" }, sharedPath), "mark06");

    const h = createHarness({ isViewport: true, columns: 140, rows: 36 });
    try {
      await h.handlers.get("session_start")!({}, h.ctx);
      await h.commands.get("rail")!("tema eva02", h.ctx);
      assert.equal(JSON.parse(readFileSync(h.configPath, "utf8")).theme, "eva02");
      assert.match(h.notifications.at(-1)!.message, /EVA-02/);

      await h.commands.get("rail")!("tema nope", h.ctx);
      assert.equal(h.notifications.at(-1)!.level, "warning");

      await h.commands.get("rail")!("anim off", h.ctx);
      assert.equal(JSON.parse(readFileSync(h.configPath, "utf8")).anim, false);
    } finally {
      h.cleanup();
    }

    for (const id of Object.keys(NERV_THEMES) as Array<keyof typeof NERV_THEMES>) {
      const st = createRailState();
      st.nervTheme = id;
      st.model = "claude-opus-5-5";
      const lines = renderRail(st, DEFAULT_RAIL_WIDTH, { rows: 34 });
      assert.equal(lines.length, 34);
      for (const l of lines) assert.equal(visibleWidth(l), DEFAULT_RAIL_WIDTH);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("NERV: parseGitPorcelainStatus extracts branch and dirty count", () => {
  assert.deepEqual(parseGitPorcelainStatus("## main...origin/main\n"), { branch: "main", dirtyCount: 0 });
  assert.deepEqual(
    parseGitPorcelainStatus("## feat/nerv...origin/feat/nerv [ahead 1]\n M a.ts\n?? b.ts\n"),
    { branch: "feat/nerv", dirtyCount: 2 },
  );
  assert.deepEqual(parseGitPorcelainStatus("## No commits yet on main\n"), { branch: "main", dirtyCount: 0 });
});

test("NERV: 3 consecutive tool errors trigger PATTERN BLUE and bash success clears unverified edits", async () => {
  const h = createHarness({ isViewport: true, columns: 140, rows: 42 });
  try {
    await h.handlers.get("session_start")!({}, h.ctx);
    const wrapper = h.tui.layoutRoot as unknown as FakeHStack;
    const sidebar = wrapper.entries[1].component;

    h.handlers.get("tool_execution_start")!({ toolCallId: "e1", toolName: "edit", args: { path: "/repo/a.ts" } }, h.ctx);
    h.handlers.get("tool_execution_end")!({ toolCallId: "e1", toolName: "edit", args: { path: "/repo/a.ts" }, isError: false }, h.ctx);
    assert.match(stripAnsi(sidebar.render(DEFAULT_RAIL_WIDTH).join("\n")), /1 archivo sin verificar/);

    for (let i = 1; i <= 3; i++) {
      h.handlers.get("tool_execution_start")!({ toolCallId: `b${i}`, toolName: "bash", args: { command: "npm test" } }, h.ctx);
      h.handlers.get("tool_execution_end")!({ toolCallId: `b${i}`, toolName: "bash", isError: true }, h.ctx);
    }
    assert.match(stripAnsi(sidebar.render(DEFAULT_RAIL_WIDTH).join("\n")), /PATTERN BLUE · 3× bash/);

    h.handlers.get("tool_execution_start")!({ toolCallId: "b4", toolName: "bash", args: { command: "npm test" } }, h.ctx);
    h.handlers.get("tool_execution_end")!({ toolCallId: "b4", toolName: "bash", isError: false }, h.ctx);
    const afterOk = stripAnsi(sidebar.render(DEFAULT_RAIL_WIDTH).join("\n"));
    assert.doesNotMatch(afterOk, /PATTERN BLUE/);
    assert.match(afterOk, /cambios verificados/);
  } finally {
    h.cleanup();
  }
});
