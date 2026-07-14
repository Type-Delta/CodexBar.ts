// Cost-usage data models — port of `CostUsageModels.swift` (daily report, token snapshot,
// project breakdowns) plus the JSON payload shapes emitted by `codexbar cost` (docs/cli.md).
//
// Owned by Slice D.

/** Providers that participate in local token-cost estimation. */
export type CostProvider = "claude" | "codex";

/** Per-model cost/token rollup inside a daily entry or project breakdown. */
export interface ModelBreakdown {
  modelName: string;
  costUSD: number | null;
  totalTokens: number | null;
}

/** One local day's aggregated token usage + cost. */
export interface DailyEntry {
  date: string; // local YYYY-MM-DD
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheCreationTokens: number | null;
  totalTokens: number | null;
  costUSD: number | null;
  modelsUsed: string[];
  modelBreakdowns: ModelBreakdown[];
}

/** Window totals for a daily report. */
export interface ReportSummary {
  totalInputTokens: number | null;
  totalOutputTokens: number | null;
  cacheReadTokens: number | null;
  cacheCreationTokens: number | null;
  totalTokens: number | null;
  totalCostUSD: number | null;
}

/** A full daily report: per-day entries plus a summary. */
export interface DailyReport {
  data: DailyEntry[];
  summary: ReportSummary | null;
}

/** Per-source rollup within a Codex project (one physical session directory). */
export interface ProjectSourceBreakdown {
  name: string;
  path: string | null;
  totalTokens: number | null;
  totalCostUSD: number | null;
  daily: DailyEntry[];
  modelBreakdowns: ModelBreakdown[] | null;
}

/** A Codex project rollup (grouped by canonical working directory). */
export interface ProjectBreakdown {
  name: string;
  path: string | null;
  totalTokens: number | null;
  totalCostUSD: number | null;
  daily: DailyEntry[];
  modelBreakdowns: ModelBreakdown[] | null;
  sources: ProjectSourceBreakdown[];
}

/** Assembled per-provider snapshot combining today's session + the rolling window. */
export interface CostTokenSnapshot {
  sessionTokens: number | null;
  sessionCostUSD: number | null;
  last30DaysTokens: number | null;
  last30DaysCostUSD: number | null;
  historyDays: number;
  daily: DailyEntry[];
  projects: ProjectBreakdown[];
  updatedAt: Date;
  currencyCode: string;
}

// ----- JSON payload shapes (docs/cli.md §"Cost JSON payload"). -----
// Optional fields are omitted from JSON when undefined (Swift `encodeIfPresent` parity);
// the documented top-level keys are always present.

export interface CostModelBreakdownPayload {
  modelName: string;
  cost?: number;
  totalTokens?: number;
}

export interface CostDailyEntryPayload {
  date: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  totalTokens?: number;
  totalCost?: number;
  modelsUsed?: string[];
  modelBreakdowns?: CostModelBreakdownPayload[];
}

export interface CostProjectSourcePayload {
  name: string;
  path?: string;
  totalTokens?: number;
  totalCost?: number;
  daily: CostDailyEntryPayload[];
  modelBreakdowns?: CostModelBreakdownPayload[];
}

export interface CostProjectPayload {
  name: string;
  path?: string;
  totalTokens?: number;
  totalCost?: number;
  daily: CostDailyEntryPayload[];
  modelBreakdowns?: CostModelBreakdownPayload[];
  sources: CostProjectSourcePayload[];
}

export interface CostTotalsPayload {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  totalTokens?: number;
  totalCost?: number;
}

/**
 * One provider's cost payload. Top-level keys match docs/cli.md exactly:
 * provider, source, updatedAt, sessionTokens, sessionCostUSD, last30DaysTokens,
 * last30DaysCostUSD, daily[], projects[]? (codex only), totals.
 */
export interface CostPayload {
  provider: string;
  source: string;
  updatedAt: string | null;
  sessionTokens: number | null;
  sessionCostUSD: number | null;
  last30DaysTokens: number | null;
  last30DaysCostUSD: number | null;
  daily: CostDailyEntryPayload[];
  projects?: CostProjectPayload[];
  totals: CostTotalsPayload | null;
}
