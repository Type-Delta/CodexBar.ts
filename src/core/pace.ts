// Usage pace calculation — direct port of `UsagePace.swift`.
//
// Types are FROZEN (PORT_PLAN §5); the implementation also lives in Slice A because every
// slice's tests lean on it. Preserves the Swift stage thresholds (2 / 6 / 12), the workday
// split, ETA projection, and speed-multiplier logic exactly.

import type { RateWindow } from "./models.ts";

export type PaceStage =
  | "onTrack"
  | "slightlyAhead"
  | "ahead"
  | "farAhead"
  | "slightlyBehind"
  | "behind"
  | "farBehind";

export interface UsagePace {
  stage: PaceStage;
  /** actual − expected; positive = deficit (ahead of pace). */
  deltaPercent: number;
  expectedUsedPercent: number;
  actualUsedPercent: number;
  etaSeconds: number | null;
  willLastToReset: boolean;
  /** Always null in the CLI; kept for schema parity. */
  runOutProbability: number | null;
  speedMultiplierToReset: number | null;
}

const WEEKLY_WINDOW_MINUTES = 10080;

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

/** Mirrors Swift `stage(for:)`. */
function stageFor(delta: number): PaceStage {
  const absDelta = Math.abs(delta);
  if (absDelta <= 2) return "onTrack";
  if (absDelta <= 6) return delta >= 0 ? "slightlyAhead" : "slightlyBehind";
  if (absDelta <= 12) return delta >= 0 ? "ahead" : "behind";
  return delta >= 0 ? "farAhead" : "farBehind";
}

/** Mirrors Swift `safeSpeedMultiplier`. */
function safeSpeedMultiplier(remainingCapacity: number, projectedRemainingUsage: number): number | null {
  if (!(remainingCapacity > 0) || !(projectedRemainingUsage > 0)) return null;
  const multiplier = remainingCapacity / projectedRemainingUsage;
  return Number.isFinite(multiplier) ? multiplier : null;
}

/** Local-time start of day (matches `Calendar.startOfDay`). */
function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Local-time boundary of the next day (DST-safe, matches Swift `nextDayBoundary`). */
function nextDayBoundary(date: Date): Date {
  const start = startOfDay(date);
  return new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
}

/** Mirrors Swift `isWorkday`: ISO weekday (Mon=1 … Sun=7) must be <= workDays. */
function isWorkday(date: Date, workDays: number): boolean {
  const dow = date.getDay(); // 0=Sun … 6=Sat
  const isoWeekday = dow === 0 ? 7 : dow;
  return isoWeekday <= workDays;
}

interface WorkdayProgress {
  workDays: number;
  totalSeconds: number;
  elapsedSeconds: number;
  remainingSeconds: number;
  expectedUsedPercent: number;
}

/** Splits the weekly window at local day boundaries so reset offsets do not shift weekday classification. */
function computeWorkdayProgress(
  now: Date,
  durationSeconds: number,
  resetsAt: Date,
  workDays: number,
): WorkdayProgress | null {
  const windowStartMs = resetsAt.getTime() - durationSeconds * 1000;
  const resetMs = resetsAt.getTime();
  const nowMs = now.getTime();

  let totalWorkSeconds = 0;
  let elapsedWorkSeconds = 0;
  let remainingWorkSeconds = 0;

  let cursor = new Date(windowStartMs);
  while (cursor.getTime() < resetMs) {
    const startOfNextDay = nextDayBoundary(cursor);
    if (!(startOfNextDay.getTime() > cursor.getTime())) return null;
    const sliceEndMs = Math.min(startOfNextDay.getTime(), resetMs);
    const cursorMs = cursor.getTime();

    if (isWorkday(cursor, workDays)) {
      totalWorkSeconds += (sliceEndMs - cursorMs) / 1000;
      if (nowMs > cursorMs) {
        elapsedWorkSeconds += (Math.min(nowMs, sliceEndMs) - cursorMs) / 1000;
      }
      if (nowMs < sliceEndMs) {
        remainingWorkSeconds += (sliceEndMs - Math.max(nowMs, cursorMs)) / 1000;
      }
    }
    cursor = new Date(sliceEndMs);
  }

  if (!(totalWorkSeconds > 0)) return null;
  return {
    workDays,
    totalSeconds: totalWorkSeconds,
    elapsedSeconds: elapsedWorkSeconds,
    remainingSeconds: remainingWorkSeconds,
    expectedUsedPercent: clamp((elapsedWorkSeconds / totalWorkSeconds) * 100, 0, 100),
  };
}

