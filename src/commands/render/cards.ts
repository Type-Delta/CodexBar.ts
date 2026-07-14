// Cards renderer — port of `CLICardsRenderer.swift` + `CLICardsBriefRenderer.swift`.
//
// Implements the standard (non-"enhanced") color path only; enhanced truecolor gradients are a
// documented follow-up (PORT_PLAN §9) and are not acceptance-blocking. Builds `CardModel`s from
// `ProviderPayload`s and renders either the responsive card grid (`cards`) or the compact table
// (`cards --brief`). Terminal width honors the TTY size, then `$COLUMNS`, falling back to 80.
//
// Owned by Slice B.

import type { ProviderPayload, RateWindowJSON } from "../../core/payloads.ts";
import { creditsString, percentText, resetLine as formatResetLine, type ResetTimeDisplayStyle } from "../../core/formatter.ts";
import {
  ansi,
  colorizeAccent,
  colorizeAccentBold,
  colorizeError,
  colorizeSubtle,
  displayNameFor,
  providerMeta,
  rateWindowFromJSON,
  remainingPercent,
  stripAnsi,
} from "./text.ts";

// ----- Card models -----

export interface CardMetric {
  label: string;
  remainingPercent: number;
  resetText: string | null;
  resetAt: Date | null;
  detailText: string | null;
}

export interface CardModel {
  provider: string;
  title: string;
  sourceLabel: string;
  planBadge: string | null;
  accountLine: string | null;
  infoLines: string[];
  metrics: CardMetric[];
  extraLines: string[];
  statusLine: string | null;
}

export interface CardFailure {
  provider: string;
  accountLabel: string | null;
  message: string;
}

// ----- Grid layout constants -----

const MIN_CARD_WIDTH = 38;
const MAX_CARD_WIDTH = 42;
const CARD_GAP = 2;

// ----- Shared glyph / width helpers -----

function normalizeGlyphs(text: string): string {
  return text
    .replace(/\uD83D\uDC64/g, "@") // 👤
    .replace(/\u23F3 Resets in /g, "Reset in ")
    .replace(/\u23F3 Resets /g, "Reset ")
    .replace(/\u23F3 /g, "Reset ");
}

/** Visible length after glyph normalization + ANSI stripping (grid renderer). */
function visibleLength(text: string): number {
  return Array.from(stripAnsi(normalizeGlyphs(text))).length;
}

/** Visible length after ANSI stripping only (brief renderer, matches Swift). */
function visibleLengthPlain(text: string): number {
  return Array.from(stripAnsi(text)).length;
}

function truncatePlain(text: string, width: number): string {
  if (width <= 0) return "";
  const chars = Array.from(text);
  if (chars.length <= width) return text;
  if (width <= 1) return chars.slice(0, width).join("");
  return chars.slice(0, width - 1).join("") + "\u2026";
}

// ----- Standard color helpers (card-specific palette) -----

function colorizeCardBadge(source: string): string {
  return ansi("97;44", ` ${source} `);
}

function colorizeCardPlanBox(text: string): string {
  return ansi("37", text);
}

function colorizeWarning(text: string): string {
  return ansi("33", text);
}

function colorizeReadable(text: string): string {
  return ansi("97", text);
}

function colorizeReadableMuted(text: string): string {
  return ansi("37", text);
}

function colorizeCardBorder(text: string): string {
  return ansi("90", text);
}

function colorizeCardPercent(text: string, remaining: number, useColor: boolean): string {
  if (!useColor) return text;
  const code = remaining < 10 ? "31" : remaining < 50 ? "33" : "36";
  return ansi(code, text);
}

