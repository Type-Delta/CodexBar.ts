// Shared pace compute + rich summary — single source of truth for both the text renderer
// (`commands/render/text.ts`) and the JSON `pace` payload (`providers/query.ts`).
//
// Direct port of `CLIRenderer.computePace` / `paceSummary` / `paceLeftLabel` /
// `paceRightLabel` / `paceDurationText` / `speedHintLabel` / `combinedLastsLabel` plus the
// `SESSION/WEEKLY_PACE_PROVIDERS` gating and `PACE_MIN_EXPECTED_PERCENT` threshold. Swift builds
// the JSON `pace.summary` from the SAME `paceSummary` used for the text `Pace:` line, so both
// call sites share this module verbatim to guarantee parity.

import type { RateWindow } from "./models.ts";
import type { UsagePace } from "./pace.ts";
import { weeklyPace } from "./pace.ts";
import { resetCountdownDescription } from "./formatter.ts";

/** Which lane a window is paced against (mirrors Swift `PaceKind`). */
export type PaceKind = "session" | "weekly";

export const PACE_MIN_EXPECTED_PERCENT = 3;

export const SESSION_PACE_PROVIDERS = new Set(["codex", "claude", "ollama"]);
export const WEEKLY_PACE_PROVIDERS = new Set(["codex", "claude", "opencode", "ollama"]);

/** Mirrors Swift `RateWindow.remainingPercent` = max(0, 100 − usedPercent). */
export function remainingPercent(window: RateWindow): number {
  return Math.max(0, 100 - window.usedPercent);
}

export function paceSupports(providerId: string, kind: PaceKind): boolean {
  return kind === "session" ? SESSION_PACE_PROVIDERS.has(providerId) : WEEKLY_PACE_PROVIDERS.has(providerId);
}

export function computePace(
  providerId: string,
  window: RateWindow,
  kind: PaceKind,
  now: Date,
  weeklyWorkDays: number | null | undefined,
): UsagePace | null {
  if (!paceSupports(providerId, kind)) return null;
  // Swift CLIRenderer.swift:1114-1116: ollama with an unknown window has no computable pace.
  if (providerId === "ollama" && window.windowMinutes == null) return null;
  const defaultWindow = kind === "session" ? 300 : 10080;
  if (kind === "session" && window.windowMinutes != null && window.windowMinutes > 300) return null;
  if (!(remainingPercent(window) > 0)) return null;
  const workDays = kind === "weekly" ? weeklyWorkDays ?? undefined : undefined;
  const pace = weeklyPace(window, now, defaultWindow, workDays ?? null);
  if (pace == null) return null;
  if (pace.expectedUsedPercent < PACE_MIN_EXPECTED_PERCENT) return null;
  return pace;
}

export function paceDurationText(seconds: number, now: Date): string {
  const date = new Date(now.getTime() + seconds * 1000);
  const countdown = resetCountdownDescription(date, now);
  if (countdown === "now") return "now";
  if (countdown.startsWith("in ")) return countdown.slice(3);
  return countdown;
}

export function paceLeftLabel(pace: UsagePace): string {
  const deltaValue = Math.round(Math.abs(pace.deltaPercent));
  switch (pace.stage) {
    case "onTrack":
      return "On pace";
    case "slightlyAhead":
    case "ahead":
    case "farAhead":
      return `${deltaValue}% in deficit`;
    case "slightlyBehind":
    case "behind":
    case "farBehind":
      return `${deltaValue}% in reserve`;
  }
}

export function speedHintLabel(pace: UsagePace): string | null {
  if (pace.deltaPercent < -15 && pace.speedMultiplierToReset != null && pace.speedMultiplierToReset >= 1.5) {
    return "1.5\u00d7 headroom";
  }
  return null;
}

export function combinedLastsLabel(pace: UsagePace, providerId: string): string {
  if (providerId !== "codex") return "Lasts until reset";
  const speed = speedHintLabel(pace);
  return speed != null ? `Lasts until reset | ${speed}` : "Lasts until reset";
}

export function paceRightLabel(providerId: string, pace: UsagePace, kind: PaceKind, now: Date): string | null {
  if (pace.willLastToReset) return combinedLastsLabel(pace, providerId);
  if (pace.etaSeconds == null) return null;
  const etaText = paceDurationText(pace.etaSeconds, now);
  if (kind === "session") return etaText === "now" ? "Projected empty now" : `Projected empty in ${etaText}`;
  return etaText === "now" ? "Runs out now" : `Runs out in ${etaText}`;
}

export function paceSummary(providerId: string, pace: UsagePace, kind: PaceKind, now: Date): string {
  const expected = Math.round(pace.expectedUsedPercent);
  const parts = [paceLeftLabel(pace), `Expected ${expected}% used`];
  const right = paceRightLabel(providerId, pace, kind, now);
  if (right != null) parts.push(right);
  return parts.join(" | ");
}
