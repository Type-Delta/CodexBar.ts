// Cost query surface — `runCostQuery` (frozen signature, PORT_PLAN §5) plus snapshot
// assembly and CostPayload building. Cost is local-only: no web/CLI provider fetches.
//
// Owned by Slice D. Consumed by Slice F (`serve`).

import { homedir } from "node:os";
import { costCacheDir } from "../config/store.ts";
import type { ProviderSelection } from "../core/contracts.ts";
import { fingerprintRoots, loadCachedScan, saveCachedScan } from "./cache.ts";
import type {
  CostDailyEntryPayload,
  CostModelBreakdownPayload,
  CostPayload,
  CostProjectPayload,
  CostProvider,
  CostTokenSnapshot,
  CostTotalsPayload,
  DailyEntry,
  DailyReport,
  ModelBreakdown,
  ProjectBreakdown,
} from "./models.ts";
import { claudeProjectsRoots, clampHistoryDays, codexSessionsRoots, dayKey, scanClaude, scanCodex } from "./scanner.ts";

type Env = Record<string, string | undefined>;

const COST_SUPPORTED: readonly CostProvider[] = ["claude", "codex"];

function isCostProvider(id: string): id is CostProvider {
  return (COST_SUPPORTED as readonly string[]).includes(id);
}

/** Resolve which cost-supporting providers a selection targets (claude/codex only). */
export function resolveCostProviders(selection: ProviderSelection | null): CostProvider[] {
  if (selection == null) return [...COST_SUPPORTED];
  switch (selection.kind) {
    case "both":
    case "all":
      return [...COST_SUPPORTED];
    case "single":
      return isCostProvider(selection.id) ? [selection.id] : [];
  }
}

export interface LoadCostSnapshotOptions {
  historyDays: number;
  refresh: boolean;
  now?: Date;
  env?: Env;
  home?: string;
  cacheDirPath?: string;
}

/** Scan (or reuse cached) local logs and assemble a per-provider cost snapshot. */
export function loadCostSnapshot(provider: CostProvider, opts: LoadCostSnapshotOptions): CostTokenSnapshot {
  const now = opts.now ?? new Date();
  const historyDays = clampHistoryDays(opts.historyDays);
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const roots = provider === "claude" ? claudeProjectsRoots(env, home) : codexSessionsRoots(env, home);
  const cacheDirPath = opts.cacheDirPath ?? costCacheDir(env, home);
  const fingerprint = fingerprintRoots(roots);

  let report: DailyReport;
  let projects: ProjectBreakdown[];

  const cached = opts.refresh ? null : loadCachedScan(provider, historyDays, fingerprint, cacheDirPath);
  if (cached != null) {
    report = cached.report;
    projects = cached.projects;
  } else if (provider === "claude") {
    report = scanClaude({ roots, now, historyDays });
    projects = [];
    saveCachedScan(provider, historyDays, fingerprint, report, projects, cacheDirPath);
  } else {
    const scanned = scanCodex({ roots, now, historyDays });
    report = scanned.report;
    projects = scanned.projects;
    saveCachedScan(provider, historyDays, fingerprint, report, projects, cacheDirPath);
  }

  return tokenSnapshot(report, now, historyDays, projects);
}

/** Build a token snapshot: today's session entry + the rolling-window totals. */
export function tokenSnapshot(report: DailyReport, now: Date, historyDays: number, projects: ProjectBreakdown[]): CostTokenSnapshot {
  const todayKey = dayKey(now);
  const sessionEntry = report.data.find((e) => e.date === todayKey);
  const hasRows = report.data.length > 0;

  const sessionTokens = sessionEntry != null ? sessionEntry.totalTokens : hasRows ? 0 : null;
  const sessionCostUSD = sessionEntry != null ? sessionEntry.costUSD : hasRows ? 0 : null;

  const entriesCost = report.data.reduce((sum, e) => sum + (e.costUSD ?? 0), 0);
  const last30DaysCostUSD = report.summary?.totalCostUSD ?? (entriesCost > 0 ? entriesCost : null);
  const entriesTokens = report.data.reduce((sum, e) => sum + (e.totalTokens ?? 0), 0);
  const last30DaysTokens = report.summary?.totalTokens ?? (entriesTokens > 0 ? entriesTokens : null);

  return {
    sessionTokens,
    sessionCostUSD,
    last30DaysTokens,
    last30DaysCostUSD,
    historyDays,
    daily: report.data,
    projects,
    updatedAt: now,
    currencyCode: "USD",
  };
}

