// zero-pi — pure body renderers for NERV right-rail tabs (GIT, HW, FORGE, EDD, MODELOS, ORQ)
// plus the header tab bar. Zero I/O, zero ambient pi-tui imports.

import { padToWidth, truncateToWidth, visibleWidth } from "./zero-tui-layout.ts";
import {
  computeCommitStats,
  dayKey,
  modelDimReason,
  splitModelPrefix,
  type EddTabData,
  type ForgeTabData,
  type GitPrItem,
  type GitTabData,
  type HwTabData,
  type ModelsTabData,
  type OrqTabData,
} from "./zero-rail-data.ts";
import {
  PHASES,
  RAIL_TABS,
  RGB_NONE,
  centerInCell,
  heatHex,
  kvLine,
  mixRgb,
  paint,
  paintRgb,
  progressGauge,
  renderCard,
  renderHalfBlockRows,
  type NervPalette,
  type NervRgb,
  type Phase,
  type PhaseState,
  type RailTabId,
} from "./zero-rail-types.ts";

export interface TabRenderContext {
  innerWidth: number;
  cardInnerW: number;
  bodyBudget?: number;
  p: NervPalette;
  rgb: NervRgb;
  frame: number;
  animEnabled: boolean;
  now: number;
  line: (content: string) => string;
  blank: () => string;
}

// ---------------------------------------------------------------------------
// Tab Bar (2 rows below MAGI triad, matching NERV)
// ---------------------------------------------------------------------------

function distributeWidths(total: number, weights: readonly number[]): number[] {
  const gaps = Math.max(0, weights.length - 1);
  const avail = Math.max(weights.length, total - gaps);
  const sumW = weights.reduce((a, b) => a + b, 0) || 1;
  const out = weights.map((w) => Math.max(1, Math.floor((avail * w) / sumW)));
  let used = out.reduce((a, b) => a + b, 0);
  let i = 0;
  while (used < avail) {
    out[i % out.length] += 1;
    used += 1;
    i += 1;
  }
  while (used > avail) {
    const idx = out.findIndex((v) => v > 1);
    if (idx < 0) break;
    out[idx] -= 1;
    used -= 1;
  }
  return out;
}

export function renderTabBar(activeTab: RailTabId, innerWidth: number, p: NervPalette): string[] {
  const row1 = RAIL_TABS.slice(0, 4);
  const row2 = RAIL_TABS.slice(4);
  const compact = innerWidth < 30;

  const formatRow = (tabs: ReadonlyArray<(typeof RAIL_TABS)[number]>, weights: readonly number[]): string => {
    const widths = distributeWidths(innerWidth, weights);
    return tabs
      .map((tab, i) => {
        const active = tab.id === activeTab;
        const name = compact ? tab.short : tab.label;
        const label = active ? `◆${tab.hotkey}·${name}` : `${tab.hotkey}·${name}`;
        return centerInCell(label, widths[i], active ? p.lime : p.muted, active ? p.tabBg : p.chipDim, active);
      })
      .join(" ");
  };

  return [
    formatRow(row1, [9, 8, 7, 9]),
    formatRow(row2, [11, 12, 11]),
    paint("─".repeat(innerWidth), p.dim),
  ];
}

function pushCard(body: string[], title: string, borderHex: string, rows: string[], ctx: TabRenderContext): void {
  if (body.length > 0) body.push(ctx.blank());
  for (const r of renderCard(title, borderHex, rows, ctx.innerWidth)) {
    body.push(ctx.line(r));
  }
}

// ---------------------------------------------------------------------------
// Tab 2: GIT (branch, ahead/behind, ASCII heatmap, recent commits, open PRs)
// ---------------------------------------------------------------------------

function heatColorRgb(count: number, rgb: NervRgb): number {
  if (count <= 0) return rgb.deep;
  if (count === 1) return rgb.violet;
  if (count <= 3) return rgb.purple;
  if (count <= 6) return rgb.lime;
  if (count <= 10) return rgb.orange;
  return rgb.red;
}

