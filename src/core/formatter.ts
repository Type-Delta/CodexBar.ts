// Usage formatting — direct port of `UsageFormatter.swift`, en-US strings only.
//
// The Swift localization provider is intentionally not ported: this uses the hardcoded en-US
// fallback strings from `UsageFormatter.localized`. Owned by Slice A.

import type { RateWindow } from "./models.ts";

export type ResetTimeDisplayStyle = "countdown" | "absolute";

const EN_US = "en-US";

/** Mirrors Swift `String(format: "%.0f", value)` for non-negative percents/counts. */
function fixed0(value: number): string {
  return Math.round(value).toString();
}

function timeString(date: Date): string {
  return new Intl.DateTimeFormat(EN_US, { hour: "numeric", minute: "2-digit" }).format(date);
}

function monthDayTimeString(date: Date): string {
  return new Intl.DateTimeFormat(EN_US, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** `percentText(42.3, "used")` → "42% used"; sub-1% → "<1% used". */
export function percentText(percent: number, suffix: string): string {
  const clamped = Math.min(100, Math.max(0, percent));
  if (clamped > 0 && clamped < 1) return `<1% ${suffix}`;
  return `${fixed0(clamped)}% ${suffix}`;
}

/** Chooses the "used" / "left" suffix and delegates to `percentText`. */
export function usageLine(remaining: number, used: number, showUsed: boolean): string {
  const percent = showUsed ? used : remaining;
  const suffix = showUsed ? "used" : "left";
  return percentText(percent, suffix);
}

/** Bare percent string, no suffix. `<1%` for the sub-1% case. */
export function percentString(percent: number): string {
  const clamped = Math.min(100, Math.max(0, percent));
  if (clamped > 0 && clamped < 1) return "<1%";
  return `${fixed0(clamped)}%`;
}

/** "in 2h 30m" style relative countdown. Returns "now" when <1s remains. */
export function resetCountdownDescription(date: Date, now: Date = new Date()): string {
  const seconds = Math.max(0, (date.getTime() - now.getTime()) / 1000);
  if (seconds < 1) return "now";

  const totalMinutes = Math.max(1, Math.ceil(seconds / 60));
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor(totalMinutes / 60) % 24;
  const minutes = totalMinutes % 60;

  if (days > 0) {
    if (hours > 0) return `in ${days}d ${hours}h`;
    if (minutes > 0) return `in ${days}d ${minutes}m`;
    return `in ${days}d`;
  }
  if (hours > 0) {
    if (minutes > 0) return `in ${hours}h ${minutes}m`;
    return `in ${hours}h`;
  }
  return `in ${totalMinutes}m`;
}

/** Human-friendly reset phrasing: today time / "tomorrow, time" / "Mon d, time". */
export function resetDescription(date: Date, now: Date = new Date()): string {
  if (isSameDay(date, now)) return timeString(date);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (isSameDay(date, tomorrow)) return `tomorrow, ${timeString(date)}`;
  return monthDayTimeString(date);
}

/** Full "Resets …" line for a window, or null when nothing is known. */
export function resetLine(window: RateWindow, style: ResetTimeDisplayStyle, now: Date = new Date()): string | null {
  const date = window.resetsAt;
  if (date != null) {
    if (style === "countdown") {
      const countdown = resetCountdownDescription(date, now);
      if (countdown === "now") return "Resets now";
      if (countdown.startsWith("in ")) return `Resets in ${countdown.slice(3)}`;
      return `Resets ${countdown}`;
    }
    return `Resets ${resetDescription(date, now)}`;
  }

  const desc = window.resetDescription;
  if (desc != null) {
    const trimmed = desc.trim();
    if (trimmed.length === 0) return null;
    const lower = trimmed.toLowerCase();
    if (lower.startsWith("resets in ")) return `Resets in ${trimmed.slice("Resets in ".length)}`;
    if (lower.startsWith("resets ")) return `Resets ${trimmed.slice("Resets ".length)}`;
    return `Resets ${trimmed}`;
  }
  return null;
}

/** "Updated just now" / "Updated Nm ago" / "Updated Nh ago" / "Updated <time>" (cross-platform branch). */
export function updatedString(date: Date, now: Date = new Date()): string {
  const deltaSeconds = (now.getTime() - date.getTime()) / 1000;
  if (Math.abs(deltaSeconds) < 60) return "Updated just now";

  const wholeHoursBetween = Math.floor((now.getTime() - date.getTime()) / 3_600_000);
  if (wholeHoursBetween < 24) {
    const seconds = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 1000));
    if (seconds < 3600) {
      const minutes = Math.max(1, Math.floor(seconds / 60));
      return `Updated ${minutes}m ago`;
    }
    const wholeHours = Math.max(1, Math.floor(seconds / 3600));
    return `Updated ${wholeHours}h ago`;
  }
  return `Updated ${timeString(date)}`;
}

/** Decimal credits with up to 2 fraction digits and thousands separators. */
export function creditsNumberString(value: number): string {
  return new Intl.NumberFormat(EN_US, { maximumFractionDigits: 2 }).format(value);
}

/** "1,234.5 left" */
export function creditsString(value: number): string {
  return `${creditsNumberString(value)} left`;
}

/** Whole number unless there is a fractional part >= 0.005. */
export function kiroCreditNumber(value: number): string {
  const rounded = Math.round(value);
  if (Math.abs(value - rounded) < 0.005) return fixed0(rounded);
  return value.toFixed(2);
}

/** "$54.72" / "-$54.72" — always en-US USD. */
export function usdString(value: number): string {
  return new Intl.NumberFormat(EN_US, { style: "currency", currency: "USD" }).format(value);
}