function colorizeCardUsedPercent(text: string, used: number, useColor: boolean): string {
  if (!useColor) return text;
  const code = used >= 90 ? "31" : used >= 60 ? "33" : "36";
  return ansi(code, text);
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

// ----- Source label + plan helpers -----

function normalizedSourceLabel(source: string): string {
  const trimmed = source.trim();
  if (trimmed.length === 0) return "auto";
  if (trimmed.includes("oauth")) return "oauth";
  if (trimmed.includes("web") || trimmed.includes("openai-web")) return "web";
  if (trimmed.includes("api")) return "api";
  if (trimmed.includes("cli")) return "cli";
  return trimmed;
}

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

function codexPlanDisplay(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return raw;
  const exact = CODEX_EXACT_PLANS[trimmed.toLowerCase()];
  if (exact != null) return exact;
  const components = trimmed.split(/[_\-\s]+/).filter((part) => part.length > 0);
  if (components.length === 0) return trimmed;
  return components.map(codexWordDisplay).join(" ");
}

function capitalizedWords(text: string): string {
  return text
    .split(" ")
    .map((word) => (word.length === 0 ? word : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()))
    .join(" ");
}

/** Mirrors `CLIRenderer.planBadgeText` for the ported providers. */
function planBadgeText(providerId: string, loginMethod: string | null | undefined): string | null {
  if (loginMethod == null || loginMethod.length === 0) return null;
  if (providerId === "codex") return codexPlanDisplay(loginMethod);
  return capitalizedWords(loginMethod);
}

// ----- Card building -----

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

export interface CardBuildOptions {
  useColor: boolean;
  resetStyle?: ResetTimeDisplayStyle;
  now?: Date;
}

function makeMetric(label: string, windowJSON: RateWindowJSON, resetStyle: ResetTimeDisplayStyle, now: Date): CardMetric {
  const window = rateWindowFromJSON(windowJSON);
  const reset = formatResetLine(window, resetStyle, now);
  return {
    label,
    remainingPercent: remainingPercent(window),
    resetText: reset != null ? `\u23F3 ${reset}` : null,
    resetAt: window.resetsAt,
    detailText: null,
  };
}

/** Build a `CardModel` from a successful provider payload. */
export function buildCard(payload: ProviderPayload, options: CardBuildOptions): CardModel {
  const resetStyle: ResetTimeDisplayStyle = options.resetStyle ?? "countdown";
  const now = options.now ?? new Date();
  const providerId = payload.provider;
  const meta = providerMeta(providerId);
  const usage = payload.usage;
  const identity = usage?.identity ?? null;

  const infoLines: string[] = [];
  if (providerId === "codex" && payload.credits != null) {
    infoLines.push(`Credits: ${creditsString(payload.credits.remaining)}`);
  }

  const metrics: CardMetric[] = [];
  if (usage?.primary != null && usage.primary.isSyntheticPlaceholder !== true) {
    metrics.push(makeMetric(meta.sessionLabel, usage.primary, resetStyle, now));
  }
  if (usage?.secondary != null && usage.secondary.isSyntheticPlaceholder !== true) {
    metrics.push(makeMetric(meta.weeklyLabel, usage.secondary, resetStyle, now));
  }
  if (meta.supportsOpus && usage?.tertiary != null && usage.tertiary.isSyntheticPlaceholder !== true) {
    metrics.push(makeMetric(meta.opusLabel ?? "Sonnet", usage.tertiary, resetStyle, now));
  }

  let statusLine: string | null = null;
  if (payload.status != null) {
    const indicator = payload.status.indicator;
    const suffix =
      payload.status.description != null && payload.status.description.length > 0
        ? ` \u2013 ${payload.status.description}`
        : "";
    const line = `Status: ${STATUS_LABELS[indicator] ?? "Status unknown"}${suffix}`;
    statusLine = options.useColor ? ansi(STATUS_COLORS[indicator] ?? "90", line) : line;
  }

  return {
    provider: providerId,
    title: meta.displayName,
    sourceLabel: normalizedSourceLabel(payload.source),
    planBadge: planBadgeText(providerId, identity?.loginMethod),
    accountLine: identity?.accountEmail ?? null,
    infoLines,
    metrics,
    extraLines: [],
    statusLine,
  };
}

// ----- Terminal width -----

export function terminalColumnCount(): number {
  const ttyCols = process.stdout.columns;
  if (typeof ttyCols === "number" && ttyCols > 0) return ttyCols;
  const env = process.env["COLUMNS"];
  if (env != null) {
    const parsed = Number.parseInt(env.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 80;
}

// ----- Grid rendering -----

function columnCount(terminalWidth: number): number {
  const usable = Math.max(MIN_CARD_WIDTH, terminalWidth);
  return Math.max(1, Math.trunc((usable + CARD_GAP) / (MIN_CARD_WIDTH + CARD_GAP)));
}

function cardWidth(terminalWidth: number, columns: number): number {
  const totalGaps = (columns - 1) * CARD_GAP;
  const available = Math.max(1, Math.trunc((terminalWidth - totalGaps) / columns));
  return Math.min(MAX_CARD_WIDTH, available);
}

function styleBorder(text: string, useColor: boolean): string {
  return useColor ? colorizeCardBorder(text) : text;
}

function fitContent(text: string, width: number): string {
  if (visibleLength(text) <= width) return text;
  return truncatePlain(stripAnsi(text), width);
}

type ContentStyle = "normal" | "subtle" | "border";

function sideBorder(content: string, innerWidth: number, useColor: boolean, contentStyle: ContentStyle = "normal"): string {
  const fitted = fitContent(content, innerWidth);
  const padding = Math.max(0, innerWidth - visibleLength(fitted));
  const padded = fitted + " ".repeat(padding);
  if (!useColor) return `\u2502 ${padded} \u2502`;
  const left = styleBorder("\u2502 ", useColor);
  const right = styleBorder(" \u2502", useColor);
  const styledContent = contentStyle === "border" ? styleBorder(padded, useColor) : padded;
  return left + styledContent + right;
}

function boxLine(kind: "top" | "bottom", innerWidth: number, useColor: boolean): string {
  const [l, r] = kind === "top" ? ["\u256D", "\u256E"] : ["\u2570", "\u256F"];
  const line = l + "\u2500".repeat(innerWidth + 2) + r;
  return styleBorder(line, useColor);
}

function separatorLine(innerWidth: number, useColor: boolean): string {
  return sideBorder("\u2500".repeat(innerWidth), innerWidth, useColor, "border");
}

function emptyCardLine(width: number, useColor: boolean): string {
  const innerWidth = Math.max(12, width - 4);
  return sideBorder("", innerWidth, useColor);
}

function planPill(text: string, useColor: boolean): string {
  if (text.length === 0) return "";
  const spaceIndex = text.indexOf(" ");
  const pieces = spaceIndex < 0 ? [text] : [text.slice(0, spaceIndex), text.slice(spaceIndex + 1)];
  if (pieces.length !== 2) return useColor ? colorizeCardPlanBox(text) : text;
  if (useColor) return colorizeCardPlanBox(pieces[0] ?? "") + " " + colorizeWarning(pieces[1] ?? "");
  return text;
}

function cardHeaderLine(card: CardModel, innerWidth: number, useColor: boolean): string {
  const title = useColor ? colorizeAccentBold(card.title, true) : card.title;
  const badge = useColor ? colorizeCardBadge(card.sourceLabel) : `[${card.sourceLabel}]`;
  const left = `${title} ${badge}`;
  const leftVisible = visibleLength(left);
  const rawPlanText = card.planBadge != null ? `PLAN ${card.planBadge}` : "";
  const maxPlanWidth = Math.max(0, innerWidth - leftVisible - 1);
  const planText = maxPlanWidth >= 8 ? truncatePlain(rawPlanText, maxPlanWidth) : "";
  const planVisible = visibleLength(planText);
  const gap = Math.max(1, innerWidth - leftVisible - planVisible);
  const plan = planPill(planText, useColor);
  return sideBorder(left + " ".repeat(gap) + plan, innerWidth, useColor);
}

function contentLine(content: string, innerWidth: number, useColor: boolean, style: ContentStyle = "normal"): string {
  const normalized = normalizeGlyphs(content);
  const stripped = stripAnsi(normalized);
  const strippedChars = Array.from(stripped);
  const clipped =
    strippedChars.length <= innerWidth
      ? normalized
      : innerWidth <= 1
        ? strippedChars.slice(0, innerWidth).join("")
        : strippedChars.slice(0, innerWidth - 1).join("") + "\u2026";
  const display = style === "subtle" && useColor ? colorizeSubtle(stripAnsi(clipped), true) : clipped;
  return sideBorder(display, innerWidth, useColor);
}

function detailLine(content: string, innerWidth: number, useColor: boolean): string {
  const normalized = normalizeGlyphs(content);
  const plain = stripAnsi(normalized);
  const colonIndex = plain.indexOf(":");
  if (colonIndex < 0) return contentLine(normalized, innerWidth, useColor);
  const rawLabel = plain.slice(0, colonIndex).trim() + ":";
  const rawValue = plain.slice(colonIndex + 1).trim();
  const labelText = useColor ? colorizeReadable(rawLabel) : rawLabel;
  const valueText = useColor ? colorizeAccent(rawValue, true) : rawValue;
  const gap = Math.max(1, innerWidth - visibleLength(labelText) - visibleLength(valueText));
  return sideBorder(labelText + " ".repeat(gap) + valueText, innerWidth, useColor);
}

function cardBlockBar(remaining: number, width: number, useColor: boolean): string {
  const clamped = clamp(remaining, 0, 100);
  const barWidth = Math.max(8, width);
  const rawFilled = Math.trunc((clamped / 100) * barWidth);
  const filled = clamp(rawFilled, 0, barWidth);
  const empty = Math.max(0, barWidth - filled);
  const filledBar = "\u2501".repeat(filled);
  if (!useColor) return filledBar + " ".repeat(empty);
  return colorizeCardPercent(filledBar, remaining, true) + colorizeSubtle("\u2500".repeat(empty), true);
}

function metricLabelLine(metric: CardMetric, innerWidth: number, useColor: boolean): string {
  const text = percentText(metric.remainingPercent, "left");
  const coloredPercent = colorizeCardPercent(text, metric.remainingPercent, useColor);
  const labelText = useColor ? colorizeReadable(metric.label) : metric.label;
  const gap = Math.max(1, innerWidth - visibleLength(labelText) - visibleLength(coloredPercent));
  return sideBorder(labelText + " ".repeat(gap) + coloredPercent, innerWidth, useColor);
}

function metricBarLine(metric: CardMetric, innerWidth: number, useColor: boolean): string {
  const barWidth = Math.max(4, innerWidth - 4);
  const bar = cardBlockBar(metric.remainingPercent, barWidth, useColor);
  return sideBorder(`[ ${bar} ]`, innerWidth, useColor);
}

function renderCard(card: CardModel, width: number, useColor: boolean): string[] {
  const innerWidth = Math.max(12, width - 4);
  const lines: string[] = [];
  lines.push(boxLine("top", innerWidth, useColor));
  lines.push(cardHeaderLine(card, innerWidth, useColor));

  const account = card.accountLine?.trim();
  if (account != null && account.length > 0) {
    lines.push(contentLine(`@ ${account}`, innerWidth, useColor, "subtle"));
  }

  lines.push(separatorLine(innerWidth, useColor));

  for (const infoLine of card.infoLines) lines.push(detailLine(infoLine, innerWidth, useColor));

  if (card.metrics.length > 0 && card.infoLines.length > 0) {
    lines.push(contentLine("", innerWidth, useColor));
  }

  card.metrics.forEach((metric, index) => {
    if (index > 0) lines.push(contentLine("", innerWidth, useColor));
    lines.push(metricLabelLine(metric, innerWidth, useColor));
    lines.push(metricBarLine(metric, innerWidth, useColor));
    if (metric.resetText != null) lines.push(contentLine(metric.resetText, innerWidth, useColor, "subtle"));
    if (metric.detailText != null) lines.push(contentLine(metric.detailText, innerWidth, useColor, "subtle"));
  });

  for (const extraLine of card.extraLines) lines.push(detailLine(extraLine, innerWidth, useColor));
  if (card.statusLine != null) lines.push(contentLine(card.statusLine, innerWidth, useColor));

  lines.push(boxLine("bottom", innerWidth, useColor));
  return lines;
}

function renderFailureFooter(failures: CardFailure[], useColor: boolean): string {
  const lines = ["Failed providers:"];
  for (const failure of failures) {
    const name = displayNameFor(failure.provider);
    if (failure.accountLabel != null && failure.accountLabel.length > 0) {
      lines.push(`  - ${name} (${failure.accountLabel}): ${failure.message}`);
    } else {
      lines.push(`  - ${name}: ${failure.message}`);
    }
  }
  const text = lines.join("\n");
  return useColor ? colorizeError(text, true) : text;
}

function renderFailuresOnly(failures: CardFailure[], useColor: boolean): string {
  if (failures.length === 0) return "";
  return renderFailureFooter(failures, useColor);
}

/** Render the responsive card grid. */
export function renderCards(
  cards: CardModel[],
  failures: CardFailure[],
  terminalWidth: number,
  useColor: boolean,
): string {
  if (cards.length === 0) return renderFailuresOnly(failures, useColor);

  const columns = columnCount(terminalWidth);
  const width = cardWidth(terminalWidth, columns);
  const chunks: string[] = [];

  for (let rowStart = 0; rowStart < cards.length; rowStart += columns) {
    const rowCards = cards.slice(rowStart, Math.min(rowStart + columns, cards.length));
    const rendered = rowCards.map((card) => renderCard(card, width, useColor));
    const rowHeight = rendered.reduce((max, lines) => Math.max(max, lines.length), 0);
    for (let lineIndex = 0; lineIndex < rowHeight; lineIndex += 1) {
      const parts = rendered.map((lines) => {
        if (lineIndex < lines.length - 1) return lines[lineIndex] ?? emptyCardLine(width, useColor);
        if (lineIndex === rowHeight - 1 && lines.length > 0) return lines[lines.length - 1] ?? emptyCardLine(width, useColor);
        return emptyCardLine(width, useColor);
      });
      chunks.push(parts.join(" ".repeat(CARD_GAP)));
    }
    if (rowStart + columns < cards.length) chunks.push("");
  }

  if (failures.length > 0) {
    if (chunks.length > 0) chunks.push("");
    chunks.push(renderFailureFooter(failures, useColor));
  }

  return chunks.join("\n");
}

// ----- Brief table rendering -----

const WARNING_USED_THRESHOLD = 85;
const TABLE_BORDER_OVERHEAD = 10;
const PROVIDER_COLUMN_MIN = 20;
const PROVIDER_COLUMN_FLOOR = 8;
const PROVIDER_COLUMN_MAX = 34;
const USAGE_COLUMN_MIN = 22;
const USAGE_COLUMN_FLOOR = 9;
const USAGE_COLUMN_WIDTH = 28;
const USAGE_BAR_MAX_WIDTH = 22;
const RESET_COLUMN_MIN = 8;
const RESET_COLUMN_FLOOR = 5;
const RESET_COLUMN_MAX = 10;

interface BriefRow {
  provider: string;
  providerName: string;
  sourceLabel: string;
  planBadge: string | null;
  accountLabel: string | null;
  metricLabel: string | null;
  usedPercent: number | null;
  resetLabel: string | null;
  resetAt: Date | null;
}

interface BriefColumns {
  provider: number;
  usage: number;
  reset: number;
}

function briefResetLabel(resetText: string | null): string | null {
  if (resetText == null) return null;
  let text = resetText.trim();
  if (text.length === 0) return null;
  if (text.startsWith("\u23F3 ")) text = text.slice(2);
  if (text.startsWith("Resets in ")) text = text.slice("Resets in ".length);
  else if (text.startsWith("Resets ")) text = text.slice("Resets ".length);
  return text.length === 0 ? null : text;
}

export function makeBriefRows(cards: CardModel[]): BriefRow[] {
  return cards.map((card) => {
    const metric = card.metrics[0];
    const usedPercent = metric != null ? clamp(100 - metric.remainingPercent, 0, 100) : null;
    return {
      provider: card.provider,
      providerName: card.title,
      sourceLabel: card.sourceLabel,
      planBadge: card.planBadge,
      accountLabel: card.accountLine,
      metricLabel: metric?.label ?? null,
      usedPercent,
      resetLabel: briefResetLabel(metric?.resetText ?? null),
      resetAt: metric?.resetAt ?? null,
    };
  });
}

function briefTruncate(text: string, width: number): string {
  if (width <= 0) return "";
  const chars = Array.from(text);
  if (chars.length <= width) return text;
  if (width <= 1) return chars.slice(0, width).join("");
  return chars.slice(0, width - 1).join("") + "\u2026";
}

function pad(text: string, width: number, alignRight = false): string {
  const visible = visibleLengthPlain(text);
  if (visible >= width) return text;
  const padding = " ".repeat(width - visible);
  return alignRight ? padding + text : text + padding;
}

function fitCell(text: string, width: number, alignRight = false): string {
  const visible = visibleLengthPlain(text);
  if (visible <= width) return pad(text, width, alignRight);
  const clipped = briefTruncate(stripAnsi(text), width);
  return alignRight ? pad(clipped, width, true) : clipped;
}

function providerPlainLabel(row: BriefRow): string {
  const account = row.accountLabel?.trim();
  if (account != null && account.length > 0) return `${row.providerName} \u00b7 ${account} \u00b7 ${row.sourceLabel}`;
  if (row.planBadge != null && row.planBadge.length > 0) {
    return `${row.providerName} \u00b7 ${row.sourceLabel} \u00b7 ${row.planBadge}`;
  }
  return `${row.providerName} \u00b7 ${row.sourceLabel}`;
}

function tableColumnWidths(rows: BriefRow[], terminalWidth: number): BriefColumns {
  const providerContent = rows.reduce((max, r) => Math.max(max, providerPlainLabel(r).length), PROVIDER_COLUMN_MIN);
  const resetContent = rows.reduce((max, r) => Math.max(max, r.resetLabel != null ? r.resetLabel.length : 0), 6);

  let providerWidth = Math.min(PROVIDER_COLUMN_MAX, Math.max(PROVIDER_COLUMN_MIN, providerContent));
  let usageWidth = USAGE_COLUMN_WIDTH;
  let resetWidth = Math.min(RESET_COLUMN_MAX, Math.max(RESET_COLUMN_MIN, resetContent));

  const total = () => providerWidth + usageWidth + resetWidth + TABLE_BORDER_OVERHEAD;

  while (total() > terminalWidth) {
    if (usageWidth > USAGE_COLUMN_MIN) usageWidth -= 1;
    else if (providerWidth > PROVIDER_COLUMN_MIN) providerWidth -= 1;
    else if (resetWidth > RESET_COLUMN_MIN) resetWidth -= 1;
    else break;
  }
  while (total() > terminalWidth) {
    if (providerWidth > PROVIDER_COLUMN_FLOOR) providerWidth -= 1;
    else if (usageWidth > USAGE_COLUMN_FLOOR) usageWidth -= 1;
    else if (resetWidth > RESET_COLUMN_FLOOR) resetWidth -= 1;
    else break;
  }

  return { provider: providerWidth, usage: usageWidth, reset: resetWidth };
}

function tableBorderLine(line: string, useColor: boolean): string {
  return useColor ? colorizeCardBorder(line) : line;
}

function styledHeaderLabel(text: string, width: number, useColor: boolean, alignRight = false): string {
  const styled = useColor ? colorizeReadable(text) : text;
  return pad(styled, width, alignRight);
}

function tableTop(cols: BriefColumns, useColor: boolean): string {
  const line =
    "\u250C" +
    "\u2500".repeat(cols.provider + 2) +
    "\u252C" +
    "\u2500".repeat(cols.usage + 2) +
    "\u252C" +
    "\u2500".repeat(cols.reset + 2) +
    "\u2510";
  return tableBorderLine(line, useColor);
}

function tableDivider(cols: BriefColumns, useColor: boolean): string {
  const line =
    "\u251C" +
    "\u2500".repeat(cols.provider + 2) +
    "\u253C" +
    "\u2500".repeat(cols.usage + 2) +
    "\u253C" +
    "\u2500".repeat(cols.reset + 2) +
    "\u2524";
  return tableBorderLine(line, useColor);
}

function tableBottom(cols: BriefColumns, useColor: boolean): string {
  const line =
    "\u2514" +
    "\u2500".repeat(cols.provider + 2) +
    "\u2534" +
    "\u2500".repeat(cols.usage + 2) +
    "\u2534" +
    "\u2500".repeat(cols.reset + 2) +
    "\u2518";
  return tableBorderLine(line, useColor);
}

function tableHeaderRow(cols: BriefColumns, useColor: boolean): string {
  const provider = styledHeaderLabel("Provider", cols.provider, useColor);
  const usage = styledHeaderLabel("Usage", cols.usage, useColor);
  const reset = styledHeaderLabel("Reset", cols.reset, useColor, true);
  return `\u2502 ${provider} \u2502 ${usage} \u2502 ${reset} \u2502`;
}

function styledProviderPlan(plan: string | null, prefix: string, width: number, useColor: boolean): string {
  if (plan == null || width <= 0) return "";
  const text = prefix + briefTruncate(plan, width);
  return useColor ? colorizeReadableMuted(text) : text;
}

function plainProviderCell(row: BriefRow, width: number): string {
  const account = row.accountLabel?.trim();
  if (account != null && account.length > 0) return fitCell(providerPlainLabel(row), width);
  if (row.planBadge == null || row.planBadge.length === 0) return fitCell(providerPlainLabel(row), width);
  const prefix = `${row.providerName} \u00b7 ${row.sourceLabel} \u00b7 `;
  const planWidth = Math.max(0, width - prefix.length);
  if (planWidth > 0) return pad(prefix + briefTruncate(row.planBadge, planWidth), width);
  return fitCell(`${row.providerName} \u00b7 ${row.sourceLabel}`, width);
}

function styledProviderCell(row: BriefRow, width: number, useColor: boolean): string {
  const account = row.accountLabel?.trim();
  if (account != null && account.length > 0) {
    const fitted = fitCell(providerPlainLabel(row), width);
    return useColor ? colorizeReadable(fitted) : fitted;
  }
  if (!useColor) return plainProviderCell(row, width);

  const sourceVisibleWidth = row.sourceLabel.length + 2;
  const prefixVisibleWidth = row.providerName.length + 1 + sourceVisibleWidth;
  const plan = row.planBadge != null && row.planBadge.length > 0 ? row.planBadge : null;
  const planPrefix = " \u00b7 ";
  const planWidth = plan != null ? Math.max(0, width - prefixVisibleWidth - planPrefix.length) : 0;
  const styled =
    colorizeReadable(row.providerName) +
    " " +
    colorizeCardBadge(row.sourceLabel) +
    styledProviderPlan(plan, planPrefix, planWidth, useColor);
  return fitCell(styled, width);
}

function cardUsedBar(used: number, width: number, useColor: boolean): string {
  const clamped = clamp(used, 0, 100);
  const barWidth = Math.max(4, width);
  const rawFilled = Math.trunc((clamped / 100) * barWidth);
  const filled = clamp(rawFilled, 0, barWidth);
  const empty = Math.max(0, barWidth - filled);
  const bar = "\u2588".repeat(filled) + "\u2591".repeat(empty);
  return useColor ? colorizeCardUsedPercent(bar, clamped, true) : bar;
}

function styledResetCell(text: string, width: number, useColor: boolean): string {
  const styled = useColor ? colorizeReadableMuted(text) : text;
  return fitCell(styled, width, true);
}

function dataRow(row: BriefRow, cols: BriefColumns, useColor: boolean): string {
  const provider = styledProviderCell(row, cols.provider, useColor);
  let usage: string;
  if (row.usedPercent != null) {
    const percent = `${Math.round(row.usedPercent)}%`;
    const barWidth = Math.max(4, Math.min(USAGE_BAR_MAX_WIDTH, cols.usage - visibleLengthPlain(percent) - 1));
    const bar = cardUsedBar(row.usedPercent, barWidth, useColor);
    const coloredPercent = colorizeCardUsedPercent(percent, row.usedPercent, useColor);
    usage = pad(`${coloredPercent} ${bar}`, cols.usage);
  } else {
    usage = pad("\u2014", cols.usage);
  }
  const reset = styledResetCell(row.resetLabel ?? "\u2014", cols.reset, useColor);
  return `\u2502 ${provider} \u2502 ${usage} \u2502 ${reset} \u2502`;
}

function tableLines(rows: BriefRow[], terminalWidth: number, useColor: boolean): string[] {
  const cols = tableColumnWidths(rows, terminalWidth);
  const lines = [tableTop(cols, useColor), tableHeaderRow(cols, useColor), tableDivider(cols, useColor)];
  for (const row of rows) lines.push(dataRow(row, cols, useColor));
  lines.push(tableBottom(cols, useColor));
  return lines;
}

function wrapText(text: string, firstPrefix: string, continuationPrefix: string, width: number): string[] {
  const lineWidth = Math.max(16, width);
  const lines: string[] = [];
  let line = firstPrefix;
  let hasContent = false;
  for (const word of text.split(" ")) {
    const separator = hasContent ? " " : "";
    if (line.length + separator.length + word.length <= lineWidth) {
      line += separator + word;
      hasContent = true;
      continue;
    }
    if (hasContent) lines.push(line);
    else if (line.length > 0) lines.push(briefTruncate(line, lineWidth));
    const available = Math.max(1, lineWidth - continuationPrefix.length);
    line = continuationPrefix + briefTruncate(word, available);
    hasContent = true;
  }
  if (hasContent) lines.push(line);
  return lines;
}

function resetDurationMinutes(labelText: string): number | null {
  let minutes = 0;
  let matched = false;
  const day = labelText.match(/(\d+)d/);
  if (day != null) {
    matched = true;
    minutes += Number.parseInt(day[1] ?? "0", 10) * 24 * 60;
  }
  const hour = labelText.match(/(\d+)h/);
  if (hour != null) {
    matched = true;
    minutes += Number.parseInt(hour[1] ?? "0", 10) * 60;
  }
  const minute = labelText.match(/(\d+)m/);
  if (minute != null) {
    matched = true;
    minutes += Number.parseInt(minute[1] ?? "0", 10);
  }
  return matched ? minutes : null;
}

function resetSortDate(labelText: string, now: Date): Date | null {
  const minutes = resetDurationMinutes(labelText);
  if (minutes == null) return null;
  return new Date(now.getTime() + minutes * 60 * 1000);
}

function nextResetSummary(rows: BriefRow[], now: Date): string | null {
  const candidates = rows
    .map((row) => {
      if (row.resetLabel == null || row.resetLabel.length === 0 || row.resetLabel === "\u2014") return null;
      const sortDate = row.resetAt ?? resetSortDate(row.resetLabel, now);
      if (sortDate == null) return null;
      return { row, label: row.resetLabel, sortDate };
    })
    .filter((entry): entry is { row: BriefRow; label: string; sortDate: Date } => entry != null);
  if (candidates.length === 0) return null;
  const best = candidates.reduce((min, entry) => (entry.sortDate < min.sortDate ? entry : min));
  const separator = resetDurationMinutes(best.label) == null ? " \u00b7 " : " in ";
  return `${best.row.providerName}${separator}${best.label}`;
}

function timestampString(now: Date): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  let tz = "";
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZoneName: "short" }).formatToParts(now);
    tz = parts.find((part) => part.type === "timeZoneName")?.value ?? "";
  } catch {
    tz = "";
  }
  const base = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}`;
  return tz.length > 0 ? `${base} ${tz}` : base;
}

function titleLine(now: Date, terminalWidth: number, useColor: boolean): string {
  const raw = "codexbar \u2022 AI Usage & Limits";
  const left = useColor ? colorizeAccentBold(raw, true) : raw;
  const timestamp = timestampString(now);
  if (visibleLengthPlain(left) + timestamp.length + 1 > terminalWidth) {
    if (visibleLengthPlain(left) <= terminalWidth) return left;
    return briefTruncate(stripAnsi(left), terminalWidth);
  }
  const gap = Math.max(1, terminalWidth - visibleLengthPlain(left) - timestamp.length);
  const right = useColor ? colorizeSubtle(timestamp, true) : timestamp;
  return left + " ".repeat(gap) + right;
}

function summaryLines(rows: BriefRow[], now: Date, terminalWidth: number, useColor: boolean): string[] {
  const parts: string[] = [];
  const nextReset = nextResetSummary(rows, now);
  if (nextReset != null) parts.push(`Next reset: ${nextReset}`);
  const text = parts.join(" \u2022 ");
  if (text.length === 0) return [];
  const lines = wrapText(text, "", "  ", terminalWidth);
  return useColor ? lines.map((line) => colorizeReadable(line)) : lines;
}

function warningLines(rows: BriefRow[], terminalWidth: number, useColor: boolean): string[] {
  const warnings = rows
    .map((row) => {
      if (row.usedPercent == null || row.usedPercent < WARNING_USED_THRESHOLD) return null;
      const label = row.metricLabel ?? "Usage";
      return `${row.providerName} ${label}: ${Math.round(row.usedPercent)}% used`;
    })
    .filter((entry): entry is string => entry != null);
  if (warnings.length === 0) return [];
  const lines = wrapText(warnings.join("; "), "\u26A0 Warnings: ", "  ", terminalWidth);
  return useColor ? lines.map((line) => colorizeWarning(line)) : lines;
}

/** Render the compact `--brief` table. */
export function renderBrief(
  cards: CardModel[],
  failures: CardFailure[],
  terminalWidth: number,
  useColor: boolean,
  now: Date = new Date(),
): string {
  const rows = makeBriefRows(cards);
  if (rows.length === 0) return renderFailuresOnly(failures, useColor);

  const lines: string[] = [];
  lines.push(titleLine(now, terminalWidth, useColor));
  lines.push(...summaryLines(rows, now, terminalWidth, useColor));
  lines.push("");
  lines.push(...tableLines(rows, terminalWidth, useColor));

  const warnings = warningLines(rows, terminalWidth, useColor);
  if (warnings.length > 0) {
    lines.push("");
    lines.push(...warnings);
  }

  if (failures.length > 0) {
    lines.push("");
    lines.push(renderFailureFooter(failures, useColor));
  }

  return lines.join("\n");
}
