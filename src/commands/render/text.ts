// Text renderer — port of `CLIRenderer.swift` (standard, non-"enhanced" color path).
//
// Renders a single `ProviderPayload` (the JSON form produced by `runUsageQuery`) into the
// human-readable text block used by `codexbar usage`: header `== Name version (source) ==`,
// per-window rate lines with 12-char `[====----]` bars, pace summary lines, reset lines,
// Codex credits, account/plan identity, and a status line. ANSI colors mirror the Swift
// palette (accent 95 / bold 1;95 / subtle 90); color is disabled when `useColor` is false.
//
// Owned by Slice B. Shared helpers here are also consumed by `render/cards.ts`.

import type { RateWindow } from "../../core/models.ts";
import type { ProviderPayload, RateWindowJSON, UsageSnapshotJSON } from "../../core/payloads.ts";
import { type PaceKind, computePace, paceSummary, remainingPercent } from "../../core/pace_report.ts";
import {
  creditsString,
  percentText,
  resetLine as formatResetLine,
  type ResetTimeDisplayStyle,
} from "../../core/formatter.ts";
import { defaultRegistry } from "../../providers/registry.ts";

// Re-exported so `render/cards.ts` can keep importing `remainingPercent` from this module.
export { remainingPercent };

// ----- ANSI palette (mirrors CLIRenderer.swift) -----

const ACCENT = "95";
const ACCENT_BOLD = "1;95";
const SUBTLE = "90";
const USAGE_BAR_WIDTH = 12;

export function ansi(code: string, text: string): string {
  return `\u001B[${code}m${text}\u001B[0m`;
}

export function colorizeAccent(text: string, useColor: boolean): string {
  return useColor ? ansi(ACCENT, text) : text;
}

export function colorizeAccentBold(text: string, useColor: boolean): string {
  return useColor ? ansi(ACCENT_BOLD, text) : text;
}

export function colorizeSubtle(text: string, useColor: boolean): string {
  return useColor ? ansi(SUBTLE, text) : text;
}

export function colorizeError(text: string, useColor: boolean): string {
  return useColor ? ansi("31", text) : text;
}

