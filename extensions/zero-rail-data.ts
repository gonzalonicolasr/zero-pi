// zero-pi — async data fetchers & pure parsers for NERV right-rail tabs.
//
// Zero ambient `@earendil-works/pi-tui` imports so `node --test` can import
// everything directly. All slow operations (git, gh, nvidia-smi, CPAM HTTP,
// orq CLI, filesystem reads) are async with strict timeouts, in-flight guards,
// and TTL caches so the rail never blocks pi's input loop.

import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { cpus, freemem, hostname, loadavg, totalmem, uptime } from "node:os";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";

import { PHASES, type Phase } from "./zero-rail-types.ts";

const execFileAsync = promisify(execFile);

export const CPAM_URL = "http://127.0.0.1:8317";
export const MAX_HW_HISTORY = 60;
const SAFE_MODEL_ID_RE = /^[\w.@:/+-]+$/;

// ---------------------------------------------------------------------------
// Data types
// ---------------------------------------------------------------------------

export interface GitCommitItem {
  hash: string;
  subject: string;
  rel: string;
  author: string;
}

export type PrCheckState = "ok" | "fail" | "pending" | "none";

export interface GitPrItem {
  number: number;
  title: string;
  isDraft: boolean;
  reviewDecision: string;
  checkState: PrCheckState;
  author: string;
}

export interface GitTabData {
  inRepo: boolean;
  root?: string;
  branch?: string;
  upstream?: string;
  ahead: number;
  behind: number;
  dirtyCount?: number;
  commits: GitCommitItem[];
  commitDays: Record<string, number>;
  prs: GitPrItem[];
  prError?: string;
  prsLoaded: boolean;
  loadedAt?: number;
  prsAt?: number;
  heatAt?: number;
  headSha?: string;
}

export interface CpuSnapshot {
  model: string;
  cores: number;
  pct: number;
}

export interface RamSnapshot {
  usedGb: number;
  totalGb: number;
  pct: number;
}

export interface GpuSnapshot {
  name: string;
  util: number;
  temp: number | null;
  vramUsedGb: number;
  vramTotalGb: number;
  vramPct: number;
}

export interface HwTabData {
  cpu?: CpuSnapshot;
  ram?: RamSnapshot;
  gpu?: GpuSnapshot | null;
  gpuUnavailable?: boolean;
  host?: string;
  load?: [number, number, number];
  uptimeSec?: number;
  cpuHist: number[];
  gpuHist: number[];
  loadedAt?: number;
}

export interface ForgeRunSummary {
  slug: string;
  artifacts: string[];
  latestVerdict?: string;
}

export interface ForgeTabData {
  activeProfile?: string;
  profiles: string[];
  models: Partial<Record<Phase, string>>;
  providers: Partial<Record<Phase, string>>;
  thinking: Partial<Record<Phase, string>>;
  autotune?: string;
  tddMode?: string;
  roundsCap?: number;
  baseBranch?: string;
  runs: ForgeRunSummary[];
  loadedAt?: number;
}

export interface EddDecisionItem {
  id: string;
  kind: string;
  question: string;
  suggested?: string;
  test?: string;
}

export interface EddBacklogItem {
  n: number;
  title: string;
  status: "open" | "closed" | "pending";
  slug?: string;
}

export interface EddStorySnapshot {
  slug: string;
  title: string;
  n: number | null;
  open: boolean;
  approved: boolean;
  tests: { total: number; green: number; sealed: number; pending: number };
  openStep: string;
  decisions: EddDecisionItem[];
  demo: number | null;
  perito: { findings: number; sealsOk: boolean; green: boolean } | null;
  presence: string;
}

export interface EddTabData {
  hasEdd: boolean;
  root?: string;
  presence?: string;
  presenceLocal?: boolean;
  counts: { opened: number; closed: number };
  story?: EddStorySnapshot;
  backlog: EddBacklogItem[];
  loadedAt?: number;
}

export interface ModelGroup {
  key: string;
  label: string;
  prefix: string;
  colorKey: "red" | "lime" | "amber" | "pink" | "orange" | "cyan" | "violet";
  models: string[];
}

export interface ModelsTabData {
  source: "cpam" | "registry" | "none";
  ids: string[];
  emails: Record<string, string>;
  groups: ModelGroup[];
  error?: string;
  loadedAt?: number;
}

export interface OrqWorkerItem {
  nombre: string;
  tipo: string;
  estado: string;
  avance: number;
  avanceNota: string;
  tiempo: string;
  modelo: string;
  actividad: string;
  teNecesita: boolean;
  corte: boolean;
  cuenta?: string;
}

export interface OrqTabData {
  available: boolean;
  ws?: number;
  tema?: string;
  frentes: Array<{ proyecto: string; texto: string }>;
  workers: OrqWorkerItem[];
  tandasCount: number;
  lastTanda?: { pedido: string; costo?: number; workers: number };
  diskFreePct?: number;
  topeAbiertos?: number;
  topeMax?: number;
  error?: string;
  loadedAt?: number;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

export function dayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function clampPct(v: unknown): number | null {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, n));
}

export function pushHistorySample(hist: number[], value: unknown, maxLen = MAX_HW_HISTORY): number[] {
  const pct = clampPct(value);
  if (pct === null) return hist;
  const next = hist.length >= maxLen ? hist.slice(hist.length - maxLen + 1) : hist.slice();
  next.push(Math.round(pct));
  return next;
}

async function safeExecFile(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeout?: number } = {},
): Promise<{ ok: boolean; code: number | string; stdout: string; stderr: string; enoent?: boolean }> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd: opts.cwd,
      timeout: opts.timeout ?? 2500,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    });
    return { ok: true, code: 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") };
  } catch (err) {
    const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      code: e?.code ?? 1,
      stdout: String(e?.stdout ?? ""),
      stderr: String(e?.stderr ?? e?.message ?? ""),
      enoent: e?.code === "ENOENT",
    };
  }
}

