// JSONL scanner: reads Claude `~/.claude/projects` transcripts and Codex `~/.codex/sessions`
// rollout logs, dedups streaming chunks, and buckets token usage into local-time days.
//
// Port of the essential logic in `CostUsageScanner+Claude.swift` / `CostUsageScanner.swift`
// (Codex path). Fork/resume reconciliation is simplified to per-turn `last_token_usage`
// accumulation, which is faithful for the common single-session case. Owned by Slice D.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import type { DailyEntry, DailyReport, ModelBreakdown, ProjectBreakdown, ProjectSourceBreakdown } from "./models.ts";
import { claudeCostUSD, codexCostUSD, normalizeClaudeModel, normalizeCodexModel } from "./pricing.ts";

type Env = Record<string, string | undefined>;

export const UNKNOWN_PROJECT_NAME = "Unknown project";

/** Clamp a requested history window to the supported 1..365 range. */
export function clampHistoryDays(days: number): number {
  if (!Number.isFinite(days)) return 30;
  return Math.max(1, Math.min(365, Math.trunc(days)));
}

/** Local-time day key `YYYY-MM-DD` for a date (mirrors Swift `CostUsageDayRange.dayKey`). */
export function dayKey(date: Date): string {
  const y = date.getFullYear();
  const m = date.getMonth() + 1;
  const d = date.getDate();
  return `${y.toString().padStart(4, "0")}-${m.toString().padStart(2, "0")}-${d.toString().padStart(2, "0")}`;
}

export interface DayRange {
  /** Display window (inclusive). */
  sinceKey: string;
  untilKey: string;
  /** Scan window, padded ±1 day to tolerate timezone edges. */
  scanSinceKey: string;
  scanUntilKey: string;
}

function addDays(date: Date, delta: number): Date {
  const copy = new Date(date.getTime());
  copy.setDate(copy.getDate() + delta);
  return copy;
}

/** Build a rolling day range: `historyDays` inclusive of `now` (so 30 days = 29 days back). */
export function dayRange(now: Date, historyDays: number): DayRange {
  const clamped = clampHistoryDays(historyDays);
  const since = addDays(now, -(clamped - 1));
  return {
    sinceKey: dayKey(since),
    untilKey: dayKey(now),
    scanSinceKey: dayKey(addDays(since, -1)),
    scanUntilKey: dayKey(addDays(now, 1)),
  };
}

function inRange(key: string, since: string, until: string): boolean {
  return key >= since && key <= until;
}

// ----- root resolution -----

function expandTilde(input: string, home: string): string {
  if (input === "~") return home;
  if (input.startsWith("~/") || input.startsWith("~\\")) return join(home, input.slice(2));
  return input;
}

/** Resolve Claude `projects` roots: $CLAUDE_CONFIG_DIR (comma list) else the XDG + `.claude` defaults. */
export function claudeProjectsRoots(env: Env = process.env, home: string = homedir()): string[] {
  const roots: string[] = [];
  const configDir = env["CLAUDE_CONFIG_DIR"]?.trim();
  if (configDir != null && configDir.length > 0) {
    for (const part of configDir.split(",")) {
      const raw = expandTilde(part.trim(), home);
      if (raw.length === 0) continue;
      roots.push(basename(raw) === "projects" ? raw : join(raw, "projects"));
    }
  } else {
    roots.push(join(home, ".config", "claude", "projects"));
    roots.push(join(home, ".claude", "projects"));
  }
  // Dedup preserving order.
  const seen = new Set<string>();
  return roots.filter((r) => (seen.has(r) ? false : (seen.add(r), true)));
}

/** Resolve the Codex `sessions` root: $CODEX_HOME/sessions else `~/.codex/sessions`. */
export function codexSessionsRoots(env: Env = process.env, home: string = homedir()): string[] {
  const codexHome = env["CODEX_HOME"]?.trim();
  const base = codexHome != null && codexHome.length > 0 ? expandTilde(codexHome, home) : join(home, ".codex");
  const root = isAbsolute(base) || codexHome == null ? join(base, "sessions") : join(home, ".codex", "sessions");
  return [root];
}