export function renderCommitHeatmapRows(
  days: Record<string, number>,
  cardInnerW: number,
  rgb: NervRgb,
  p: NervPalette,
  frame: number,
  animEnabled: boolean,
  nowMs: number,
): { rows: string[]; weeks: number } {
  const weeks = Math.max(4, Math.min(16, Math.floor((cardInnerW - 2) / 2)));
  const today = new Date(nowMs);
  const dow = today.getDay(); // 0=Sun..6=Sat
  const dayLabels = ["D", "L", "M", "X", "J", "V", "S"];
  const pulse = animEnabled ? 0.5 + 0.5 * Math.sin(frame * 0.45) : 0.4;
  const rows: string[] = [];

  for (let y = 0; y < 7; y++) {
    let row = `${paint(dayLabels[y], p.dim)} `;
    for (let col = 0; col < weeks; col++) {
      const w = weeks - 1 - col;
      const back = w * 7 + (dow - y);
      if (back < 0) {
        row += "  ";
        continue;
      }
      const key = dayKey(new Date(today.getTime() - back * 86_400_000));
      const count = days[key] ?? 0;
      const baseRgb = heatColorRgb(count, rgb);
      const cellRgb = back === 0 ? mixRgb(count > 0 ? baseRgb : rgb.purple, 0xffffff, 0.25 + 0.45 * pulse) : baseRgb;
      row += `${paintRgb("■", cellRgb)} `;
    }
    rows.push(row.trimEnd());
  }

  return { rows, weeks };
}

function prGlyphs(pr: GitPrItem, p: NervPalette): string {
  const check =
    pr.checkState === "ok"
      ? paint("✔", p.lime)
      : pr.checkState === "fail"
        ? paint("✖", p.red)
        : pr.checkState === "pending"
          ? paint("◐", p.amber)
          : paint("·", p.dim);
  const rev = pr.isDraft
    ? paint("◌", p.muted)
    : pr.reviewDecision === "APPROVED"
      ? paint("✓", p.lime)
      : pr.reviewDecision === "CHANGES_REQUESTED"
        ? paint("!", p.red)
        : paint("·", p.dim);
  return `${check}${rev}`;
}

export function renderGitTabBody(data: GitTabData | undefined, ctx: TabRenderContext): string[] {
  const body: string[] = [];
  const { p, rgb, cardInnerW } = ctx;

  if (!data) {
    pushCard(body, "⎇ GIT", p.purple, [paint("◌ leyendo repositorio…", p.muted)], ctx);
    return body;
  }

  if (!data.inRepo) {
    pushCard(body, "⎇ GIT", p.violet, [paint("fuera de un repositorio git", p.muted)], ctx);
    return body;
  }

  // Card 1: RAMA + upstream + ahead/behind + dirty
  const branchRows: string[] = [];
  const branchText = data.branch ? truncateToWidth(data.branch, Math.max(6, cardInnerW - 10)) : "HEAD";
  const dirtyBadge =
    typeof data.dirtyCount === "number" && data.dirtyCount > 0
      ? paint(`●${data.dirtyCount}`, p.amber, undefined, true)
      : paint("✔ limpio", p.lime);
  branchRows.push(kvLine(`${paint("⎇ ", p.lime)}${paint(branchText, p.text, undefined, true)}`, dirtyBadge, cardInnerW));

  const abParts: string[] = [];
  if (data.ahead > 0) abParts.push(paint(`↑${data.ahead}`, p.lime));
  if (data.behind > 0) abParts.push(paint(`↓${data.behind}`, p.orange));
  const abText = abParts.length > 0 ? abParts.join(" ") : paint("al día", p.dim);
  const upText = data.upstream
    ? paint(truncateToWidth(data.upstream, Math.max(6, cardInnerW - visibleWidth(abText) - 2)), p.muted)
    : paint("sin upstream", p.dim);
  branchRows.push(kvLine(upText, abText, cardInnerW));
  pushCard(body, "⎇ RAMA", p.purple, branchRows, ctx);

  // Card 2: COMMITS heatmap
  const { rows: heatRows, weeks } = renderCommitHeatmapRows(
    data.commitDays,
    cardInnerW,
    rgb,
    p,
    ctx.frame,
    ctx.animEnabled,
    ctx.now,
  );
  const stats = computeCommitStats(data.commitDays, weeks, ctx.now);
  const statsRow = `${paint("TOT ", p.muted)}${paint(String(stats.total), p.text, undefined, true)} ${paint("RACHA ", p.muted)}${paint(`${stats.streak}d`, stats.streak > 0 ? p.lime : p.dim)} ${paint("HOY ", p.muted)}${paint(String(stats.today), stats.today > 0 ? p.orange : p.dim)}`;
  const legend = `${paint("menos ", p.dim)}${[0, 1, 3, 5, 8, 12].map((n) => paintRgb("■", heatColorRgb(n, rgb))).join("")}${paint(" más", p.dim)}`;
  pushCard(body, `▦ COMMITS · ${weeks} SEM`, p.violet, [statsRow, ...heatRows, legend], ctx);

  // Card 3: ÚLTIMOS COMMITS
  const commitRows: string[] = [];
  if (data.commits.length === 0) {
    commitRows.push(paint("sin commits recientes", p.dim));
  } else {
    for (const c of data.commits.slice(0, 5)) {
      const rel = c.rel ? paint(c.rel.slice(0, 7), p.dim) : "";
      const hash = paint(c.hash.slice(0, 7), p.cyan);
      const budget = Math.max(6, cardInnerW - 8 - (rel ? visibleWidth(rel) + 1 : 0));
      const left = `${hash} ${paint(truncateToWidth(c.subject, budget), p.text)}`;
      commitRows.push(rel ? kvLine(left, rel, cardInnerW) : left);
    }
  }
  pushCard(body, "● ÚLTIMOS COMMITS", p.violet, commitRows, ctx);

  // Card 4: PRS ABIERTAS
  const prRows: string[] = [];
  if (!data.prsLoaded) {
    prRows.push(paint("◌ consultando gh…", p.muted));
  } else if (data.prError) {
    prRows.push(paint(truncateToWidth(data.prError, cardInnerW), p.muted));
  } else if (data.prs.length === 0) {
    prRows.push(paint("sin PRs abiertas", p.dim));
  } else {
    for (const pr of data.prs.slice(0, 5)) {
      const num = paint(`#${pr.number}`, p.purple, undefined, true);
      const flags = prGlyphs(pr, p);
      const budget = Math.max(6, cardInnerW - visibleWidth(num) - visibleWidth(flags) - 2);
      prRows.push(`${num} ${flags} ${paint(truncateToWidth(pr.title, budget), pr.isDraft ? p.muted : p.text)}`);
    }
  }
  pushCard(body, `⌥ PRS ABIERTAS${data.prs.length > 0 ? ` · ${data.prs.length}` : ""}`, data.prs.length > 0 ? p.lime : p.purple, prRows, ctx);

  return body;
}

