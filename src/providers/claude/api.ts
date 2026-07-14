// Claude usage API client + OAuth-response mapping — port of `ClaudeOAuthUsageFetcher` and the
// `mapOAuthUsage` window mapping in `ClaudeUsageFetcher.swift`.
//
// GET https://api.anthropic.com/api/oauth/usage with `Authorization: Bearer <token>` and
// `anthropic-beta: oauth-2025-04-20`. Windows map: five_hour → primary (300m), seven_day →
// secondary (10080m), seven_day_sonnet/opus → tertiary/extra. Plan inference mirrors `ClaudePlan`.
//
// Owned by Slice C.

import { CLIError, ExitCode } from "../../cli/io.ts";
import type { NamedRateWindow, RateWindow, UsageSnapshot } from "../../core/models.ts";
import type { FetchLike } from "../query.ts";

const BASE_URL = "https://api.anthropic.com";
const USAGE_PATH = "/api/oauth/usage";
const BETA_HEADER = "oauth-2025-04-20";
const FALLBACK_CLAUDE_CODE_VERSION = "2.1.0";

const SESSION_WINDOW_MINUTES = 5 * 60; // 300
const WEEKLY_WINDOW_MINUTES = 7 * 24 * 60; // 10080

/** A single window in the OAuth usage response. `utilization` is a percent (0–100). */
export interface OAuthUsageWindow {
  utilization?: number | null;
  resets_at?: string | number | null;
}

/** Shape of the `GET /api/oauth/usage` response (only the fields this port consumes). */
export interface OAuthUsageResponse {
  five_hour?: OAuthUsageWindow | null;
  seven_day?: OAuthUsageWindow | null;
  seven_day_oauth_apps?: OAuthUsageWindow | null;
  seven_day_opus?: OAuthUsageWindow | null;
  seven_day_sonnet?: OAuthUsageWindow | null;
}

/** Parse an ISO-8601 string or an epoch (seconds/millis) into a `Date`, or `null`. */
export function parseResetValue(value: string | number | null | undefined): Date | null {
  if (value == null) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    const ms = value < 1e12 ? value * 1000 : value;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const ts = Date.parse(trimmed);
  return Number.isNaN(ts) ? null : new Date(ts);
}

function claudeCodeUserAgent(version: string | null): string {
  const trimmed = version?.trim();
  return `claude-code/${trimmed != null && trimmed.length > 0 ? trimmed : FALLBACK_CLAUDE_CODE_VERSION}`;
}