// ----- file walking -----

/** Recursively list `*.jsonl` files under a directory (skips hidden dirs). */
export function listJsonlFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  const out: string[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const name = entry.name;
      if (name.startsWith(".")) continue;
      const full = join(dir, name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && name.toLowerCase().endsWith(".jsonl")) {
        out.push(full);
      }
    }
  };
  walk(root);
  return out.sort();
}

function readLines(path: string): string[] {
  try {
    const text = readFileSync(path, "utf8");
    return text.split("\n");
  } catch {
    return [];
  }
}

function toInt(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.round(value));
  if (typeof value === "string") {
    const n = Number(value);
    if (Number.isFinite(n)) return Math.max(0, Math.round(n));
  }
  return 0;
}

function toRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

// ----- Claude -----

interface ClaudeRow {
  dayKey: string;
  model: string;
  timestampMs: number;
  input: number;
  cacheRead: number;
  cacheCreate: number;
  cacheCreate1h: number;
  output: number;
}

function parseClaudeFile(path: string): { keyed: Map<string, ClaudeRow>; unkeyed: ClaudeRow[] } {
  const keyed = new Map<string, ClaudeRow>();
  const unkeyed: ClaudeRow[] = [];

  for (const line of readLines(path)) {
    if (line.length === 0) continue;
    // Cheap pre-filter mirroring the Swift byte-scan gate.
    if (!line.includes('"type":"assistant"') || !line.includes('"usage"')) continue;
    let obj: Record<string, unknown> | null;
    try {
      obj = toRecord(JSON.parse(line));
    } catch {
      continue;
    }
    if (obj == null || obj["type"] !== "assistant") continue;

    const tsText = obj["timestamp"];
    if (typeof tsText !== "string") continue;
    const timestamp = new Date(tsText);
    if (Number.isNaN(timestamp.getTime())) continue;

    const message = toRecord(obj["message"]);
    if (message == null) continue;
    const model = message["model"];
    if (typeof model !== "string") continue;
    const usage = toRecord(message["usage"]);
    if (usage == null) continue;

    const input = toInt(usage["input_tokens"]);
    const cacheCreate = toInt(usage["cache_creation_input_tokens"]);
    const cacheRead = toInt(usage["cache_read_input_tokens"]);
    const output = toInt(usage["output_tokens"]);
    if (input === 0 && cacheCreate === 0 && cacheRead === 0 && output === 0) continue;

    let cacheCreate1h = 0;
    const cacheCreation = toRecord(usage["cache_creation"]);
    if (cacheCreation != null) {
      cacheCreate1h = Math.min(cacheCreate, toInt(cacheCreation["ephemeral_1h_input_tokens"]));
    }

    const row: ClaudeRow = {
      dayKey: dayKey(timestamp),
      model: normalizeClaudeModel(model),
      timestampMs: timestamp.getTime(),
      input,
      cacheRead,
      cacheCreate,
      cacheCreate1h,
      output,
    };

    const messageId = typeof message["id"] === "string" ? (message["id"] as string) : null;
    const requestId = typeof obj["requestId"] === "string" ? (obj["requestId"] as string) : null;
    if (messageId != null && requestId != null) {
      // Streaming chunks share message.id + requestId — keep the last (cumulative) chunk.
      keyed.set(`${messageId}:${requestId}`, row);
    } else {
      unkeyed.push(row);
    }
  }

  return { keyed, unkeyed };
}

interface Packed {
  input: number;
  cacheRead: number;
  cacheCreate: number;
  cacheCreate1h: number;
  output: number;
}

function emptyPacked(): Packed {
  return { input: 0, cacheRead: 0, cacheCreate: 0, cacheCreate1h: 0, output: 0 };
}