// ---------------------------------------------------------------------------
// Tab 3: HW (CPU, RAM, GPU/VRAM via nvidia-smi, live animated half-block chart)
// ---------------------------------------------------------------------------

export function renderHwSparkline(
  cpuHist: readonly number[],
  gpuHist: readonly number[],
  cols: number,
  rows: number,
  rgb: NervRgb,
  frame: number,
  animEnabled: boolean,
): string[] {
  const h = rows * 2;
  const scanX = animEnabled && cols > 0 ? frame % cols : -1;
  const level = (hist: readonly number[], x: number): number | undefined => {
    if (hist.length === 0) return undefined;
    const idx = hist.length - cols + x;
    if (idx < 0 || idx >= hist.length) return undefined;
    const v = hist[idx];
    if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
    return h - 1 - Math.round((Math.max(0, Math.min(100, v)) / 100) * (h - 1));
  };

  return renderHalfBlockRows(cols, rows, (x, py) => {
    const c = level(cpuHist, x);
    const g = level(gpuHist, x);
    let color = RGB_NONE;
    if (c !== undefined && py === c) {
      color = rgb.lime;
    } else if (g !== undefined && py >= g) {
      color = py === g ? rgb.purple : mixRgb(rgb.deep, rgb.purple, 0.35);
    } else if (c !== undefined && py > c) {
      color = mixRgb(rgb.ink, rgb.lime, 0.18);
    } else if (py === Math.floor(h / 2) && x % 4 === 0) {
      color = rgb.deep;
    }

    if (animEnabled && x === scanX) {
      return color === RGB_NONE ? mixRgb(rgb.ink, rgb.cyan, 0.25) : mixRgb(color, 0xffffff, 0.45);
    }
    return color;
  });
}