/** ANSI escape stripper for computing visible widths (mirrors `TextParsing.stripANSICodes`). */
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001B\[[0-9;]*m/g;
export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

// ----- Provider display metadata (labels the Swift `ProviderMetadata` carries) -----

interface ProviderMeta {
  displayName: string;
  sessionLabel: string;
  weeklyLabel: string;
  opusLabel: string | null;
  supportsOpus: boolean;
}

const PROVIDER_META: Record<string, ProviderMeta> = {
  claude: { displayName: "Claude", sessionLabel: "Session", weeklyLabel: "Weekly", opusLabel: "Sonnet", supportsOpus: true },
  codex: { displayName: "Codex", sessionLabel: "Session", weeklyLabel: "Weekly", opusLabel: null, supportsOpus: false },
  openrouter: {
    displayName: "OpenRouter",
    sessionLabel: "Session",
    weeklyLabel: "Weekly",
    opusLabel: null,
    supportsOpus: false,
  },
};

export function providerMeta(id: string): ProviderMeta {
  const known = PROVIDER_META[id];
  if (known != null) return known;
  const displayName = defaultRegistry.get(id)?.displayName ?? id;
  return { displayName, sessionLabel: "Session", weeklyLabel: "Weekly", opusLabel: "Sonnet", supportsOpus: false };
}

export function displayNameFor(id: string): string {
  return providerMeta(id).displayName;
}

// ----- RateWindow reconstruction from JSON -----

export function rateWindowFromJSON(json: RateWindowJSON): RateWindow {
  return {
    usedPercent: json.usedPercent,
    windowMinutes: json.windowMinutes,
    resetsAt: json.resetsAt != null ? new Date(json.resetsAt) : null,
    resetDescription: json.resetDescription,
    nextRegenPercent: json.nextRegenPercent ?? null,
    isSyntheticPlaceholder: json.isSyntheticPlaceholder === true,
  };
}

/** Mirrors Swift `RateWindow.remainingPercent` = max(0, 100 − usedPercent). */
// `remainingPercent` is imported/re-exported from `../../core/pace_report.ts` (single source).

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

// ----- Line builders -----

function label(text: string, useColor: boolean): string {
  return colorizeAccent(text, useColor);
}

function labelValueLine(labelText: string, value: string, useColor: boolean): string {
  return `${label(labelText, useColor)}: ${value}`;
}

function subtleLine(text: string, useColor: boolean): string {
  return colorizeSubtle(text, useColor);
}

function colorizeUsage(text: string, remaining: number, useColor: boolean): string {
  if (!useColor) return text;
  const code = remaining < 10 ? "31" : remaining < 25 ? "33" : "32";
  return ansi(code, text);
}

function usageBar(remaining: number, useColor: boolean): string {
  const clamped = clamp(remaining, 0, 100);
  const rawFilled = Math.trunc((clamped / 100) * USAGE_BAR_WIDTH);
  const filled = clamp(rawFilled, 0, USAGE_BAR_WIDTH);
  const empty = Math.max(0, USAGE_BAR_WIDTH - filled);
  const bar = `[${"=".repeat(filled)}${"-".repeat(empty)}]`;
  return useColor ? ansi(ACCENT, bar) : bar;
}

function rateLine(title: string, window: RateWindow, useColor: boolean): string {
  const remaining = remainingPercent(window);
  const text = percentText(remaining, "left");
  const colored = colorizeUsage(text, remaining, useColor);
  const bar = usageBar(remaining, useColor);
  return `${title}: ${colored} ${bar}`;
}

function headerLine(header: string, useColor: boolean): string {
  return colorizeAccentBold(`== ${header} ==`, useColor);
}

export function makeHeader(providerId: string, version: string | null, source: string): string {
  const name = displayNameFor(providerId);
  if (version != null && version.length > 0) return `${name} ${version} (${source})`;
  return `${name} (${source})`;
}

// ----- Plan / identity formatting -----

const CODEX_EXACT_PLANS: Record<string, string> = {
  pro: "Pro 20x",
  prolite: "Pro 5x",
  pro_lite: "Pro 5x",
  "pro-lite": "Pro 5x",
  "pro lite": "Pro 5x",
};
const CODEX_UPPERCASE_WORDS = new Set(["cbp", "k12"]);

function codexWordDisplay(raw: string): string {
  const lower = raw.toLowerCase();
  if (CODEX_UPPERCASE_WORDS.has(lower)) return lower.toUpperCase();
  if (raw === raw.toUpperCase() && /[a-z]/i.test(raw)) return raw;
  const first = raw.charAt(0);
  if (first !== "" && first === first.toLowerCase() && first !== first.toUpperCase()) {
    return first.toUpperCase() + raw.slice(1);
  }
  return raw;
}

/** Minimal port of `CodexPlanFormatting.displayName` (no marketing-suffix cleanup). */
function codexPlanDisplay(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return raw;
  const exact = CODEX_EXACT_PLANS[trimmed.toLowerCase()];
  if (exact != null) return exact;
  const components = trimmed.split(/[_\-\s]+/).filter((part) => part.length > 0);
  if (components.length === 0) return trimmed;
  return components.map(codexWordDisplay).join(" ");
}

/** Mirrors Swift `String.capitalized`: first letter of each word upper, rest lower. */
function capitalizedWords(text: string): string {
  return text
    .split(" ")
    .map((word) => (word.length === 0 ? word : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()))
    .join(" ");
}

function planDisplay(providerId: string, plan: string): string {
  if (providerId === "codex") return codexPlanDisplay(plan);
  if (providerId === "claude" && plan.startsWith("Claude ")) return plan;
  return capitalizedWords(plan);
}

// ----- Status -----

const STATUS_LABELS: Record<string, string> = {
  none: "Operational",
  minor: "Partial outage",
  major: "Major outage",
  critical: "Critical issue",
  maintenance: "Maintenance",
  unknown: "Status unknown",
};

const STATUS_COLORS: Record<string, string> = {
  none: "32",
  minor: "33",
  major: "31",
  critical: "31",
  maintenance: "34",
  unknown: "90",
};

// ----- Public render entry -----

export interface TextRenderOptions {
  useColor: boolean;
  resetStyle?: ResetTimeDisplayStyle;
  now?: Date;
  weeklyWorkDays?: number | null;
}

function appendRateWindowLines(
  providerId: string,
  title: string,
  window: RateWindow,
  paceKind: PaceKind | null,
  opts: Required<Pick<TextRenderOptions, "useColor" | "resetStyle">> & { now: Date; weeklyWorkDays: number | null },
  lines: string[],
): void {
  lines.push(rateLine(title, window, opts.useColor));
  if (paceKind != null) {
    const pace = computePace(providerId, window, paceKind, opts.now, opts.weeklyWorkDays);
    if (pace != null) {
      lines.push(`${label("Pace", opts.useColor)}: ${paceSummary(providerId, pace, paceKind, opts.now)}`);
    }
  }
  const reset = formatResetLine(window, opts.resetStyle, opts.now);
  if (reset != null) lines.push(subtleLine(reset, opts.useColor));
}

/** Render one provider payload as the `codexbar usage` text block. */
export function renderProviderText(payload: ProviderPayload, options: TextRenderOptions): string {
  const useColor = options.useColor;
  const resetStyle: ResetTimeDisplayStyle = options.resetStyle ?? "countdown";
  const now = options.now ?? new Date();
  const weeklyWorkDays = options.weeklyWorkDays ?? null;
  const providerId = payload.provider;
  const meta = providerMeta(providerId);
  const lines: string[] = [];

  lines.push(headerLine(makeHeader(providerId, payload.version, payload.source), useColor));

  const usage: UsageSnapshotJSON | null = payload.usage;
  const ctx = { useColor, resetStyle, now, weeklyWorkDays } as const;

  if (usage?.primary != null) {
    appendRateWindowLines(providerId, meta.sessionLabel, rateWindowFromJSON(usage.primary), "session", ctx, lines);
  }
  if (usage?.secondary != null) {
    appendRateWindowLines(providerId, meta.weeklyLabel, rateWindowFromJSON(usage.secondary), "weekly", ctx, lines);
  }
  if (meta.supportsOpus && usage?.tertiary != null) {
    const tertiary = rateWindowFromJSON(usage.tertiary);
    lines.push(rateLine(meta.opusLabel ?? "Sonnet", tertiary, useColor));
    const reset = formatResetLine(tertiary, resetStyle, now);
    if (reset != null) lines.push(subtleLine(reset, useColor));
  }

  if (providerId === "codex" && payload.credits != null) {
    lines.push(labelValueLine("Credits", creditsString(payload.credits.remaining), useColor));
  }

  const identity = usage?.identity ?? null;
  const email = identity?.accountEmail;
  if (email != null && email.length > 0) {
    lines.push(labelValueLine("Account", email, useColor));
  }
  const plan = identity?.loginMethod;
  if (plan != null && plan.length > 0) {
    lines.push(labelValueLine("Plan", planDisplay(providerId, plan), useColor));
  }

  if (payload.status != null) {
    const indicator = payload.status.indicator;
    const suffix =
      payload.status.description != null && payload.status.description.length > 0
        ? ` \u2013 ${payload.status.description}`
        : "";
    const statusText = `Status: ${STATUS_LABELS[indicator] ?? "Status unknown"}${suffix}`;
    lines.push(useColor ? ansi(STATUS_COLORS[indicator] ?? "90", statusText) : statusText);
  }

  return lines.join("\n");
}