/** Perform the OAuth usage GET. Throws typed `CLIError`s for 401 / 429 / other HTTP failures. */
export async function fetchClaudeUsage(
  fetchImpl: FetchLike,
  opts: { accessToken: string; timeoutMs: number; version?: string | null },
): Promise<OAuthUsageResponse> {
  let response: Response;
  try {
    response = await fetchImpl(BASE_URL + USAGE_PATH, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${opts.accessToken}`,
        Accept: "application/json",
        "Content-Type": "application/json",
        "anthropic-beta": BETA_HEADER,
        "User-Agent": claudeCodeUserAgent(opts.version ?? null),
      },
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
  } catch (err) {
    // Let abort/timeout errors propagate untouched so the query layer maps them to ExitCode.timeout.
    const name = (err as { name?: string } | null)?.name;
    if (name === "AbortError" || name === "TimeoutError") throw err;
    throw new CLIError(
      `Claude OAuth network error: ${(err as Error)?.message ?? String(err)}`,
      ExitCode.failure,
      "claude",
    );
  }

  if (response.status === 200) {
    return (await response.json()) as OAuthUsageResponse;
  }
  if (response.status === 401) {
    throw new CLIError(
      "Claude OAuth request unauthorized. Run `claude` to re-authenticate.",
      ExitCode.failure,
      "claude",
    );
  }
  if (response.status === 429) {
    throw new CLIError(
      "Claude OAuth usage endpoint is rate limited by Anthropic right now. Wait a few minutes, then retry.",
      ExitCode.failure,
      "claude",
    );
  }
  const body = (await response.text().catch(() => "")).slice(0, 400);
  throw new CLIError(
    `Claude OAuth error: HTTP ${response.status}${body.length > 0 ? ` – ${body}` : ""}`,
    ExitCode.failure,
    "claude",
  );
}

// ----- Plan inference (port of ClaudePlan) -----

type ClaudePlan = "max" | "pro" | "team" | "enterprise" | "ultra";

const BRANDED: Record<ClaudePlan, string> = {
  max: "Claude Max",
  pro: "Claude Pro",
  team: "Claude Team",
  enterprise: "Claude Enterprise",
  ultra: "Claude Ultra",
};

function normalizedWords(text: string | null): string[] {
  if (text == null) return [];
  return text
    .trim()
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter((w) => w.length > 0);
}

/** `fromRateLimitTier` — note: no `ultra` here, matching the Swift source. */
function planFromRateLimitTier(tier: string | null): ClaudePlan | null {
  const t = (tier ?? "").trim().toLowerCase();
  if (t.includes("max")) return "max";
  if (t.includes("pro")) return "pro";
  if (t.includes("team")) return "team";
  if (t.includes("enterprise")) return "enterprise";
  return null;
}

/** `fromCompatibilityLoginMethod` — word-based, includes `ultra`. */
function planFromCompatibility(text: string | null): ClaudePlan | null {
  const words = normalizedWords(text);
  if (words.length === 0) return null;
  if (words.includes("max")) return "max";
  if (words.includes("pro")) return "pro";
  if (words.includes("team")) return "team";
  if (words.includes("enterprise")) return "enterprise";
  if (words.includes("ultra")) return "ultra";
  return null;
}

/** `Max 5x` / `Max 20x` suffix when the rate-limit tier carries a usage multiplier. */
function maxUsageMultiplier(tier: string | null): string | null {
  const words = normalizedWords(tier);
  const maxIndex = words.indexOf("max");
  if (maxIndex < 0 || maxIndex + 1 >= words.length) return null;
  const candidate = words[maxIndex + 1]!;
  if (!candidate.endsWith("x")) return null;
  const digits = candidate.slice(0, -1);
  if (digits.length === 0 || !/^\d+$/.test(digits)) return null;
  return candidate;
}

function brandedLoginMethod(plan: ClaudePlan, rateLimitTier: string | null): string {
  if (plan === "max") {
    const multiplier = maxUsageMultiplier(rateLimitTier);
    if (multiplier != null) return `${BRANDED.max} ${multiplier}`;
  }
  return BRANDED[plan];
}

/** Mirrors `ClaudePlan.oauthLoginMethod(subscriptionType:rateLimitTier:)`. */
export function claudeOAuthLoginMethod(subscriptionType: string | null, rateLimitTier: string | null): string | null {
  const plan = planFromCompatibility(subscriptionType) ?? planFromRateLimitTier(rateLimitTier);
  if (plan == null) return null;
  return brandedLoginMethod(plan, rateLimitTier);
}

// ----- Response → UsageSnapshot mapping -----

function makeWindow(window: OAuthUsageWindow | null | undefined, windowMinutes: number): RateWindow | null {
  if (window == null || typeof window.utilization !== "number") return null;
  return {
    usedPercent: window.utilization,
    windowMinutes,
    resetsAt: parseResetValue(window.resets_at),
    resetDescription: null,
  };
}

/**
 * Map a decoded OAuth usage response into a `UsageSnapshot`.
 *
 * - `five_hour` → `primary` (300m). When absent, a synthetic 0% placeholder is produced with
 *   `isSyntheticPlaceholder: true` (matching the Swift web-path behaviour for a missing session).
 * - `seven_day` → `secondary` (10080m).
 * - `seven_day_sonnet` / `seven_day_opus` → `tertiary` (first present) and an extra rate window
 *   (the other, when both are present).
 */
export function mapClaudeUsage(
  response: OAuthUsageResponse,
  opts: { subscriptionType?: string | null; rateLimitTier?: string | null; now?: Date },
): UsageSnapshot {
  const now = opts.now ?? new Date();

  // Swift (ClaudeUsageFetcher.swift:1049-1053): promote the first available window into `primary`,
  // preferring the 5-hour session, then the weekly windows (seven_day → seven_day_oauth_apps →
  // seven_day_sonnet → seven_day_opus). Only when NONE exist does the port fall back to a synthetic
  // 0% session placeholder. For enterprise/credit accounts with no live 5-hour window this surfaces
  // the real weekly usage as the session instead of a fake "100% left".
  const primary: RateWindow =
    makeWindow(response.five_hour, SESSION_WINDOW_MINUTES) ??
    makeWindow(response.seven_day, WEEKLY_WINDOW_MINUTES) ??
    makeWindow(response.seven_day_oauth_apps, WEEKLY_WINDOW_MINUTES) ??
    makeWindow(response.seven_day_sonnet, WEEKLY_WINDOW_MINUTES) ??
    makeWindow(response.seven_day_opus, WEEKLY_WINDOW_MINUTES) ?? {
      usedPercent: 0,
      windowMinutes: SESSION_WINDOW_MINUTES,
      resetsAt: null,
      resetDescription: null,
      isSyntheticPlaceholder: true,
    };

  // Weekly (secondary) is always the seven_day window (Swift ClaudeUsageFetcher.swift:1083); when
  // five_hour was absent, primary and secondary both reflect the weekly window, matching Swift.
  const secondary = makeWindow(response.seven_day, WEEKLY_WINDOW_MINUTES);
  const sonnet = makeWindow(response.seven_day_sonnet, WEEKLY_WINDOW_MINUTES);
  const opus = makeWindow(response.seven_day_opus, WEEKLY_WINDOW_MINUTES);
  const tertiary = sonnet ?? opus;

  const extraRateWindows: NamedRateWindow[] = [];
  if (sonnet != null && opus != null) {
    extraRateWindows.push({ id: "seven_day_opus", title: "Opus (weekly)", window: opus, usageKnown: true });
  }

  const loginMethod = claudeOAuthLoginMethod(opts.subscriptionType ?? null, opts.rateLimitTier ?? null);

  const snapshot: UsageSnapshot = {
    primary,
    secondary,
    tertiary,
    updatedAt: now,
    identity: {
      providerID: "claude",
      accountEmail: null,
      accountOrganization: null,
      loginMethod,
    },
    dataConfidence: "exact",
  };
  if (extraRateWindows.length > 0) snapshot.extraRateWindows = extraRateWindows;
  return snapshot;
}