async function readTextSafe(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// 1. GIT parsers & async reader
// ---------------------------------------------------------------------------

export interface GitPorcelain2Status {
  branch?: string;
  upstream?: string;
  ahead: number;
  behind: number;
  dirtyCount: number;
}

export function parseGitStatusPorcelain2(stdout: string): GitPorcelain2Status {
  let branch: string | undefined;
  let upstream: string | undefined;
  let ahead = 0;
  let behind = 0;
  let dirtyCount = 0;
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith("# branch.head ")) {
      const val = line.slice("# branch.head ".length).trim();
      branch = val === "(detached)" ? "HEAD" : val || undefined;
    } else if (line.startsWith("# branch.upstream ")) {
      upstream = line.slice("# branch.upstream ".length).trim() || undefined;
    } else if (line.startsWith("# branch.ab ")) {
      const m = line.match(/\+(\d+)\s+-(\d+)/);
      if (m) {
        ahead = Number(m[1]) || 0;
        behind = Number(m[2]) || 0;
      }
    } else if (!line.startsWith("#")) {
      dirtyCount += 1;
    }
  }
  return { branch, upstream, ahead, behind, dirtyCount };
}

export function compactGitRel(raw: string | undefined): string {
  const s = String(raw ?? "").trim().replace(/\s+ago$/, "");
  const m = /^(\d+)\s+([a-z]+)/i.exec(s);
  if (!m) return s.slice(0, 7);
  const n = m[1];
  const unit = m[2].toLowerCase();
  if (unit.startsWith("sec")) return `${n}s`;
  if (unit.startsWith("min")) return `${n}m`;
  if (unit.startsWith("hour")) return `${n}h`;
  if (unit.startsWith("day")) return `${n}d`;
  if (unit.startsWith("week")) return `${n}sem`;
  if (unit.startsWith("month")) return `${n}mes`;
  if (unit.startsWith("year")) return `${n}a`;
  return `${n}${unit.slice(0, 2)}`;
}

export function parseGitLog(stdout: string): GitCommitItem[] {
  const out: GitCommitItem[] = [];
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split("\x1f");
    if (parts.length < 2) continue;
    out.push({
      hash: (parts[0] ?? "").trim(),
      subject: (parts[1] ?? "").trim(),
      rel: compactGitRel(parts[2]),
      author: (parts[3] ?? "").trim(),
    });
  }
  return out;
}

export function parseCommitDays(stdout: string): Record<string, number> {
  const days: Record<string, number> = {};
  for (const raw of String(stdout ?? "").split(/\r?\n/)) {
    const d = raw.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    days[d] = (days[d] ?? 0) + 1;
  }
  return days;
}

export function computeCommitStats(
  days: Record<string, number>,
  weeks: number,
  nowMs: number = Date.now(),
): { total: number; streak: number; today: number } {
  const todayDate = new Date(nowMs);
  let total = 0;
  for (let i = 0; i < weeks * 7; i++) {
    total += days[dayKey(new Date(todayDate.getTime() - i * 86_400_000))] ?? 0;
  }
  const todayCount = days[dayKey(todayDate)] ?? 0;
  let streak = 0;
  for (let i = todayCount > 0 ? 0 : 1; i < 400; i++) {
    const count = days[dayKey(new Date(todayDate.getTime() - i * 86_400_000))] ?? 0;
    if (count <= 0) break;
    streak += 1;
  }
  return { total, streak, today: todayCount };
}

export function isGitHubRemote(url: string | undefined): boolean {
  return /github\.com[:/]/i.test(String(url ?? "").trim());
}

export function classifyCheckRollup(rollup: unknown): PrCheckState {
  if (!Array.isArray(rollup) || rollup.length === 0) return "none";
  let hasPending = false;
  for (const item of rollup) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const conclusion = String(r.conclusion ?? r.state ?? "").toUpperCase();
    const status = String(r.status ?? "").toUpperCase();
    if (["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"].includes(conclusion)) {
      return "fail";
    }
    if (["IN_PROGRESS", "QUEUED", "PENDING", "EXPECTED", "WAITING"].includes(status) || conclusion === "PENDING") {
      hasPending = true;
    }
  }
  return hasPending ? "pending" : "ok";
}

export function parseGhPrs(stdout: string): GitPrItem[] {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout || "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: GitPrItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const pr = item as Record<string, unknown>;
    const number = typeof pr.number === "number" ? pr.number : Number(pr.number);
    if (!Number.isFinite(number)) continue;
    const authorObj = pr.author as Record<string, unknown> | undefined;
    out.push({
      number,
      title: String(pr.title ?? "").trim(),
      isDraft: Boolean(pr.isDraft),
      reviewDecision: String(pr.reviewDecision ?? ""),
      checkState: classifyCheckRollup(pr.statusCheckRollup),
      author: typeof authorObj?.login === "string" ? authorObj.login : "",
    });
  }
  return out;
}

const PR_TTL_MS = 180_000;
const HEAT_TTL_MS = 300_000;