function formatUptimeShort(sec: number | undefined): string {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) return "–";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function renderHwTabBody(data: HwTabData | undefined, ctx: TabRenderContext): string[] {
  const body: string[] = [];
  const { p, rgb, cardInnerW } = ctx;

  if (!data) {
    pushCard(body, "▣ HARDWARE", p.purple, [paint("◌ leyendo sensores…", p.muted)], ctx);
    return body;
  }

  // Card 1: CPU + RAM + GPU/VRAM
  const rows: string[] = [];
  if (data.cpu) {
    const label = truncateToWidth(`CPU ${data.cpu.model}`, Math.max(8, cardInnerW - 10));
    const right = `${paint(`${data.cpu.pct}%`, heatHex(data.cpu.pct, p), undefined, true)}${paint(` · ${data.cpu.cores}c`, p.dim)}`;
    rows.push(kvLine(paint(label, p.text), right, cardInnerW));
    rows.push(progressGauge(data.cpu.pct, cardInnerW, p, p.lime));
  }

  if (data.ram) {
    const used = data.ram.usedGb.toFixed(1);
    const tot = data.ram.totalGb.toFixed(0);
    rows.push(
      kvLine(
        paint("RAM", p.muted),
        `${paint(`${used}/${tot}G`, p.text)} ${paint(`${data.ram.pct}%`, heatHex(data.ram.pct, p), undefined, true)}`,
        cardInnerW,
      ),
    );
    rows.push(progressGauge(data.ram.pct, cardInnerW, p, p.purple));
  }

  if (data.gpu) {
    const gName = truncateToWidth(`GPU ${data.gpu.name}`, Math.max(8, cardInnerW - 12));
    const tempTxt = data.gpu.temp !== null ? paint(` ${data.gpu.temp}°C`, p.muted) : "";
    rows.push(kvLine(paint(gName, p.text), `${paint(`${data.gpu.util}%`, heatHex(data.gpu.util, p), undefined, true)}${tempTxt}`, cardInnerW));
    rows.push(progressGauge(data.gpu.util, cardInnerW, p, p.violet));

    const vUsed = data.gpu.vramUsedGb.toFixed(1);
    const vTot = data.gpu.vramTotalGb.toFixed(0);
    rows.push(
      kvLine(
        paint("VRAM", p.muted),
        `${paint(`${vUsed}/${vTot}G`, p.text)} ${paint(`${data.gpu.vramPct}%`, heatHex(data.gpu.vramPct, p), undefined, true)}`,
        cardInnerW,
      ),
    );
    rows.push(progressGauge(data.gpu.vramPct, cardInnerW, p, p.cyan));
  } else if (data.gpuUnavailable) {
    rows.push(paint("GPU: sin nvidia-smi", p.dim));
  }
  pushCard(body, "▣ MÁQUINA", p.purple, rows, ctx);

  // Card 2: Live animated ASCII/half-block chart
  const chartRows: string[] = [];
  const lastCpu = data.cpuHist.at(-1);
  const lastGpu = data.gpuHist.at(-1);
  const legendLeft = `${paint("■ CPU", p.lime)}${lastCpu !== undefined ? paint(` ${lastCpu}%`, p.text) : ""}${
    data.gpu ? ` ${paint("■ GPU", p.purple)}${lastGpu !== undefined ? paint(` ${lastGpu}%`, p.text) : ""}` : ""
  }`;
  const samplesTxt = paint(`${Math.max(data.cpuHist.length, data.gpuHist.length)}m`, p.dim);
  chartRows.push(kvLine(legendLeft, samplesTxt, cardInnerW));
  for (const sline of renderHwSparkline(data.cpuHist, data.gpuHist, cardInnerW, 4, rgb, ctx.frame, ctx.animEnabled)) {
    chartRows.push(sline);
  }
  pushCard(body, "∿ HISTORIAL EN VIVO", p.violet, chartRows, ctx);

  // Card 3: System metadata
  const sysRows: string[] = [];
  if (data.host) {
    sysRows.push(kvLine(paint("HOST", p.muted), paint(truncateToWidth(data.host, Math.max(6, cardInnerW - 6)), p.text), cardInnerW));
  }
  if (data.load) {
    const loadStr = data.load.map((n) => n.toFixed(2)).join(" ");
    sysRows.push(kvLine(paint("LOAD", p.muted), paint(loadStr, p.cyan), cardInnerW));
  }
  if (data.uptimeSec !== undefined) {
    sysRows.push(kvLine(paint("UP", p.muted), paint(formatUptimeShort(data.uptimeSec), p.muted), cardInnerW));
  }
  if (sysRows.length > 0) {
    pushCard(body, "◎ SISTEMA", p.violet, sysRows, ctx);
  }

  return body;
}

// ---------------------------------------------------------------------------
// Tab 4: FORGE (zero-pi phases, zero.json profiles/models, .sdd config/runs)
// ---------------------------------------------------------------------------

function phaseGlyph(st: PhaseState, p: NervPalette): string {
  switch (st) {
    case "active":
      return paint("▸", p.orange, undefined, true);
    case "done":
      return paint("✓", p.lime);
    case "error":
      return paint("✗", p.red);
    default:
      return paint("·", p.dim);
  }
}

function compactModelName(id: string | undefined): string {
  if (!id) return "default";
  const slash = id.lastIndexOf("/");
  const bare = slash >= 0 ? id.slice(slash + 1) : id;
  return bare.replace(/^claude-/, "").replace(/^gemini-/, "gem-");
}

