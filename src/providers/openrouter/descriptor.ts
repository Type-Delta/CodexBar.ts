// OpenRouter provider descriptor — API-key source, single GET to the credits endpoint.
//
// Port of `OpenRouterUsageFetcher` + `OpenRouterProviderDescriptor`. Balance = total_credits −
// total_usage; an optional `/key` GET enriches the primary meter when a key limit is configured.
// Owned by Slice C.

import { CLIError, ExitCode } from "../../cli/io.ts";
import type { ProviderDescriptor, ProviderFetchContext, ProviderFetchResult } from "../../core/contracts.ts";
import type { CreditsSnapshot, RateWindow, UsageSnapshot } from "../../core/models.ts";
import { currencyString } from "../../core/formatter.ts";
import { runtimeFetch } from "../query.ts";

const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
const API_KEY_ENV = "OPENROUTER_API_KEY";
const API_URL_ENV = "OPENROUTER_API_URL";

interface CreditsResponse {
  data?: { total_credits?: number | null; total_usage?: number | null } | null;
}

interface KeyResponse {
  data?: { limit?: number | null; usage?: number | null } | null;
}

function trimQuotes(raw: string | undefined): string | null {
  if (raw == null) return null;
  let value = raw.trim();
  if (value.length === 0) return null;
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim();
  }
  return value.length === 0 ? null : value;
}

function resolveBaseURL(): string {
  const override = trimQuotes(process.env[API_URL_ENV]);
  if (override != null && /^https:\/\//i.test(override)) return override.replace(/\/+$/, "");
  return DEFAULT_BASE_URL;
}

function resolveApiKey(ctx: ProviderFetchContext): string {
  const accountToken = ctx.account?.token?.trim();
  if (accountToken != null && accountToken.length > 0) return accountToken;
  const configured = typeof ctx.config.apiKey === "string" ? ctx.config.apiKey.trim() : "";
  if (configured.length > 0) return configured;
  const envKey = trimQuotes(process.env[API_KEY_ENV]);
  if (envKey != null) return envKey;
  throw new CLIError(
    "OpenRouter API token not configured. Set OPENROUTER_API_KEY or add an apiKey to the openrouter config.",
    ExitCode.failure,
    "openrouter",
  );
}

async function fetchViaAPI(ctx: ProviderFetchContext): Promise<ProviderFetchResult> {
  const fetchImpl = runtimeFetch(ctx);
  const apiKey = resolveApiKey(ctx);
  const baseURL = resolveBaseURL();
  const headers = { Authorization: `Bearer ${apiKey}`, Accept: "application/json" } as const;

  let creditsRes: Response;
  try {
    creditsRes = await fetchImpl(`${baseURL}/credits`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(ctx.timeoutMs),
    });
  } catch (err) {
    const name = (err as { name?: string } | null)?.name;
    if (name === "AbortError" || name === "TimeoutError") throw err;
    throw new CLIError(`OpenRouter network error: ${(err as Error)?.message ?? String(err)}`, ExitCode.failure, "openrouter");
  }
  if (creditsRes.status !== 200) {
    throw new CLIError(`OpenRouter API error: HTTP ${creditsRes.status}`, ExitCode.failure, "openrouter");
  }

  const credits = (await creditsRes.json()) as CreditsResponse;
  const totalCredits = typeof credits.data?.total_credits === "number" ? credits.data.total_credits : 0;
  const totalUsage = typeof credits.data?.total_usage === "number" ? credits.data.total_usage : 0;
  const balance = Math.max(0, totalCredits - totalUsage);

  // Best-effort key enrichment; never fail the credits result on a slow/absent /key endpoint.
  let keyLimit: number | null = null;
  let keyUsage: number | null = null;
  try {
    const keyRes = await fetchImpl(`${baseURL}/key`, { method: "GET", headers, signal: AbortSignal.timeout(ctx.timeoutMs) });
    if (keyRes.status === 200) {
      const key = (await keyRes.json()) as KeyResponse;
      keyLimit = typeof key.data?.limit === "number" ? key.data.limit : null;
      keyUsage = typeof key.data?.usage === "number" ? key.data.usage : null;
    }
  } catch {
    // ignore — enrichment only
  }

  let primary: RateWindow | null = null;
  if (keyLimit != null && keyLimit > 0 && keyUsage != null && keyUsage >= 0) {
    primary = {
      usedPercent: Math.min(100, Math.max(0, (keyUsage / keyLimit) * 100)),
      windowMinutes: null,
      resetsAt: null,
      resetDescription: null,
    };
  }

  const usage: UsageSnapshot = {
    primary,
    secondary: null,
    tertiary: null,
    updatedAt: ctx.now,
    identity: {
      providerID: "openrouter",
      accountEmail: null,
      accountOrganization: null,
      loginMethod: `Balance: ${currencyString(balance, "USD")}`,
    },
    dataConfidence: primary != null ? "exact" : "percentOnly",
  };

  const creditsSnapshot: CreditsSnapshot = { remaining: balance, updatedAt: ctx.now };
  return { usage, credits: creditsSnapshot, resolvedSource: "api", version: null };
}

export const openRouterDescriptor: ProviderDescriptor = {
  id: "openrouter",
  displayName: "OpenRouter",
  cliNames: ["openrouter", "or"],
  isPrimaryProvider: false,
  defaultEnabled: false,
  statusPageURL: null,
  supportedSources: ["auto", "api"],
  supportsTokenCost: false,
  async fetch(ctx: ProviderFetchContext): Promise<ProviderFetchResult> {
    switch (ctx.source) {
      case "api":
      case "auto":
        return fetchViaAPI(ctx);
      case "cli":
        throw new CLIError(
          "OpenRouter CLI usage (`--source cli`) is not supported. Use --source api.",
          ExitCode.providerMissing,
          "openrouter",
        );
      default:
        throw new CLIError(
          `OpenRouter does not support --source ${ctx.source}. Use api or auto.`,
          ExitCode.providerMissing,
          "openrouter",
        );
    }
  },
};