export async function defaultReadGitTabData(
  cwdHint: string | undefined,
  prev?: GitTabData,
  opts: { forcePrs?: boolean; now?: number } = {},
): Promise<GitTabData> {
  const cwd = cwdHint || process.cwd();
  const now = opts.now ?? Date.now();
  const rootRes = await safeExecFile("git", ["rev-parse", "--show-toplevel"], { cwd, timeout: 1500 });
  if (!rootRes.ok || !rootRes.stdout.trim()) {
    return {
      inRepo: false,
      ahead: 0,
      behind: 0,
      commits: [],
      commitDays: {},
      prs: [],
      prsLoaded: true,
      loadedAt: now,
    };
  }
  const root = rootRes.stdout.trim();

  const [statusRes, logRes, headRes, remoteRes] = await Promise.all([
    safeExecFile("git", ["status", "--porcelain=2", "--branch"], { cwd: root, timeout: 2000 }),
    safeExecFile("git", ["log", "-6", "--format=%h%x1f%s%x1f%ar%x1f%an"], { cwd: root, timeout: 2000 }),
    safeExecFile("git", ["rev-parse", "HEAD"], { cwd: root, timeout: 1500 }),
    safeExecFile("git", ["config", "--get", "remote.origin.url"], { cwd: root, timeout: 1500 }),
  ]);

  const parsedStatus = statusRes.ok ? parseGitStatusPorcelain2(statusRes.stdout) : { ahead: 0, behind: 0, dirtyCount: 0 };
  const commits = logRes.ok ? parseGitLog(logRes.stdout) : [];
  const headSha = headRes.ok ? headRes.stdout.trim() : undefined;
  const remoteUrl = remoteRes.ok ? remoteRes.stdout.trim() : "";

  let commitDays = prev?.root === root ? prev.commitDays : {};
  let heatAt = prev?.root === root ? prev.heatAt : undefined;
  const needHeat = !heatAt || now - heatAt > HEAT_TTL_MS || prev?.headSha !== headSha || prev?.root !== root;
  if (needHeat) {
    const emailRes = await safeExecFile("git", ["config", "--get", "user.email"], { cwd: root, timeout: 1200 });
    const email = emailRes.ok ? emailRes.stdout.trim() : "";
    let heatRes = email
      ? await safeExecFile("git", ["log", "--all", "--since=16.weeks", "--format=%ad", "--date=short", `--author=${email}`], {
          cwd: root,
          timeout: 3500,
        })
      : { ok: false, stdout: "" };
    let days = heatRes.ok ? parseCommitDays(heatRes.stdout) : {};
    if (Object.keys(days).length === 0) {
      heatRes = await safeExecFile("git", ["log", "--all", "--since=16.weeks", "--format=%ad", "--date=short"], {
        cwd: root,
        timeout: 3500,
      });
      days = heatRes.ok ? parseCommitDays(heatRes.stdout) : {};
    }
    commitDays = days;
    heatAt = now;
  }

  let prs = prev?.root === root ? prev.prs : [];
  let prError = prev?.root === root ? prev.prError : undefined;
  let prsLoaded = prev?.root === root ? prev.prsLoaded : false;
  let prsAt = prev?.root === root ? prev.prsAt : undefined;
  const needPrs = Boolean(opts.forcePrs) || !prsAt || now - prsAt > PR_TTL_MS || prev?.root !== root;
  if (needPrs) {
    if (!isGitHubRemote(remoteUrl)) {
      prs = [];
      prError = remoteUrl ? "remote no es GitHub" : "sin remote origin";
      prsLoaded = true;
      prsAt = now;
    } else {
      const prRes = await safeExecFile(
        "gh",
        [
          "pr",
          "list",
          "--state",
          "open",
          "--limit",
          "8",
          "--json",
          "number,title,reviewDecision,isDraft,statusCheckRollup,author",
        ],
        { cwd: root, timeout: 6000 },
      );
      prsAt = now;
      prsLoaded = true;
      if (prRes.ok) {
        prs = parseGhPrs(prRes.stdout);
        prError = undefined;
      } else if (prRes.enoent) {
        prs = [];
        prError = "gh no instalado";
      } else {
        prError = (prRes.stderr.split(/\r?\n/)[0] || "gh falló").trim().slice(0, 48);
      }
    }
  }

  return {
    inRepo: true,
    root,
    branch: parsedStatus.branch,
    upstream: parsedStatus.upstream,
    ahead: parsedStatus.ahead,
    behind: parsedStatus.behind,
    dirtyCount: parsedStatus.dirtyCount,
    commits,
    commitDays,
    prs,
    prError,
    prsLoaded,
    loadedAt: now,
    prsAt,
    heatAt,
    headSha,
  };
}

// ---------------------------------------------------------------------------
// 2. HW parsers & async reader (CPU, RAM, nvidia-smi GPU/VRAM)
// ---------------------------------------------------------------------------

export function parseMeminfo(text: string): RamSnapshot | undefined {
  let totalKb = 0;
  let availKb = 0;
  let freeKb = 0;
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const mTotal = /^MemTotal:\s+(\d+)\s+kB/.exec(line);
    if (mTotal) totalKb = Number(mTotal[1]);
    const mAvail = /^MemAvailable:\s+(\d+)\s+kB/.exec(line);
    if (mAvail) availKb = Number(mAvail[1]);
    const mFree = /^MemFree:\s+(\d+)\s+kB/.exec(line);
    if (mFree) freeKb = Number(mFree[1]);
  }
  if (totalKb <= 0) return undefined;
  const available = availKb > 0 ? availKb : freeKb;
  const usedKb = Math.max(0, totalKb - available);
  const totalGb = totalKb / (1024 * 1024);
  const usedGb = usedKb / (1024 * 1024);
  const pct = Math.max(0, Math.min(100, Math.round((usedKb / totalKb) * 100)));
  return { usedGb, totalGb, pct };
}