function isoUTC(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function orUndef<T>(value: T | null): T | undefined {
  return value == null ? undefined : value;
}

/** Round a USD amount to 6 dp to strip binary-float noise (e.g. 15.054163500000001 → 15.054164). */
function roundUSD(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/** Nullable USD rounder (preserves null for the always-present top-level cost fields). */
function roundUSDNullable(value: number | null): number | null {
  return value == null ? null : roundUSD(value);
}

/** Optional USD rounder (drops null → undefined for `encodeIfPresent`-style optional fields). */
function usdOrUndef(value: number | null): number | undefined {
  return value == null ? undefined : roundUSD(value);
}

function modelBreakdownPayload(b: ModelBreakdown): CostModelBreakdownPayload {
  return { modelName: b.modelName, cost: usdOrUndef(b.costUSD), totalTokens: orUndef(b.totalTokens) };
}

function dailyPayload(entry: DailyEntry): CostDailyEntryPayload {
  return {
    date: entry.date,
    inputTokens: orUndef(entry.inputTokens),
    outputTokens: orUndef(entry.outputTokens),
    cacheReadTokens: orUndef(entry.cacheReadTokens),
    cacheCreationTokens: orUndef(entry.cacheCreationTokens),
    totalTokens: orUndef(entry.totalTokens),
    totalCost: usdOrUndef(entry.costUSD),
    modelsUsed: entry.modelsUsed.length > 0 ? entry.modelsUsed : undefined,
    modelBreakdowns: entry.modelBreakdowns.length > 0 ? entry.modelBreakdowns.map(modelBreakdownPayload) : undefined,
  };
}

function projectPayload(project: ProjectBreakdown): CostProjectPayload {
  return {
    name: project.name,
    path: orUndef(project.path),
    totalTokens: orUndef(project.totalTokens),
    totalCost: usdOrUndef(project.totalCostUSD),
    daily: project.daily.map(dailyPayload),
    modelBreakdowns: project.modelBreakdowns != null ? project.modelBreakdowns.map(modelBreakdownPayload) : undefined,
    sources: project.sources.map((s) => ({
      name: s.name,
      path: orUndef(s.path),
      totalTokens: orUndef(s.totalTokens),
      totalCost: usdOrUndef(s.totalCostUSD),
      daily: s.daily.map(dailyPayload),
      modelBreakdowns: s.modelBreakdowns != null ? s.modelBreakdowns.map(modelBreakdownPayload) : undefined,
    })),
  };
}

/** Aggregate window totals (mirrors Swift `costTotals(from:)`). */
function costTotals(snapshot: CostTokenSnapshot): CostTotalsPayload | null {
  const entries = snapshot.daily;
  if (entries.length === 0) {
    if (snapshot.last30DaysTokens == null && snapshot.last30DaysCostUSD == null) return null;
    return { totalTokens: orUndef(snapshot.last30DaysTokens), totalCost: usdOrUndef(snapshot.last30DaysCostUSD) };
  }

  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheCreate = 0;
  let tokens = 0;
  let cost = 0;
  let sawInput = false;
  let sawOutput = false;
  let sawCacheRead = false;
  let sawCacheCreate = false;
  let sawTokens = false;
  let sawCost = false;

  for (const e of entries) {
    if (e.inputTokens != null) { input += e.inputTokens; sawInput = true; }
    if (e.outputTokens != null) { output += e.outputTokens; sawOutput = true; }
    if (e.cacheReadTokens != null) { cacheRead += e.cacheReadTokens; sawCacheRead = true; }
    if (e.cacheCreationTokens != null) { cacheCreate += e.cacheCreationTokens; sawCacheCreate = true; }
    if (e.totalTokens != null) { tokens += e.totalTokens; sawTokens = true; }
    if (e.costUSD != null) { cost += e.costUSD; sawCost = true; }
  }

  return {
    inputTokens: sawInput ? input : undefined,
    outputTokens: sawOutput ? output : undefined,
    cacheReadTokens: sawCacheRead ? cacheRead : undefined,
    cacheCreationTokens: sawCacheCreate ? cacheCreate : undefined,
    totalTokens: sawTokens ? tokens : orUndef(snapshot.last30DaysTokens),
    totalCost: sawCost ? roundUSD(cost) : usdOrUndef(snapshot.last30DaysCostUSD),
  };
}

/** Build the docs/cli.md cost payload for one provider. */
export function buildCostPayload(provider: CostProvider, snapshot: CostTokenSnapshot): CostPayload {
  const payload: CostPayload = {
    provider,
    source: "local",
    updatedAt: isoUTC(snapshot.updatedAt),
    sessionTokens: snapshot.sessionTokens,
    sessionCostUSD: roundUSDNullable(snapshot.sessionCostUSD),
    last30DaysTokens: snapshot.last30DaysTokens,
    last30DaysCostUSD: roundUSDNullable(snapshot.last30DaysCostUSD),
    daily: snapshot.daily.map(dailyPayload),
    totals: costTotals(snapshot),
  };
  if (provider === "codex") {
    payload.projects = snapshot.projects.map(projectPayload);
  }
  return payload;
}

/**
 * FROZEN CONTRACT (PORT_PLAN §5). Estimate local token cost per provider.
 * Returns one CostPayload per cost-supported provider in the selection.
 */
export async function runCostQuery(opts: {
  selection: ProviderSelection | null;
  days: number;
  refresh: boolean;
  groupBy: "provider" | "project";
}): Promise<CostPayload[]> {
  // `groupBy` affects only text rendering; JSON always includes Codex projects.
  void opts.groupBy;
  const providers = resolveCostProviders(opts.selection);
  const payloads: CostPayload[] = [];
  for (const provider of providers) {
    const snapshot = loadCostSnapshot(provider, { historyDays: opts.days, refresh: opts.refresh });
    payloads.push(buildCostPayload(provider, snapshot));
  }
  return payloads;
}