/** Mirrors Swift `wallClockInterval`: wall-clock seconds to consume `requiredWorkSeconds` of workday time. */
function wallClockInterval(
  now: Date,
  resetsAt: Date,
  requiredWorkSeconds: number,
  workDays: number,
): number | null {
  if (!(requiredWorkSeconds > 0)) return 0;

  const resetMs = resetsAt.getTime();
  const nowMs = now.getTime();
  let remaining = requiredWorkSeconds;
  let cursor = now;

  while (cursor.getTime() < resetMs) {
    const startOfNextDay = nextDayBoundary(cursor);
    if (!(startOfNextDay.getTime() > cursor.getTime())) return null;
    const sliceEndMs = Math.min(startOfNextDay.getTime(), resetMs);
    const cursorMs = cursor.getTime();

    if (isWorkday(cursor, workDays)) {
      const available = (sliceEndMs - cursorMs) / 1000;
      if (remaining <= available) {
        return (cursorMs + remaining * 1000 - nowMs) / 1000;
      }
      remaining -= available;
    }
    cursor = new Date(sliceEndMs);
  }
  return null;
}

/**
 * Compute weekly usage pace for a rate window.
 *
 * Frozen signature: `weeklyPace(window, now?, defaultWindowMinutes?)`. The optional 4th
 * `workDays` parameter enables the workday-split pace (2–6 workdays, weekly window only) and
 * is a faithful port of the Swift `workDays` argument; the CLI leaves it undefined.
 *
 * Returns `null` when pace cannot be computed (no reset time, before the window started,
 * already reset, or a zero-elapsed window that somehow already shows usage).
 */
export function weeklyPace(
  window: RateWindow,
  now: Date = new Date(),
  defaultWindowMinutes: number = WEEKLY_WINDOW_MINUTES,
  workDays?: number | null,
): UsagePace | null {
  const resetsAt = window.resetsAt;
  if (resetsAt == null) return null;

  const minutes = window.windowMinutes ?? defaultWindowMinutes;
  if (!(minutes > 0)) return null;

  const duration = minutes * 60;
  const timeUntilReset = (resetsAt.getTime() - now.getTime()) / 1000;
  if (!(timeUntilReset > 0)) return null;
  if (!(timeUntilReset <= duration)) return null;

  const elapsed = clamp(duration - timeUntilReset, 0, duration);

  const workdayProgress =
    workDays != null && workDays >= 2 && workDays < 7 && minutes === WEEKLY_WINDOW_MINUTES
      ? computeWorkdayProgress(now, duration, resetsAt, workDays)
      : null;

  const expected = workdayProgress?.expectedUsedPercent ?? clamp((elapsed / duration) * 100, 0, 100);
  const actual = clamp(window.usedPercent, 0, 100);

  if (elapsed === 0 && actual > 0) return null;

  const delta = actual - expected;
  const stage = stageFor(delta);

  let etaSeconds: number | null = null;
  let willLastToReset = false;

  const paceElapsed = workdayProgress?.elapsedSeconds ?? elapsed;
  const effectiveTimeUntilReset = workdayProgress?.remainingSeconds ?? timeUntilReset;
  const projectedRemainingUsage = paceElapsed > 0 ? (actual * effectiveTimeUntilReset) / paceElapsed : 0;
  const speedMultiplierToReset = safeSpeedMultiplier(100 - actual, projectedRemainingUsage);

  if (actual >= 100) {
    etaSeconds = 0;
  } else if (paceElapsed > 0 && actual > 0) {
    const rate = actual / paceElapsed;
    if (rate > 0) {
      const remaining = 100 - actual;
      const candidate = remaining / rate;
      if (candidate >= effectiveTimeUntilReset) {
        willLastToReset = true;
      } else if (workdayProgress != null) {
        etaSeconds = wallClockInterval(now, resetsAt, candidate, workdayProgress.workDays);
      } else {
        etaSeconds = candidate;
      }
    }
  } else if (paceElapsed > 0 && actual === 0) {
    willLastToReset = true;
  }

  return {
    stage,
    deltaPercent: delta,
    expectedUsedPercent: expected,
    actualUsedPercent: actual,
    etaSeconds,
    willLastToReset,
    runOutProbability: null,
    speedMultiplierToReset,
  };
}