export function parseNvidiaSmiCsv(stdout: string): GpuSnapshot | undefined {
  const firstLine = String(stdout ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!firstLine) return undefined;
  const parts = firstLine.split(",").map((s) => s.trim());
  if (parts.length < 5) return undefined;
  const name = parts[0].replace(/^NVIDIA\s+(GeForce\s+)?/i, "").trim() || "GPU";
  const util = clampPct(parts[1]) ?? 0;
  const tempNum = Number(parts[2]);
  const temp = Number.isFinite(tempNum) ? Math.round(tempNum) : null;
  const usedMiB = Number(parts[3]);
  const totalMiB = Number(parts[4]);
  if (!Number.isFinite(usedMiB) || !Number.isFinite(totalMiB) || totalMiB <= 0) return undefined;
  const vramUsedGb = usedMiB / 1024;
  const vramTotalGb = totalMiB / 1024;
  const vramPct = Math.max(0, Math.min(100, Math.round((usedMiB / totalMiB) * 100)));
  return { name, util: Math.round(util), temp, vramUsedGb, vramTotalGb, vramPct };
}

export function cleanCpuModel(raw: string | undefined): string {
  const s = String(raw ?? "")
    .replace(/\b(AMD|Intel\(R\)|Core\(TM\)|Processor|CPU|12-Core|16-Core|8-Core|6-Core|\d+-Core)\b/gi, " ")
    .replace(/@.*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return s || "CPU";
}

interface CpuTotals {
  idle: number;
  total: number;
}

function sampleCpuTotals(): CpuTotals {
  const list = cpus();
  let idle = 0;
  let total = 0;
  for (const c of list) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

export function createHwReader(): (prev?: HwTabData, now?: number) => Promise<HwTabData> {
  let lastCpu: CpuTotals | undefined;
  let nvidiaMissing = false;

  return async (prev?: HwTabData, nowMs: number = Date.now()): Promise<HwTabData> => {
    const cpuList = cpus();
    const cores = cpuList.length || 1;
    const model = cleanCpuModel(cpuList[0]?.model);
    const curCpu = sampleCpuTotals();
    let cpuPct: number;
    if (lastCpu && curCpu.total > lastCpu.total) {
      const dTotal = curCpu.total - lastCpu.total;
      const dIdle = curCpu.idle - lastCpu.idle;
      cpuPct = Math.max(0, Math.min(100, Math.round(((dTotal - dIdle) / dTotal) * 100)));
    } else {
      const l1 = loadavg()[0] ?? 0;
      cpuPct = Math.max(0, Math.min(100, Math.round((l1 / cores) * 100)));
    }
    lastCpu = curCpu;

    const meminfoText = await readTextSafe("/proc/meminfo");
    let ram = meminfoText ? parseMeminfo(meminfoText) : undefined;
    if (!ram) {
      const tot = totalmem();
      const used = Math.max(0, tot - freemem());
      ram = {
        usedGb: used / (1024 ** 3),
        totalGb: tot / (1024 ** 3),
        pct: tot > 0 ? Math.round((used / tot) * 100) : 0,
      };
    }

    let gpu: GpuSnapshot | null = prev?.gpu ?? null;
    if (!nvidiaMissing) {
      const nv = await safeExecFile(
        "nvidia-smi",
        ["--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
        { timeout: 2000 },
      );
      if (nv.ok) {
        gpu = parseNvidiaSmiCsv(nv.stdout) ?? null;
      } else if (nv.enoent) {
        nvidiaMissing = true;
        gpu = null;
      }
    }

    const load = loadavg();
    const cpuHist = pushHistorySample(prev?.cpuHist ?? [], cpuPct);
    const gpuHist = gpu ? pushHistorySample(prev?.gpuHist ?? [], gpu.util) : (prev?.gpuHist ?? []);

    return {
      cpu: { model, cores, pct: cpuPct },
      ram,
      gpu,
      gpuUnavailable: nvidiaMissing,
      host: hostname(),
      load: [load[0] ?? 0, load[1] ?? 0, load[2] ?? 0],
      uptimeSec: Math.floor(uptime()),
      cpuHist,
      gpuHist,
      loadedAt: nowMs,
    };
  };
}

// ---------------------------------------------------------------------------
// 3. FORGE config & runs reader (~/.pi/zero.json + <cwd>/.sdd/)
// ---------------------------------------------------------------------------

export function parseZeroJsonForForge(rawText: string | undefined): Pick<
  ForgeTabData,
  "activeProfile" | "profiles" | "models" | "providers" | "thinking" | "autotune"
> {
  const empty = { profiles: [] as string[], models: {}, providers: {}, thinking: {} };
  if (!rawText) return empty;
  let raw: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return empty;
    raw = parsed as Record<string, unknown>;
  } catch {
    return empty;
  }
  const activeProfile = typeof raw.activeProfile === "string" && raw.activeProfile.trim() ? raw.activeProfile.trim() : undefined;
  const profilesObj = raw.profiles && typeof raw.profiles === "object" && !Array.isArray(raw.profiles)
    ? (raw.profiles as Record<string, unknown>)
    : {};
  const profiles = Object.keys(profilesObj).sort();

  const pickPhaseMap = (src: unknown): Partial<Record<Phase, string>> => {
    const out: Partial<Record<Phase, string>> = {};
    if (!src || typeof src !== "object" || Array.isArray(src)) return out;
    const obj = src as Record<string, unknown>;
    for (const ph of PHASES) {
      if (typeof obj[ph] === "string" && obj[ph].trim()) out[ph] = obj[ph].trim();
    }
    return out;
  };

  return {
    activeProfile,
    profiles,
    models: pickPhaseMap(raw.models),
    providers: pickPhaseMap(raw.providers),
    thinking: pickPhaseMap(raw.thinking),
    autotune: typeof raw.autotune === "string" ? raw.autotune : undefined,
  };
}

export async function defaultReadForgeTabData(
  cwdHint: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  nowMs: number = Date.now(),
): Promise<ForgeTabData> {
  const cwd = cwdHint || process.cwd();
  const zeroJsonPath = env.ZERO_CONFIG_PATH || join(homedir(), ".pi", "zero.json");
  const [zeroRaw, sddCfgRaw] = await Promise.all([
    readTextSafe(zeroJsonPath),
    readTextSafe(join(cwd, ".sdd", "config.json")),
  ]);
  const base = parseZeroJsonForForge(zeroRaw);

  let tddMode: string | undefined;
  let roundsCap: number | undefined;
  let baseBranch: string | undefined;
  if (sddCfgRaw) {
    try {
      const cfg = JSON.parse(sddCfgRaw) as Record<string, unknown>;
      const tdd = cfg.tdd as Record<string, unknown> | undefined;
      const rounds = cfg.rounds as Record<string, unknown> | undefined;
      const git = cfg.git as Record<string, unknown> | undefined;
      if (typeof tdd?.mode === "string") tddMode = tdd.mode;
      if (typeof rounds?.cap === "number" && Number.isFinite(rounds.cap)) roundsCap = Math.floor(rounds.cap);
      if (typeof git?.baseBranch === "string") baseBranch = git.baseBranch;
    } catch {
      // ignore invalid .sdd/config.json
    }
  }

  const runs: ForgeRunSummary[] = [];
  try {
    const entries = await readdir(join(cwd, ".sdd"), { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (ent.name === "specs" || ent.name === "archive" || ent.name.startsWith(".")) continue;
      const runDir = join(cwd, ".sdd", ent.name);
      let artifacts: string[] = [];
      try {
        artifacts = (await readdir(runDir)).filter((f) => f.endsWith(".md") || f.endsWith(".json")).sort();
      } catch {
        artifacts = [];
      }
      let latestVerdict: string | undefined;
      const roundsRaw = await readTextSafe(join(runDir, "rounds.json"));
      if (roundsRaw) {
        try {
          const parsed = JSON.parse(roundsRaw) as { rounds?: Array<{ verdict?: string }> };
          const last = Array.isArray(parsed?.rounds) ? parsed.rounds.at(-1) : undefined;
          if (typeof last?.verdict === "string") latestVerdict = last.verdict;
        } catch {
          // ignore
        }
      }
      runs.push({ slug: ent.name, artifacts, latestVerdict });
      if (runs.length >= 5) break;
    }
  } catch {
    // no .sdd/ dir in cwd
  }

  return {
    ...base,
    tddMode,
    roundsCap,
    baseBranch,
    runs,
    loadedAt: nowMs,
  };
}

// ---------------------------------------------------------------------------
// 4. EDD parsers & async reader (<root>/.edd/)
// ---------------------------------------------------------------------------

export function parseEddJsonl(raw: string | undefined): Array<Record<string, unknown>> {
  if (typeof raw !== "string") return [];
  const out: Array<Record<string, unknown>> = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        out.push(parsed as Record<string, unknown>);
      }
    } catch {
      // ignore malformed line
    }
  }
  return out;
}