export function renderForgeTabBody(
  data: ForgeTabData | undefined,
  livePhases: Record<Phase, PhaseState>,
  sddActive: boolean,
  ctx: TabRenderContext,
): string[] {
  const body: string[] = [];
  const { p, cardInnerW } = ctx;

  // Card 1: Phases + configured models
  const phaseRows: string[] = [];
  const statusPill = sddActive
    ? paint(" ● ACTIVO ", p.ink, p.orange, true)
    : paint(" ◎ LISTO ", p.muted, p.chip);
  const profileBadge = data?.activeProfile
    ? paint(truncateToWidth(data.activeProfile, Math.max(6, cardInnerW - visibleWidth(statusPill) - 2)), p.cyan, undefined, true)
    : paint("sin perfil", p.dim);
  phaseRows.push(kvLine(profileBadge, statusPill, cardInnerW));

  for (const ph of PHASES) {
    const st = livePhases[ph];
    const phHex = st === "active" ? p.orange : st === "done" ? p.lime : st === "error" ? p.red : p.text;
    const label = `${phaseGlyph(st, p)} ${paint(ph.toUpperCase().padEnd(9), phHex, undefined, st === "active")}`;
    const cfgModel = compactModelName(data?.models[ph]);
    const think = data?.thinking[ph];
    const thinkTag = think ? ` ${paint(think.slice(0, 3), p.amber)}` : "";
    const budget = Math.max(4, cardInnerW - 12 - visibleWidth(thinkTag));
    const right = `${paint(truncateToWidth(cfgModel, budget), data?.models[ph] ? p.muted : p.dim)}${thinkTag}`;
    phaseRows.push(kvLine(label, right, cardInnerW));
  }
  pushCard(body, "◢ FORGE · FASES", sddActive ? p.orange : p.purple, phaseRows, ctx);

  // Card 2: Profiles from ~/.pi/zero.json
  const profRows: string[] = [];
  const profiles = data?.profiles ?? [];
  if (profiles.length === 0) {
    profRows.push(paint("sin perfiles en ~/.pi/zero.json", p.dim));
  } else {
    const sorted = [...profiles].sort((a, b) => {
      if (a === data?.activeProfile) return -1;
      if (b === data?.activeProfile) return 1;
      return a.localeCompare(b);
    });
    for (const name of sorted.slice(0, 6)) {
      const isActive = name === data?.activeProfile;
      const mark = isActive ? paint("▸ ", p.lime, undefined, true) : paint("· ", p.dim);
      profRows.push(`${mark}${paint(truncateToWidth(name, cardInnerW - 2), isActive ? p.text : p.muted, undefined, isActive)}`);
    }
    if (profiles.length > 6) {
      profRows.push(paint(`+${profiles.length - 6} perfiles más · /zero-models`, p.dim));
    }
  }
  pushCard(body, `◈ PERFILES${profiles.length > 0 ? ` · ${profiles.length}` : ""}`, p.violet, profRows, ctx);

  // Card 3: .sdd config & active runs
  const sddRows: string[] = [];
  const tdd = data?.tddMode ?? "strict";
  const cap = data?.roundsCap ?? 3;
  const base = data?.baseBranch ?? "main";
  sddRows.push(
    `${paint("TDD ", p.muted)}${paint(tdd, tdd === "strict" ? p.lime : p.dim)} ${paint("CAP ", p.muted)}${paint(String(cap), p.text)} ${paint("BASE ", p.muted)}${paint(truncateToWidth(base, 8), p.cyan)}`,
  );
  if (data?.runs && data.runs.length > 0) {
    for (const run of data.runs.slice(0, 3)) {
      const vBadge = run.latestVerdict
        ? paint(run.latestVerdict, run.latestVerdict === "pasa" ? p.lime : p.amber)
        : paint(`${run.artifacts.length}f`, p.dim);
      sddRows.push(kvLine(`${paint("◆ ", p.purple)}${paint(truncateToWidth(run.slug, Math.max(6, cardInnerW - 10)), p.text)}`, vBadge, cardInnerW));
    }
  } else {
    sddRows.push(paint("sin corridas en .sdd/", p.dim));
  }
  pushCard(body, "⚙ .SDD CONFIG", p.violet, sddRows, ctx);

  return body;
}

// ---------------------------------------------------------------------------
// Tab 5: EDD (reads .edd/ of the current repo)
// ---------------------------------------------------------------------------