function sortedBreakdowns(breakdowns: ModelBreakdown[]): ModelBreakdown[] {
  return [...breakdowns].sort((a, b) => {
    const ac = a.costUSD ?? -1;
    const bc = b.costUSD ?? -1;
    if (ac !== bc) return bc - ac;
    const at = a.totalTokens ?? -1;
    const bt = b.totalTokens ?? -1;
    if (at !== bt) return bt - at;
    return a.modelName > b.modelName ? -1 : a.modelName < b.modelName ? 1 : 0;
  });
}

/** Scan Claude transcripts across roots and build a daily report for the display window. */
export function scanClaude(opts: { roots: string[]; now: Date; historyDays: number }): DailyReport {
  const range = dayRange(opts.now, opts.historyDays);

  // Global dedup across every file by message.id+requestId (last wins); unkeyed rows are kept.
  const keyed = new Map<string, ClaudeRow>();
  const unkeyed: ClaudeRow[] = [];
  for (const root of opts.roots) {
    for (const file of listJsonlFiles(root)) {
      const parsed = parseClaudeFile(file);
      for (const [key, row] of parsed.keyed) keyed.set(key, row);
      unkeyed.push(...parsed.unkeyed);
    }
  }
  const rows = [...[...keyed.keys()].sort().map((k) => keyed.get(k)!), ...unkeyed];

  // Aggregate into day -> model buckets.
  const days = new Map<string, Map<string, Packed>>();
  for (const row of rows) {
    if (!inRange(row.dayKey, range.scanSinceKey, range.scanUntilKey)) continue;
    const models = days.get(row.dayKey) ?? new Map<string, Packed>();
    const packed = models.get(row.model) ?? emptyPacked();
    packed.input += row.input;
    packed.cacheRead += row.cacheRead;
    packed.cacheCreate += row.cacheCreate;
    packed.cacheCreate1h += row.cacheCreate1h;
    packed.output += row.output;
    models.set(row.model, packed);
    days.set(row.dayKey, models);
  }

  return buildReport(days, range, "claude", opts.now);
}

// ----- Codex -----

interface CodexProjectAccumulator {
  path: string | null;
  days: Map<string, Map<string, Packed>>;
}

function parseCodexFile(path: string, days: Map<string, Map<string, Packed>>): { projectPath: string | null; days: Map<string, Map<string, Packed>> } {
  let currentModel: string | null = null;
  let projectPath: string | null = null;
  const fileDays = new Map<string, Map<string, Packed>>();

  const add = (target: Map<string, Map<string, Packed>>, dk: string, model: string, input: number, cached: number, output: number): void => {
    const models = target.get(dk) ?? new Map<string, Packed>();
    const packed = models.get(model) ?? emptyPacked();
    packed.input += input;
    packed.cacheRead += cached;
    packed.output += output;
    models.set(model, packed);
    target.set(dk, models);
  };

  for (const line of readLines(path)) {
    if (line.length === 0) continue;
    let obj: Record<string, unknown> | null;
    try {
      obj = toRecord(JSON.parse(line));
    } catch {
      continue;
    }
    if (obj == null) continue;
    const type = obj["type"];

    if (type === "session_meta") {
      const payload = toRecord(obj["payload"]);
      if (payload != null && projectPath == null) {
        const cwd = payload["cwd"];
        if (typeof cwd === "string" && cwd.length > 0) projectPath = cwd;
      }
      continue;
    }

    if (type === "turn_context") {
      const payload = toRecord(obj["payload"]);
      if (payload != null) {
        if (typeof payload["model"] === "string") {
          currentModel = payload["model"] as string;
        } else {
          const info = toRecord(payload["info"]);
          if (info != null && typeof info["model"] === "string") currentModel = info["model"] as string;
        }
      }
      continue;
    }

    if (type !== "event_msg") continue;
    const payload = toRecord(obj["payload"]);
    if (payload == null || payload["type"] !== "token_count") continue;
    const info = toRecord(payload["info"]);
    if (info == null) continue;

    const tsText = obj["timestamp"];
    if (typeof tsText !== "string") continue;
    const timestamp = new Date(tsText);
    if (Number.isNaN(timestamp.getTime())) continue;

    const last = toRecord(info["last_token_usage"]);
    if (last == null) continue;
    const input = toInt(last["input_tokens"]);
    const cached = toInt(last["cached_input_tokens"] ?? last["cache_read_input_tokens"]);
    const output = toInt(last["output_tokens"]);
    if (input === 0 && cached === 0 && output === 0) continue;

    const modelFromInfo = typeof info["model"] === "string" ? (info["model"] as string) : null;
    const model = normalizeCodexModel(currentModel ?? modelFromInfo ?? "gpt-5");
    const dk = dayKey(timestamp);
    add(fileDays, dk, model, input, cached, output);
    add(days, dk, model, input, cached, output);
  }

  return { projectPath, days: fileDays };
}