export function eddCounts(index: ReadonlyArray<Record<string, unknown>>): { opened: number; closed: number } {
  const closed = new Set<string>();
  let opened = 0;
  for (const e of index) {
    const p = (e.payload as Record<string, unknown> | undefined) ?? {};
    if (e.type === "story_opened") opened += 1;
    else if (e.type === "story_closed" && typeof p.slug === "string" && p.slug) closed.add(p.slug);
  }
  return { opened, closed: closed.size };
}

export function eddActiveSlug(index: ReadonlyArray<Record<string, unknown>>): string {
  const closed = new Set<string>();
  const opened: string[] = [];
  for (const e of index) {
    const p = (e.payload as Record<string, unknown> | undefined) ?? {};
    if (e.type === "story_opened" && typeof p.slug === "string" && p.slug) opened.push(p.slug);
    else if (e.type === "story_closed" && typeof p.slug === "string" && p.slug) closed.add(p.slug);
  }
  for (let i = opened.length - 1; i >= 0; i--) {
    if (!closed.has(opened[i])) return opened[i];
  }
  return opened[opened.length - 1] ?? "";
}

export function parseEddStory(slug: string, entries: ReadonlyArray<Record<string, unknown>>): EddStorySnapshot {
  const v: EddStorySnapshot = {
    slug,
    title: "",
    n: null,
    open: true,
    approved: false,
    tests: { total: 0, green: 0, sealed: 0, pending: 0 },
    openStep: "",
    decisions: [],
    demo: null,
    perito: null,
    presence: "",
  };
  const tests = new Map<string, { status: "pending" | "sealed" | "green" }>();
  const unseals = new Map<string, string>();
  const queued = new Map<string, EddDecisionItem>();
  const answered = new Set<string>();

  for (const e of entries) {
    const p = (e.payload as Record<string, unknown> | undefined) ?? {};
    switch (e.type) {
      case "story_opened":
        v.title = String(p.text ?? p.title ?? v.title);
        if (typeof p.n === "number") v.n = p.n;
        if (typeof e.presence === "string" && e.presence) v.presence = e.presence;
        break;
      case "pact_proposed":
        tests.clear();
        if (Array.isArray(p.tests)) {
          for (const x of p.tests) {
            const name = (x as Record<string, unknown> | undefined)?.name;
            if (typeof name === "string" && name) tests.set(name, { status: "pending" });
          }
        }
        break;
      case "pact_approved":
        v.approved = true;
        break;
      case "pact_changed":
        if (p.op === "add" && typeof p.name === "string" && !tests.has(p.name)) {
          tests.set(p.name, { status: "pending" });
        } else if (p.op === "drop" && typeof p.name === "string") {
          tests.delete(p.name);
        }
        break;
      case "test_sealed":
        if (p.kind !== "demo" && typeof p.name === "string") {
          const item = tests.get(p.name);
          if (item) item.status = "sealed";
        }
        break;
      case "step_opened":
        if (typeof p.test === "string") v.openStep = p.test;
        break;
      case "step_closed":
        if (typeof p.test === "string") {
          const item = tests.get(p.test);
          if (item) item.status = "green";
          if (v.openStep === p.test) v.openStep = "";
        }
        break;
      case "test_unsealed":
        if (typeof p.decisionId === "string" && typeof p.name === "string") {
          unseals.set(p.decisionId, p.name);
        } else if (typeof p.name === "string") {
          const item = tests.get(p.name);
          if (item) item.status = "pending";
        }
        break;
      case "decision_queued":
        if (typeof p.id === "string" && p.id) {
          queued.set(p.id, {
            id: p.id,
            kind: String(p.kind ?? "?"),
            question: String(p.question ?? ""),
            suggested: typeof p.suggested === "string" ? p.suggested : undefined,
            test: typeof p.test === "string" ? p.test : undefined,
          });
        }
        break;
      case "decision_answered":
        if (typeof p.id === "string") {
          answered.add(p.id);
          if (p.answer === "allow") {
            const nm = unseals.get(p.id);
            const item = nm ? tests.get(nm) : undefined;
            if (item) item.status = "pending";
          }
        }
        break;
      case "demo_run":
        v.demo = typeof p.exit === "number" ? p.exit : null;
        break;
      case "perito_report": {
        const suite = p.suite as Record<string, unknown> | undefined;
        v.perito = {
          findings: Array.isArray(p.findings) ? p.findings.length : 0,
          sealsOk: Boolean(p.seals_ok),
          green: Boolean(suite?.green),
        };
        break;
      }
      case "presence_changed":
        if (typeof p.to === "string" && p.to) v.presence = p.to;
        break;
      case "story_closed":
        v.open = false;
        break;
    }
  }

  const list = [...tests.values()];
  v.tests = {
    total: list.length,
    green: list.filter((x) => x.status === "green").length,
    sealed: list.filter((x) => x.status === "sealed").length,
    pending: list.filter((x) => x.status === "pending").length,
  };
  v.decisions = [...queued.values()].filter((d) => !answered.has(d.id));
  return v;
}