/** Currency string with an explicit currency code, always en-US locale. */
export function currencyString(value: number, currencyCode: string): string {
  return new Intl.NumberFormat(EN_US, { style: "currency", currency: currencyCode }).format(value);
}

/** Like `currencyString` but drops fraction digits unless |value| < 1. */
export function compactCurrencyString(value: number, currencyCode: string): string {
  if (value !== 0 && Math.abs(value) < 1) return currencyString(value, currencyCode);
  return new Intl.NumberFormat(EN_US, {
    style: "currency",
    currency: currencyCode,
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(value);
}

/** "1.5K" / "15K" / "2M" / "3.4B"; values under 1,000 are printed verbatim. */
export function tokenCountString(value: number): string {
  const absValue = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  const units: Array<{ threshold: number; divisor: number; suffix: string }> = [
    { threshold: 1_000_000_000, divisor: 1_000_000_000, suffix: "B" },
    { threshold: 1_000_000, divisor: 1_000_000, suffix: "M" },
    { threshold: 1_000, divisor: 1_000, suffix: "K" },
  ];

  for (const unit of units) {
    if (absValue >= unit.threshold) {
      const scaled = absValue / unit.divisor;
      let formatted: string;
      if (scaled >= 10) {
        formatted = fixed0(scaled);
      } else {
        let s = scaled.toFixed(1);
        if (s.endsWith(".0")) s = s.slice(0, -2);
        formatted = s;
      }
      return `${sign}${formatted}${unit.suffix}`;
    }
  }
  return `${value}`;
}

/** "1.5 KB" / "12 MB" / "3 GB"; abbreviated units. */
export function byteCountString(bytes: number): string {
  const sign = bytes < 0 ? "-" : "";
  const absBytes = Math.abs(bytes);
  const units: Array<{ threshold: number; divisor: number; suffix: string }> = [
    { threshold: 1024 * 1024 * 1024, divisor: 1024 * 1024 * 1024, suffix: "GB" },
    { threshold: 1024 * 1024, divisor: 1024 * 1024, suffix: "MB" },
    { threshold: 1024, divisor: 1024, suffix: "KB" },
  ];

  for (const unit of units) {
    if (absBytes >= unit.threshold) {
      const scaled = absBytes / unit.divisor;
      const useInt = scaled >= 10 || Math.trunc(scaled) === scaled;
      const formatted = useInt ? fixed0(scaled) : scaled.toFixed(1);
      return `${sign}${formatted} ${unit.suffix}`;
    }
  }
  return `${bytes} B`;
}

/** Same magnitudes as `byteCountString`, spelled out ("megabytes" instead of "MB"). */
export function byteCountStringLong(bytes: number): string {
  const sign = bytes < 0 ? "-" : "";
  const absBytes = Math.abs(bytes);
  const units: Array<{ threshold: number; divisor: number; singular: string; plural: string }> = [
    { threshold: 1024 * 1024 * 1024, divisor: 1024 * 1024 * 1024, singular: "gigabyte", plural: "gigabytes" },
    { threshold: 1024 * 1024, divisor: 1024 * 1024, singular: "megabyte", plural: "megabytes" },
    { threshold: 1024, divisor: 1024, singular: "kilobyte", plural: "kilobytes" },
  ];

  for (const unit of units) {
    if (absBytes >= unit.threshold) {
      const scaled = absBytes / unit.divisor;
      const useInt = scaled >= 10 || Math.trunc(scaled) === scaled;
      const formatted = useInt ? fixed0(scaled) : scaled.toFixed(1);
      const displayScale = useInt ? 1.0 : 10.0;
      const displayedValue = Math.round(scaled * displayScale) / displayScale;
      const word = displayedValue === 1 ? unit.singular : unit.plural;
      return `${sign}${formatted} ${word}`;
    }
  }
  const word = absBytes === 1 ? "byte" : "bytes";
  return `${bytes} ${word}`;
}

/** "1.5k" for >= 1000, otherwise whole number. */
export function creditShort(value: number): string {
  if (value >= 1000) {
    const k = value / 1000;
    return `${k.toFixed(1)}k`;
  }
  return fixed0(value);
}

/** Collapse to a single line, trim, and ellipsize past `max` characters. */
export function truncatedSingleLine(text: string, max = 80): string {
  const single = text.replace(/\n/g, " ").trim();
  if (single.length <= max) return single;
  return `${single.slice(0, max)}\u2026`;
}

/** Strip trailing date/version suffixes from a model id for display. */
export function modelDisplayName(raw: string): string {
  let cleaned = raw.trim();
  if (cleaned.length === 0) return raw;

  const patterns = [/(?:-|\s)\d{8}$/, /(?:-|\s)\d{4}-\d{2}-\d{2}$/, /\s\d{4}\s\d{4}$/];
  for (const pattern of patterns) {
    const match = cleaned.match(pattern);
    if (match && match.index !== undefined) {
      cleaned = cleaned.slice(0, match.index);
      break;
    }
  }
  cleaned = cleaned.replace(/[ \t-]+$/, "");
  return cleaned.length === 0 ? raw : cleaned;
}

/** Static hint appended to cost estimates. */
export const costEstimateHint = "Estimated from local logs \u00b7 may differ from your bill";

/** Namespace object mirroring the Swift `UsageFormatter` static API for downstream ergonomics. */
export const UsageFormatter = {
  percentText,
  usageLine,
  percentString,
  resetCountdownDescription,
  resetDescription,
  resetLine,
  updatedString,
  creditsString,
  creditsNumberString,
  kiroCreditNumber,
  usdString,
  currencyString,
  compactCurrencyString,
  tokenCountString,
  byteCountString,
  byteCountStringLong,
  creditShort,
  truncatedSingleLine,
  modelDisplayName,
  costEstimateHint,
} as const;