/** Scan Codex rollout logs; returns the merged report plus per-project breakdowns. */
export function scanCodex(opts: { roots: string[]; now: Date; historyDays: number }): { report: DailyReport; projects: ProjectBreakdown[] } {
  const range = dayRange(opts.now, opts.historyDays);
  const days = new Map<string, Map<string, Packed>>();
  const projectsByPath = new Map<string, CodexProjectAccumulator>();

  for (const root of opts.roots) {
    for (const file of listJsonlFiles(root)) {
      const parsed = parseCodexFile(file, days);
      if (parsed.days.size === 0) continue;
      const key = parsed.projectPath ?? "";
      const acc = projectsByPath.get(key) ?? { path: parsed.projectPath, days: new Map<string, Map<string, Packed>>() };
      for (const [dk, models] of parsed.days) {
        const target = acc.days.get(dk) ?? new Map<string, Packed>();
        for (const [model, packed] of models) {
          const merged = target.get(model) ?? emptyPacked();
          merged.input += packed.input;
          merged.cacheRead += packed.cacheRead;
          merged.output += packed.output;
          target.set(model, merged);
        }
        acc.days.set(dk, target);
      }
      projectsByPath.set(key, acc);
    }
  }

  const report = buildReport(days, range, "codex", opts.now);
  const projects = [...projectsByPath.values()]
    .map((acc): ProjectBreakdown => {
      const projectReport = buildReport(acc.days, range, "codex", opts.now);
      const name = acc.path != null ? basename(acc.path) || acc.path : UNKNOWN_PROJECT_NAME;
      const source: ProjectSourceBreakdown = {
        name,
        path: acc.path,
        totalTokens: projectReport.summary?.totalTokens ?? null,
        totalCostUSD: projectReport.summary?.totalCostUSD ?? null,
        daily: projectReport.data,
        modelBreakdowns: projectModelBreakdowns(projectReport.data),
      };
      return {
        name,
        path: acc.path,
        totalTokens: projectReport.summary?.totalTokens ?? null,
        totalCostUSD: projectReport.summary?.totalCostUSD ?? null,
        daily: projectReport.data,
        modelBreakdowns: projectModelBreakdowns(projectReport.data),
        sources: [source],
      };
    })
    .filter((p) => p.daily.length > 0)
    .sort((a, b) => {
      const ac = a.totalCostUSD ?? -1;
      const bc = b.totalCostUSD ?? -1;
      if (ac !== bc) return bc - ac;
      const at = a.totalTokens ?? -1;
      const bt = b.totalTokens ?? -1;
      if (at !== bt) return bt - at;
      return a.name.localeCompare(b.name);
    });

  return { report, projects };
}