export function parseEddBacklog(md: string | undefined, index: ReadonlyArray<Record<string, unknown>>): EddBacklogItem[] {
  if (!md) return [];
  const slugs = new Map<number, string>();
  const closed = new Set<string>();
  for (const e of index) {
    const p = (e.payload as Record<string, unknown> | undefined) ?? {};
    const n = typeof p.n === "number" ? p.n : typeof p.storyIndex === "number" ? p.storyIndex : null;
    if (e.type === "story_opened" && typeof p.slug === "string" && n !== null) slugs.set(n, p.slug);
    else if (e.type === "story_closed" && typeof p.slug === "string") closed.add(p.slug);
  }
  const items: EddBacklogItem[] = [];
  for (const line of md.split(/\r?\n/)) {
    const m = /^\s*(\d+)\.\s+(.*)$/.exec(line);
    if (!m) continue;
    const n = Number(m[1]);
    const slug = slugs.get(n);
    const status: EddBacklogItem["status"] = slug ? (closed.has(slug) ? "closed" : "open") : "pending";
    items.push({ n, title: m[2].trim(), status, slug });
  }
  return items;
}

export async function defaultReadEddTabData(cwdHint: string | undefined, nowMs: number = Date.now()): Promise<EddTabData> {
  const cwd = cwdHint || process.cwd();
  let root = cwd;
  const topRes = await safeExecFile("git", ["rev-parse", "--show-toplevel"], { cwd, timeout: 1200 });
  if (topRes.ok && topRes.stdout.trim()) root = topRes.stdout.trim();

  const eddDir = join(root, ".edd");
  let hasEdd = false;
  try {
    await readdir(eddDir);
    hasEdd = true;
  } catch {
    hasEdd = false;
  }
  if (!hasEdd) {
    return { hasEdd: false, root, counts: { opened: 0, closed: 0 }, backlog: [], loadedAt: nowMs };
  }

  const [indexRaw, presenceRaw, cfgRaw, backlogRoot, backlogEdd] = await Promise.all([
    readTextSafe(join(eddDir, "index.jsonl")),
    readTextSafe(join(eddDir, "presence")),
    readTextSafe(join(root, "edd.config.json")),
    readTextSafe(join(root, "BACKLOG.md")),
    readTextSafe(join(eddDir, "BACKLOG.md")),
  ]);

  const index = parseEddJsonl(indexRaw);
  const counts = eddCounts(index);
  const slug = eddActiveSlug(index);
  let story: EddStorySnapshot | undefined;
  if (slug) {
    const ledgerRaw = await readTextSafe(join(eddDir, "stories", slug, "ledger.jsonl"));
    if (ledgerRaw !== undefined) {
      story = parseEddStory(slug, parseEddJsonl(ledgerRaw));
    }
  }

  let cfgPresence = "";
  if (cfgRaw) {
    try {
      const parsed = JSON.parse(cfgRaw) as { presence?: unknown };
      if (typeof parsed?.presence === "string") cfgPresence = parsed.presence;
    } catch {
      // ignore
    }
  }
  const localPresence = presenceRaw?.trim() || "";
  const presence = localPresence || story?.presence || cfgPresence || undefined;
  const backlog = parseEddBacklog(backlogRoot ?? backlogEdd, index);

  return {
    hasEdd: true,
    root,
    presence,
    presenceLocal: Boolean(localPresence),
    counts,
    story,
    backlog,
    loadedAt: nowMs,
  };
}

// ---------------------------------------------------------------------------
// 5. MODELOS (CPAM) grouping & async reader
// ---------------------------------------------------------------------------