export function renderEddTabBody(data: EddTabData | undefined, ctx: TabRenderContext): string[] {
  const body: string[] = [];
  const { p, cardInnerW } = ctx;

  if (!data) {
    pushCard(body, "◈ EDD", p.purple, [paint("◌ leyendo .edd/…", p.muted)], ctx);
    return body;
  }

  if (!data.hasEdd) {
    pushCard(
      body,
      "◈ EDD",
      p.violet,
      [
        paint("sin .edd/ en este repositorio", p.muted),
        paint("iniciá con: edd init", p.dim),
      ],
      ctx,
    );
    return body;
  }

  // Card 1: Active story + pact + test progress bar
  const storyRows: string[] = [];
  const presLabel = data.presence
    ? `${data.presence}${data.presenceLocal ? " (local)" : ""}`
    : "sin presencia";
  storyRows.push(
    kvLine(
      `${paint("HISTORIAS ", p.muted)}${paint(`${data.counts.closed}/${data.counts.opened}`, p.text, undefined, true)}`,
      paint(presLabel, data.presence === "auto" ? p.lime : p.cyan),
      cardInnerW,
    ),
  );

  const st = data.story;
  if (!st) {
    storyRows.push(paint("sin historia abierta todavía", p.dim));
  } else {
    const numTag = st.n !== null ? `#${st.n} ` : "";
    const statusBadge = st.open ? paint("ABIERTA", p.lime, undefined, true) : paint("CERRADA", p.muted);
    storyRows.push(
      kvLine(
        paint(truncateToWidth(`${numTag}${st.title || st.slug}`, Math.max(6, cardInnerW - 9)), p.text, undefined, true),
        statusBadge,
        cardInnerW,
      ),
    );
    const pactText = st.approved ? paint("✔ pacto aprobado", p.lime) : paint("◔ pacto propuesto", p.amber);
    storyRows.push(pactText);

    if (st.tests.total > 0) {
      const pct = Math.round((st.tests.green / st.tests.total) * 100);
      const countTxt = `${st.tests.green}/${st.tests.total}`;
      const barW = Math.max(4, cardInnerW - countTxt.length - 1);
      storyRows.push(`${progressGauge(pct, barW, p, p.lime)} ${paint(countTxt, p.text, undefined, true)}`);
      storyRows.push(
        `${paint(`✔${st.tests.green}`, p.lime)} ${paint(`⛨${st.tests.sealed}`, p.cyan)} ${paint(`·${st.tests.pending}`, p.dim)}`,
      );
    }

    if (st.openStep) {
      storyRows.push(`${paint("▸ ", p.orange, undefined, true)}${paint(truncateToWidth(st.openStep, cardInnerW - 2), p.text)}`);
    }

    const tailParts: string[] = [];
    if (st.demo !== null) {
      tailParts.push(st.demo === 0 ? paint("demo ✔", p.lime) : paint(`demo ✖(${st.demo})`, p.red));
    }
    if (st.perito) {
      const perHex = st.perito.green && st.perito.sealsOk && st.perito.findings === 0 ? p.lime : p.amber;
      tailParts.push(paint(`perito ${st.perito.findings}h`, perHex));
    }
    if (tailParts.length > 0) storyRows.push(tailParts.join(paint(" · ", p.dim)));
  }
  pushCard(body, "◈ EDD · HISTORIA", st?.decisions.length ? p.amber : p.purple, storyRows, ctx);

  // Card 2: Pending decisions (when any)
  if (st && st.decisions.length > 0) {
    const decRows: string[] = [];
    for (const d of st.decisions.slice(0, 4)) {
      decRows.push(`${paint("⚠ ", p.amber, undefined, true)}${paint(d.kind, p.orange)} ${paint(d.id, p.dim)}`);
      if (d.question) decRows.push(paint(`  ${truncateToWidth(d.question, Math.max(4, cardInnerW - 2))}`, p.text));
      if (d.suggested) decRows.push(paint(`  sug: ${truncateToWidth(d.suggested, Math.max(4, cardInnerW - 7))}`, p.cyan));
    }
    pushCard(body, `⚠ DECISIONES · ${st.decisions.length}`, p.amber, decRows, ctx);
  }

  // Card 3: Backlog (start from first open/pending item so upcoming work is visible)
  if (data.backlog.length > 0) {
    const doneCount = data.backlog.filter((b) => b.status === "closed").length;
    const firstActiveIdx = data.backlog.findIndex((b) => b.status !== "closed");
    const startIdx = firstActiveIdx >= 0 ? Math.max(0, firstActiveIdx - 1) : Math.max(0, data.backlog.length - 6);
    const visibleItems = data.backlog.slice(startIdx, startIdx + 6);
    const blRows: string[] = [];
    for (const item of visibleItems) {
      const icon =
        item.status === "closed"
          ? paint("✓", p.lime)
          : item.status === "open"
            ? paint("↻", p.orange, undefined, true)
            : paint("·", p.dim);
      const txtHex = item.status === "open" ? p.text : item.status === "closed" ? p.muted : p.dim;
      blRows.push(`${icon} ${paint(`#${item.n}`, p.purple)} ${paint(truncateToWidth(item.title, Math.max(4, cardInnerW - 7)), txtHex)}`);
    }
    const remaining = data.backlog.length - (startIdx + visibleItems.length);
    if (remaining > 0) {
      blRows.push(paint(`+${remaining} historias pendientes`, p.dim));
    }
    pushCard(body, `≡ BACKLOG · ${doneCount}/${data.backlog.length}`, p.violet, blRows, ctx);
  }

  return body;
}

// ---------------------------------------------------------------------------
// Tab 6: MODELOS (CPAM grouped by account, switchable via pi.setModel)
// ---------------------------------------------------------------------------

export function renderModelsTabBody(
  data: ModelsTabData | undefined,
  activeModel: string | undefined,
  activeProvider: string | undefined,
  scrollOffset: number,
  ctx: TabRenderContext,
): string[] {
  const body: string[] = [];
  const { p, cardInnerW } = ctx;

  // Header summary card
  const infoRows: string[] = [];
  const curLabel = activeModel ? (activeProvider ? `${activeProvider}/${activeModel}` : activeModel) : "sin modelo";
  infoRows.push(`${paint("ACTIVO ", p.muted)}${paint(truncateToWidth(curLabel, Math.max(6, cardInnerW - 7)), p.lime, undefined, true)}`);

  if (!data) {
    infoRows.push(paint("◌ consultando CPAM…", p.muted));
    pushCard(body, "◈ MODELOS · CPAM", p.purple, infoRows, ctx);
    return body;
  }

  const srcBadge =
    data.source === "cpam"
      ? paint("● CPAM", p.lime)
      : data.source === "registry"
        ? paint("◐ PI REG", p.amber)
        : paint("○ OFFLINE", p.red);
  infoRows.push(
    kvLine(
      paint(`${data.ids.length} modelos · ${data.groups.length} grupos`, p.muted),
      srcBadge,
      cardInnerW,
    ),
  );
  if (data.error) {
    infoRows.push(paint(truncateToWidth(`⚠ ${data.error}`, cardInnerW), p.amber));
  }
  infoRows.push(paint("alt+m elegir · /rail model <id>", p.dim));
  pushCard(body, "◈ MODELOS · CPAM", data.source === "none" ? p.red : p.purple, infoRows, ctx);

  if (data.groups.length === 0) return body;

  // Flatten grouped rows for clean scrollable display
  const flatRows: string[] = [];
  for (const grp of data.groups) {
    const grpHex = p[grp.colorKey] ?? p.violet;
    flatRows.push(
      kvLine(
        paint(`▸ ${truncateToWidth(grp.label, Math.max(6, cardInnerW - 6))}`, grpHex, undefined, true),
        paint(String(grp.models.length), p.dim),
        cardInnerW,
      ),
    );
    for (const id of grp.models) {
      const { name } = splitModelPrefix(id);
      const isCurrent = Boolean(
        activeModel && (id === activeModel || name === activeModel || id === `${activeProvider}/${activeModel}`),
      );
      const dimWhy = modelDimReason(id);
      const mark = isCurrent ? paint("◆ ", p.lime, undefined, true) : paint("  ", p.dim);
      const rightTag = dimWhy ? paint(dimWhy, p.dim) : "";
      const budget = Math.max(6, cardInnerW - 2 - (rightTag ? visibleWidth(rightTag) + 1 : 0));
      const textHex = isCurrent ? p.lime : dimWhy ? p.dim : grp.colorKey === "red" ? p.pink : p.text;
      const left = `${mark}${paint(truncateToWidth(name, budget), textHex, undefined, isCurrent)}`;
      flatRows.push(rightTag ? kvLine(left, rightTag, cardInnerW) : left);
    }
  }

  // Cap rows to fit cleanly inside the catalog card with intact bottom border
  const availForCatalog =
    ctx.bodyBudget !== undefined
      ? Math.max(4, ctx.bodyBudget - body.length - 4) // 1 blank + 3 card chrome (top, title, bottom)
      : Math.min(flatRows.length, 24);
  const hasFooterHint = flatRows.length > availForCatalog;
  const rowCap = hasFooterHint ? Math.max(2, availForCatalog - 1) : availForCatalog;
  const maxOffset = Math.max(0, flatRows.length - rowCap);
  const clampedOffset = Math.max(0, Math.min(maxOffset, scrollOffset));
  const slice = flatRows.slice(clampedOffset, clampedOffset + rowCap);
  if (hasFooterHint) {
    const below = Math.max(0, flatRows.length - (clampedOffset + slice.length));
    const hint = below > 0 ? `▼ +${below} líneas · Alt+PgDn` : `▲ inicio · Alt+PgUp`;
    slice.push(paint(truncateToWidth(hint, cardInnerW), p.dim));
  }
  const scrollTitle =
    clampedOffset > 0
      ? `≡ CATÁLOGO (+${clampedOffset})`
      : "≡ CATÁLOGO · CUENTAS";
  pushCard(body, scrollTitle, p.violet, slice, ctx);

  return body;
}

// ---------------------------------------------------------------------------
// Tab 7: ORQ (reads `orq estado` / ~/.local/share/orq)
// ---------------------------------------------------------------------------

export function renderOrqTabBody(data: OrqTabData | undefined, ctx: TabRenderContext): string[] {
  const body: string[] = [];
  const { p, cardInnerW } = ctx;

  if (!data) {
    pushCard(body, "◈ ORQ", p.purple, [paint("◌ leyendo orq…", p.muted)], ctx);
    return body;
  }

  if (!data.available) {
    pushCard(
      body,
      "◈ ORQ",
      p.violet,
      [paint(truncateToWidth(data.error || "orq no disponible", cardInnerW), p.muted)],
      ctx,
    );
    return body;
  }

  const workingCount = data.workers.filter((w) => w.estado === "working" || w.estado === "running").length;
  const needsCount = data.workers.filter((w) => w.teNecesita || w.corte).length;
  const doneCount = data.workers.filter((w) => w.estado === "done").length;

  // Card 1: Workspace + tema + summary
  const headRows: string[] = [];
  const wsTitle = data.ws !== undefined ? `◈ ORQ · WS ${data.ws}` : "◈ ORQ";
  if (data.tema) {
    headRows.push(paint(truncateToWidth(data.tema, cardInnerW), p.text, undefined, true));
  }
  const countsParts = [
    paint(`●${workingCount} run`, workingCount > 0 ? p.lime : p.dim),
    paint(`✓${doneCount} ok`, doneCount > 0 ? p.cyan : p.dim),
  ];
  if (needsCount > 0) countsParts.unshift(paint(`!${needsCount} pide`, p.red, undefined, true));
  const diskTxt =
    data.diskFreePct !== undefined
      ? paint(`💾${data.diskFreePct}%`, data.diskFreePct < 20 ? p.amber : p.dim)
      : "";
  headRows.push(kvLine(countsParts.join(" "), diskTxt, cardInnerW));
  pushCard(body, wsTitle, needsCount > 0 ? p.red : workingCount > 0 ? p.lime : p.purple, headRows, ctx);

  // Card 2: Workers
  const wRows: string[] = [];
  if (data.workers.length === 0) {
    wRows.push(paint("sin workers en este workspace", p.dim));
  } else {
    for (const w of data.workers.slice(0, 6)) {
      const isRun = w.estado === "working" || w.estado === "running";
      const glyph =
        w.teNecesita || w.corte
          ? paint("!", p.red, undefined, true)
          : isRun
            ? paint("●", p.lime, undefined, true)
            : w.estado === "done"
              ? paint("✓", p.cyan)
              : paint("◌", p.muted);
      const pctTxt = paint(`${w.avance}%`, isRun ? p.lime : p.muted);
      const timeTxt = w.tiempo ? paint(` ${w.tiempo}`, p.dim) : "";
      const right = `${pctTxt}${timeTxt}`;
      const nameBudget = Math.max(6, cardInnerW - visibleWidth(right) - 3);
      wRows.push(kvLine(`${glyph} ${paint(truncateToWidth(w.nombre, nameBudget), isRun ? p.text : p.muted, undefined, isRun)}`, right, cardInnerW));
      const detail = w.avanceNota || w.actividad || `${w.tipo} · ${w.modelo}`;
      if (detail) {
        wRows.push(paint(`  ${truncateToWidth(detail, Math.max(4, cardInnerW - 2))}`, p.dim));
      }
    }
  }
  pushCard(body, `⚡ WORKERS · ${data.workers.length}`, workingCount > 0 ? p.lime : p.violet, wRows, ctx);

  // Card 3: Frentes / últimas tandas
  if (data.frentes.length > 0 || data.lastTanda) {
    const extraRows: string[] = [];
    for (const f of data.frentes.slice(0, 2)) {
      extraRows.push(`${paint("▸ ", p.purple)}${paint(f.proyecto, p.cyan)} ${paint(truncateToWidth(f.texto, Math.max(4, cardInnerW - f.proyecto.length - 4)), p.muted)}`);
    }
    if (data.lastTanda) {
      const costStr = typeof data.lastTanda.costo === "number" ? ` $${data.lastTanda.costo.toFixed(2)}` : "";
      extraRows.push(
        paint(
          truncateToWidth(`tandas: ${data.tandasCount} · últ ${data.lastTanda.workers}w${costStr}`, cardInnerW),
          p.dim,
        ),
      );
    }
    pushCard(body, "≡ FRENTES", p.violet, extraRows, ctx);
  }

  return body;
}