function projectModelBreakdowns(entries: DailyEntry[]): ModelBreakdown[] | null {
  const acc = new Map<string, { cost: number; sawCost: boolean; tokens: number; sawTokens: boolean }>();
  for (const entry of entries) {
    for (const b of entry.modelBreakdowns) {
      const cur = acc.get(b.modelName) ?? { cost: 0, sawCost: false, tokens: 0, sawTokens: false };
      if (b.costUSD != null) {
        cur.cost += b.costUSD;
        cur.sawCost = true;
      }
      if (b.totalTokens != null) {
        cur.tokens += b.totalTokens;
        cur.sawTokens = true;
      }
      acc.set(b.modelName, cur);
    }
  }
  if (acc.size === 0) return null;
  const out: ModelBreakdown[] = [...acc.entries()].map(([modelName, v]) => ({
    modelName,
    costUSD: v.sawCost ? v.cost : null,
    totalTokens: v.sawTokens ? v.tokens : null,
  }));
  return sortedBreakdowns(out);
}

// ----- report assembly (shared) -----

function buildReport(
  days: Map<string, Map<string, Packed>>,
  range: DayRange,
  provider: "claude" | "codex",
  now: Date,
): DailyReport {
  void now;
  const dayKeys = [...days.keys()].filter((k) => inRange(k, range.sinceKey, range.untilKey)).sort();

  const entries: DailyEntry[] = [];
  let totalInput = 0;
  let totalOutput = 0;
  let totalCacheRead = 0;
  let totalCacheCreate = 0;
  let totalTokens = 0;
  let totalCost = 0;
  let costSeen = false;

  for (const day of dayKeys) {
    const models = days.get(day);
    if (models == null) continue;
    const modelNames = [...models.keys()].sort();

    let dayInput = 0;
    let dayOutput = 0;
    let dayCacheRead = 0;
    let dayCacheCreate = 0;
    let dayCost = 0;
    let dayCostSeen = false;
    const breakdown: ModelBreakdown[] = [];

    for (const model of modelNames) {
      const packed = models.get(model) ?? emptyPacked();
      let cost: number | null;
      let modelTotalTokens: number;
      if (provider === "claude") {
        cost = claudeCostUSD(model, packed.input, packed.cacheRead, packed.cacheCreate, packed.output, packed.cacheCreate1h);
        modelTotalTokens = packed.input + packed.cacheRead + packed.cacheCreate + packed.output;
      } else {
        // Codex: input already includes cached reads (a subset), so total = input + output.
        cost = codexCostUSD(model, packed.input, packed.cacheRead, packed.output);
        modelTotalTokens = packed.input + packed.output;
      }
      dayInput += packed.input;
      dayOutput += packed.output;
      dayCacheRead += packed.cacheRead;
      dayCacheCreate += packed.cacheCreate;
      breakdown.push({ modelName: model, costUSD: cost, totalTokens: modelTotalTokens });
      if (cost != null) {
        dayCost += cost;
        dayCostSeen = true;
      }
    }

    const dayTotalTokens = provider === "claude" ? dayInput + dayCacheRead + dayCacheCreate + dayOutput : dayInput + dayOutput;
    entries.push({
      date: day,
      inputTokens: dayInput,
      outputTokens: dayOutput,
      cacheReadTokens: provider === "claude" ? dayCacheRead : dayCacheRead > 0 ? dayCacheRead : null,
      cacheCreationTokens: provider === "claude" ? dayCacheCreate : null,
      totalTokens: dayTotalTokens,
      costUSD: dayCostSeen ? dayCost : null,
      modelsUsed: modelNames,
      modelBreakdowns: sortedBreakdowns(breakdown),
    });

    totalInput += dayInput;
    totalOutput += dayOutput;
    totalCacheRead += dayCacheRead;
    totalCacheCreate += dayCacheCreate;
    totalTokens += dayTotalTokens;
    if (dayCostSeen) {
      totalCost += dayCost;
      costSeen = true;
    }
  }

  if (entries.length === 0) return { data: [], summary: null };
  return {
    data: entries,
    summary: {
      totalInputTokens: totalInput,
      totalOutputTokens: totalOutput,
      cacheReadTokens: provider === "claude" ? totalCacheRead : totalCacheRead > 0 ? totalCacheRead : null,
      cacheCreationTokens: provider === "claude" ? totalCacheCreate : null,
      totalTokens,
      totalCostUSD: costSeen ? totalCost : null,
    },
  };
}