const FAMILY_LABEL: Record<string, string> = {
  claude: "Claude",
  gpt: "Codex/GPT",
  glm: "GLM",
  gemini: "Gemini",
  otros: "Otros",
};
const FAMILY_ORDER = Object.keys(FAMILY_LABEL);

export const MDL_BROKEN: Record<string, string> = {
  "nan/glm5.3-flash": "timeout",
  "nan/mimo-v2.6-flash": "timeout",
  "nan/qwen3.6": "timeout",
  "nan/minimax-h3": "401",
  "refuseless/glm-5.3-flash-abliterated": "503",
};

export function splitModelPrefix(id: string): { prefix: string; name: string } {
  const s = String(id ?? "");
  const i = s.indexOf("/");
  return i > 0 ? { prefix: s.slice(0, i), name: s.slice(i + 1) } : { prefix: "", name: s };
}

function modelFamily(name: string): string {
  if (/^claude/.test(name)) return "claude";
  if (/^(gpt|codex|o\d)/.test(name)) return "gpt";
  if (/^glm/.test(name)) return "glm";
  if (/^gemini/.test(name)) return "gemini";
  return "otros";
}

export function modelDimReason(id: string): string {
  if (MDL_BROKEN[id]) return MDL_BROKEN[id];
  return /image|auto-review/.test(splitModelPrefix(id).name) ? "no chat" : "";
}

function modelGroupRank(g: { key: string; prefix: string }): number {
  if (g.prefix === "nan") return 0;
  if (!g.prefix) {
    const idx = FAMILY_ORDER.indexOf(g.key);
    return 1 + (idx >= 0 ? idx : FAMILY_ORDER.length);
  }
  const ag = /^ag(\d*)$/.exec(g.prefix);
  if (ag) return 10 + Number(ag[1] || 1);
  if (g.prefix === "mw") return 2;
  if (g.prefix === "wibond") return 99;
  if (g.prefix === "masia") return 98;
  return 50;
}

function modelGroupColor(prefix: string, key: string): ModelGroup["colorKey"] {
  if (prefix === "wibond" || prefix === "masia") return "red";
  if (prefix === "nan") return "lime";
  if (prefix === "ds") return "amber";
  if (prefix === "refuseless") return "pink";
  if (prefix === "mw") return "orange";
  if (/^ag/.test(prefix)) return "cyan";
  if (key === "claude") return "orange";
  return "violet";
}

export function groupCpamModels(ids: readonly string[], emails: Record<string, string> = {}): ModelGroup[] {
  const by = new Map<string, ModelGroup>();
  for (const rawId of ids) {
    const id = String(rawId ?? "").trim();
    if (!id) continue;
    const { prefix, name } = splitModelPrefix(id);
    const key = prefix ? `p:${prefix}` : modelFamily(name);
    if (!by.has(key)) {
      const email = prefix ? emails[prefix] || "" : "";
      const who = email ? ` · ${email.split("@")[0]}` : "";
      let label: string;
      if (prefix === "nan") label = "NaN";
      else if (prefix === "ds") label = "DeepSeek (API)";
      else if (prefix === "refuseless") label = "Refuseless";
      else if (prefix === "mw") label = "MWAPI (Claude)";
      else if (prefix === "wibond") label = "Wibond (trabajo)";
      else if (prefix === "masia") label = "MásIA (trabajo)";
      else if (/^ag\d*$/.test(prefix)) label = `Google ${prefix}${who}`;
      else if (prefix) label = `${prefix}${who}`;
      else label = FAMILY_LABEL[key] || key;
      by.set(key, {
        key: prefix || key,
        label,
        prefix,
        colorKey: modelGroupColor(prefix, prefix || key),
        models: [],
      });
    }
    const grp = by.get(key)!;
    if (!grp.models.includes(id)) grp.models.push(id);
  }
  const out = [...by.values()];
  for (const g of out) g.models.sort();
  return out.sort((a, b) => modelGroupRank(a) - modelGroupRank(b) || a.key.localeCompare(b.key));
}

export function parseCpamModelsPayload(payload: unknown): string[] {
  const list = (payload as { data?: unknown } | undefined)?.data;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of list) {
    const id = typeof (item as { id?: unknown })?.id === "string" ? (item as { id: string }).id.trim() : "";
    if (id && SAFE_MODEL_ID_RE.test(id) && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

async function readCpamEmails(homeDir: string): Promise<Record<string, string>> {
  const dir = join(homeDir, ".cli-proxy-api");
  const emails: Record<string, string> = {};
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith(".json"));
  } catch {
    return emails;
  }
  for (const name of names) {
    const raw = await readTextSafe(join(dir, name));
    if (!raw) continue;
    try {
      const j = JSON.parse(raw) as Record<string, unknown>;
      if (j?.disabled === true) continue;
      const prefix = typeof j?.prefix === "string" ? j.prefix.trim() : "";
      const email = typeof j?.email === "string" ? j.email.trim() : "";
      if (prefix && email && !emails[prefix]) emails[prefix] = email;
    } catch {
      // ignore invalid json
    }
  }
  return emails;
}

