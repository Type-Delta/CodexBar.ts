// Claude provider descriptor — the parity-reference provider (PORT_PLAN §7).
//
// Source resolution for the port:
//   oauth : ~/.claude/.credentials.json (or a token account's sk-ant-oat token) → GET /api/oauth/usage
//   web   : manual `cookieHeader` from config only (browser import is unsupported → typed error)
//   auto  : oauth → web(manual cookie) → aggregated error
//   cli   : unsupported (clean typed error)
//
// Owned by Slice C.

import { CLIError, ExitCode } from "../../cli/io.ts";
import type { ProviderDescriptor, ProviderFetchContext, ProviderFetchResult } from "../../core/contracts.ts";
import type { UsageSnapshot } from "../../core/models.ts";
import { resolveCookieHeader } from "../cookies.ts";
import { runtimeFetch } from "../query.ts";
import { fetchClaudeUsage, mapClaudeUsage, type OAuthUsageResponse } from "./api.ts";
import { loadClaudeCredentials, validateClaudeUsageScope } from "./oauth.ts";

const STATUS_PAGE_URL = "https://status.anthropic.com";
const CLAUDE_WEB_BASE = "https://claude.ai";

/** True for account tokens that route to the OAuth path (`sk-ant-oat...`). */
function isOAuthToken(token: string | undefined): boolean {
  return typeof token === "string" && token.trim().startsWith("sk-ant-oat");
}

async function fetchViaOAuth(ctx: ProviderFetchContext): Promise<ProviderFetchResult> {
  const fetchImpl = runtimeFetch(ctx);
  const accountToken = ctx.account?.token?.trim();

  let accessToken: string;
  let subscriptionType: string | null = null;
  let rateLimitTier: string | null = null;

  if (accountToken != null && accountToken.length > 0) {
    accessToken = accountToken;
  } else {
    const credentials = loadClaudeCredentials();
    validateClaudeUsageScope(credentials);
    accessToken = credentials.accessToken;
    subscriptionType = credentials.subscriptionType;
    rateLimitTier = credentials.rateLimitTier;
  }

  const response = await fetchClaudeUsage(fetchImpl, { accessToken, timeoutMs: ctx.timeoutMs });
  const usage = mapClaudeUsage(response, { subscriptionType, rateLimitTier, now: ctx.now });
  return { usage, credits: null, resolvedSource: "oauth", version: null };
}

/** Extract the first organization id from the `/api/organizations` response, defensively. */
function firstOrganizationId(payload: unknown): string | null {
  const list = Array.isArray(payload)
    ? payload
    : payload != null && typeof payload === "object" && Array.isArray((payload as { data?: unknown }).data)
      ? ((payload as { data: unknown[] }).data)
      : [];
  for (const entry of list) {
    if (entry == null || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const id = obj["uuid"] ?? obj["id"];
    if (typeof id === "string" && id.length > 0) return id;
  }
  return null;
}

async function fetchViaWeb(ctx: ProviderFetchContext): Promise<ProviderFetchResult> {
  const fetchImpl = runtimeFetch(ctx);
  // Throws a typed "unsupported" error unless a manual cookie header is configured.
  const cookieHeader = resolveCookieHeader({ provider: "claude", config: ctx.config, account: ctx.account });
  const headers = { Cookie: cookieHeader, Accept: "application/json" } as const;
  const signalInit = () => ({ headers, signal: AbortSignal.timeout(ctx.timeoutMs) });

  const orgsResponse = await fetchImpl(`${CLAUDE_WEB_BASE}/api/organizations`, signalInit());
  if (!orgsResponse.ok) {
    throw new CLIError(`Claude web request failed: HTTP ${orgsResponse.status}`, ExitCode.failure, "claude");
  }
  const orgId = firstOrganizationId(await orgsResponse.json());
  if (orgId == null) {
    throw new CLIError("Claude web usage: no organization found for the provided cookie.", ExitCode.failure, "claude");
  }

  const usageResponse = await fetchImpl(`${CLAUDE_WEB_BASE}/api/organizations/${orgId}/usage`, signalInit());
  if (!usageResponse.ok) {
    throw new CLIError(`Claude web usage failed: HTTP ${usageResponse.status}`, ExitCode.failure, "claude");
  }
  const usage: UsageSnapshot = mapClaudeUsage((await usageResponse.json()) as OAuthUsageResponse, { now: ctx.now });
  return { usage, credits: null, resolvedSource: "web", version: null };
}

async function fetchViaAuto(ctx: ProviderFetchContext): Promise<ProviderFetchResult> {
  const attempts: string[] = [];
  try {
    return await fetchViaOAuth(ctx);
  } catch (err) {
    if ((err as { name?: string } | null)?.name === "AbortError" || (err as { name?: string } | null)?.name === "TimeoutError") {
      throw err;
    }
    attempts.push(`oauth: ${(err as Error)?.message ?? String(err)}`);
  }
  try {
    return await fetchViaWeb(ctx);
  } catch (err) {
    attempts.push(`web: ${(err as Error)?.message ?? String(err)}`);
  }
  throw new CLIError(`Claude usage unavailable. Attempts — ${attempts.join("; ")}`, ExitCode.failure, "claude");
}

export const claudeDescriptor: ProviderDescriptor = {
  id: "claude",
  displayName: "Claude",
  cliNames: ["claude"],
  isPrimaryProvider: true,
  defaultEnabled: true,
  statusPageURL: STATUS_PAGE_URL,
  supportedSources: ["auto", "oauth", "web"],
  supportsTokenCost: true,
  async fetch(ctx: ProviderFetchContext): Promise<ProviderFetchResult> {
    switch (ctx.source) {
      case "oauth":
        return fetchViaOAuth(ctx);
      case "web":
        return fetchViaWeb(ctx);
      case "auto":
        return fetchViaAuto(ctx);
      case "cli":
        throw new CLIError(
          "Claude CLI usage (`--source cli`) is not supported in this port. Use --source oauth or --source web.",
          ExitCode.providerMissing,
          "claude",
        );
      default:
        throw new CLIError(
          `Claude does not support --source ${ctx.source}. Use oauth, web, or auto.`,
          ExitCode.providerMissing,
          "claude",
        );
    }
  },
};
