// Codex provider descriptor — OAuth-file source (`~/.codex/auth.json`).
//
// Source resolution: oauth/auto → read auth.json (or a token account token) → GET wham/usage.
// `cli` is unsupported (clean typed error). Owned by Slice C.

import { CLIError, ExitCode } from "../../cli/io.ts";
import type { ProviderDescriptor, ProviderFetchContext, ProviderFetchResult } from "../../core/contracts.ts";
import { runtimeFetch } from "../query.ts";
import { fetchCodexUsage, mapCodexUsage } from "./api.ts";
import { loadCodexCredentials } from "./auth.ts";

async function fetchViaOAuth(ctx: ProviderFetchContext): Promise<ProviderFetchResult> {
  const fetchImpl = runtimeFetch(ctx);
  const accountToken = ctx.account?.token?.trim();

  let accessToken: string;
  let accountId: string | null = null;
  if (accountToken != null && accountToken.length > 0) {
    accessToken = accountToken;
  } else {
    const credentials = loadCodexCredentials();
    accessToken = credentials.accessToken;
    accountId = credentials.accountId;
  }

  const response = await fetchCodexUsage(fetchImpl, { accessToken, accountId, timeoutMs: ctx.timeoutMs });
  const { usage, credits } = mapCodexUsage(response, { now: ctx.now });
  return { usage, credits, resolvedSource: "oauth", version: null };
}

export const codexDescriptor: ProviderDescriptor = {
  id: "codex",
  displayName: "Codex",
  cliNames: ["codex"],
  isPrimaryProvider: true,
  defaultEnabled: true,
  statusPageURL: "https://status.openai.com",
  supportedSources: ["auto", "oauth"],
  supportsTokenCost: true,
  async fetch(ctx: ProviderFetchContext): Promise<ProviderFetchResult> {
    switch (ctx.source) {
      case "oauth":
      case "auto":
        return fetchViaOAuth(ctx);
      case "cli":
        throw new CLIError(
          "Codex CLI usage (`--source cli`) is not supported in this port. Use --source oauth.",
          ExitCode.providerMissing,
          "codex",
        );
      default:
        throw new CLIError(
          `Codex does not support --source ${ctx.source}. Use oauth or auto.`,
          ExitCode.providerMissing,
          "codex",
        );
    }
  },
};