export async function defaultReadModelsTabData(
  fallbackIds: readonly string[] = [],
  nowMs: number = Date.now(),
): Promise<ModelsTabData> {
  const homeDir = homedir();
  const emails = await readCpamEmails(homeDir);
  const keyBin = join(homeDir, ".local", "bin", "claude-go-key");
  const keyRes = await safeExecFile(keyBin, [], { timeout: 2500 });
  const key = keyRes.ok ? keyRes.stdout.trim() : "";

  if (key) {
    try {
      const res = await fetch(`${CPAM_URL}/v1/models`, {
        method: "GET",
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const json = await res.json();
        const ids = parseCpamModelsPayload(json);
        if (ids.length > 0) {
          return {
            source: "cpam",
            ids,
            emails,
            groups: groupCpamModels(ids, emails),
            loadedAt: nowMs,
          };
        }
      }
    } catch {
      // fall through to registry fallback
    }
  }

  const fb = [...new Set(fallbackIds.filter((id) => typeof id === "string" && id.trim()))];
  if (fb.length > 0) {
    return {
      source: "registry",
      ids: fb,
      emails,
      groups: groupCpamModels(fb, emails),
      error: key ? "CPAM offline · usando registry" : "sin claude-go-key · registry",
      loadedAt: nowMs,
    };
  }

  return {
    source: "none",
    ids: [],
    emails,
    groups: [],
    error: key ? "CPAM no respondió (127.0.0.1:8317)" : "CPAM no configurado",
    loadedAt: nowMs,
  };
}

// ---------------------------------------------------------------------------
// 6. ORQ parser & async reader (`orq estado`)
// ---------------------------------------------------------------------------

export function parseOrqEstado(stdout: string, nowMs: number = Date.now()): OrqTabData | undefined {
  let raw: Record<string, unknown>;
  try {
    const parsed = JSON.parse(stdout);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    raw = parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }

  const workersRaw = Array.isArray(raw.workers) ? raw.workers : [];
  const workers: OrqWorkerItem[] = [];
  for (const w of workersRaw) {
    if (!w || typeof w !== "object") continue;
    const item = w as Record<string, unknown>;
    const nombre = typeof item.nombre === "string" ? item.nombre : "";
    if (!nombre) continue;
    workers.push({
      nombre,
      tipo: typeof item.tipo === "string" ? item.tipo : "worker",
      estado: typeof item.estado === "string" ? item.estado : "unknown",
      avance: typeof item.avance === "number" && Number.isFinite(item.avance) ? Math.max(0, Math.min(100, Math.round(item.avance))) : 0,
      avanceNota: typeof item.avance_nota === "string" ? item.avance_nota : "",
      tiempo: typeof item.tiempo === "string" ? item.tiempo : "",
      modelo: typeof item.modelo === "string" ? item.modelo : "",
      actividad: typeof item.actividad === "string" ? item.actividad : "",
      teNecesita: Boolean(item.te_necesita),
      corte: Boolean(item.corte),
      cuenta: typeof item.cuenta === "string" ? item.cuenta : undefined,
    });
  }
  const rankWorker = (w: OrqWorkerItem): number => {
    if (w.teNecesita || w.corte) return 0;
    if (w.estado === "working" || w.estado === "running") return 1;
    if (w.estado === "idle" || w.estado === "waiting") return 2;
    return 3;
  };
  workers.sort((a, b) => rankWorker(a) - rankWorker(b) || a.nombre.localeCompare(b.nombre));

  const frentesRaw = Array.isArray(raw.frentes) ? raw.frentes : [];
  const frentes = frentesRaw
    .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === "object"))
    .slice(0, 3)
    .map((f) => ({
      proyecto: String(f.proyecto ?? ""),
      texto: String(f.texto ?? ""),
    }));

  const tandasRaw = Array.isArray(raw.ultimas_tandas) ? raw.ultimas_tandas : [];
  const firstTanda = tandasRaw[0] as Record<string, unknown> | undefined;
  const lastTanda = firstTanda
    ? {
        pedido: String(firstTanda.pedido ?? ""),
        costo: typeof firstTanda.costo === "number" ? firstTanda.costo : undefined,
        workers: Array.isArray(firstTanda.workers) ? firstTanda.workers.length : 0,
      }
    : undefined;

  const disco = raw.disco as Record<string, unknown> | undefined;
  const topeWs = raw.tope_ws as Record<string, unknown> | undefined;

  return {
    available: true,
    ws: typeof raw.ws === "number" ? raw.ws : undefined,
    tema: typeof raw.tema === "string" ? raw.tema : undefined,
    frentes,
    workers,
    tandasCount: tandasRaw.length,
    lastTanda,
    diskFreePct: typeof disco?.libre_pct === "number" ? Math.round(disco.libre_pct) : undefined,
    topeAbiertos: typeof topeWs?.abiertos === "number" ? topeWs.abiertos : undefined,
    topeMax: typeof topeWs?.tope === "number" ? topeWs.tope : undefined,
    loadedAt: nowMs,
  };
}

export async function defaultReadOrqTabData(nowMs: number = Date.now()): Promise<OrqTabData> {
  const res = await safeExecFile("orq", ["estado"], { timeout: 2500 });
  if (res.ok) {
    const parsed = parseOrqEstado(res.stdout, nowMs);
    if (parsed) {
      if (parsed.workers.length === 0) {
        const allRes = await safeExecFile("orq", ["estado", "--ws", "todos"], { timeout: 2500 });
        if (allRes.ok) {
          const parsedAll = parseOrqEstado(allRes.stdout, nowMs);
          if (parsedAll && parsedAll.workers.length > 0) return parsedAll;
        }
      }
      return parsed;
    }
  }
  // Fallback: check ~/.local/share/orq directory for basic presence info.
  const orqDir = join(homedir(), ".local", "share", "orq");
  try {
    const entries = await readdir(orqDir, { withFileTypes: true });
    const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => basename(e.name));
    if (res.enoent) {
      return {
        available: false,
        frentes: [],
        workers: [],
        tandasCount: 0,
        error: dirs.length > 0 ? `orq no en PATH (${dirs.length} dirs en ~/.local/share/orq)` : "orq no instalado",
        loadedAt: nowMs,
      };
    }
  } catch {
    // ignore
  }
  return {
    available: false,
    frentes: [],
    workers: [],
    tandasCount: 0,
    error: res.enoent ? "orq no instalado" : "orq estado sin respuesta",
    loadedAt: nowMs,
  };
}
