// Codex usage API client + mapping — port of the `wham/usage` fetch (docs/codex-oauth.md).
//
// GET https://chatgpt.com/backend-api/wham/usage with `Authorization: Bearer <token>`,
// `ChatGPT-Account-Id: <account_id>`, `User-Agent: codex-cli`. Maps primary/secondary windows and
// prepaid credits. Owned by Slice C.

import { CLIError, ExitCode } from "../../cli/io.ts";
import type { CreditsSnapshot, RateWindow, UsageSnapshot } from "../../core/models.ts";
import type { FetchLike } from "../query.ts";
import { parseResetValue } from "../claude/api.ts";

const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";

/** One rate-limit window from the Codex usage response. */
export interface CodexUsageWindow {
  used_percent?: number | null;
  reset_at?: number | string | null;
  limit_window_seconds?: number | null;
}

/** Shape of the Codex `wham/usage` response (only the fields this port consumes). */
export interface CodexUsageResponse {
  plan_type?: string | null;
  rate_limit?: {
    primary_window?: CodexUsageWindow | null;
    secondary_window?: CodexUsageWindow | null;
  } | null;
  credits?: {
    has_credits?: boolean | null;
    unlimited?: boolean | null;
    balance?: number | null;
  } | null;
}

/** Perform the Codex usage GET. Throws typed `CLIError`s on HTTP failure; abort errors propagate. */
export async function fetchCodexUsage(
  fetchImpl: FetchLike,
  opts: { accessToken: string; accountId?: string | null; timeoutMs: number },
): Promise<CodexUsageResponse> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${opts.accessToken}`,
    Accept: "application/json",
    "User-Agent": "codex-cli",
  };
  if (opts.accountId != null && opts.accountId.length > 0) headers["ChatGPT-Account-Id"] = opts.accountId;

  let response: Response;
  try {
    response = await fetchImpl(USAGE_URL, { method: "GET", headers, signal: AbortSignal.timeout(opts.timeoutMs) });
  } catch (err) {
    const name = (err as { name?: string } | null)?.name;
    if (name === "AbortError" || name === "TimeoutError") throw err;
    throw new CLIError(`Codex usage network error: ${(err as Error)?.message ?? String(err)}`, ExitCode.failure, "codex");
  }

  if (response.status === 200) return (await response.json()) as CodexUsageResponse;
  if (response.status === 401) {
    throw new CLIError("Codex usage request unauthorized. Run `codex` to re-authenticate.", ExitCode.failure, "codex");
  }
  const body = (await response.text().catch(() => "")).slice(0, 400);
  throw new CLIError(
    `Codex usage error: HTTP ${response.status}${body.length > 0 ? ` – ${body}` : ""}`,
    ExitCode.failure,
    "codex",
  );
}

function makeWindow(window: CodexUsageWindow | null | undefined): RateWindow | null {
  if (window == null || typeof window.used_percent !== "number") return null;
  const seconds = typeof window.limit_window_seconds === "number" ? window.limit_window_seconds : null;
  return {
    usedPercent: window.used_percent,
    windowMinutes: seconds != null && seconds > 0 ? Math.round(seconds / 60) : null,
    resetsAt: parseResetValue(window.reset_at),
    resetDescription: null,
  };
}

/** Map a decoded Codex usage response into a `UsageSnapshot` + optional `CreditsSnapshot`. */
export function mapCodexUsage(
  response: CodexUsageResponse,
  opts: { now?: Date },
): { usage: UsageSnapshot; credits: CreditsSnapshot | null } {
  const now = opts.now ?? new Date();
  const rateLimit = response.rate_limit ?? null;
  const primary = makeWindow(rateLimit?.primary_window);
  const secondary = makeWindow(rateLimit?.secondary_window);

  const planType = typeof response.plan_type === "string" ? response.plan_type.trim() : "";
  const loginMethod = planType.length > 0 ? `ChatGPT ${planType.charAt(0).toUpperCase()}${planType.slice(1)}` : null;

  const usage: UsageSnapshot = {
    primary,
    secondary,
    tertiary: null,
    updatedAt: now,
    identity: {
      providerID: "codex",
      accountEmail: null,
      accountOrganization: null,
      loginMethod,
    },
    dataConfidence: primary != null ? "exact" : "unknown",
  };

  let credits: CreditsSnapshot | null = null;
  const creditsBlock = response.credits ?? null;
  if (creditsBlock?.has_credits === true && typeof creditsBlock.balance === "number") {
    credits = { remaining: creditsBlock.balance, updatedAt: now };
  }

  return { usage, credits };
}
