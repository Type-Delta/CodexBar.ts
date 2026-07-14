// Cookie source stub — the cross-platform replacement for browser cookie import.
//
// Automatic browser cookie extraction (Safari/Chrome/Firefox) is macOS-specific and NOT ported.
// A manual `cookieHeader` from config (per-provider or per token account) still works; when none is
// configured, callers get a typed "unsupported" `CLIError`. Owned by Slice C.

import { CLIError, ExitCode } from "../cli/io.ts";
import type { ProviderConfig, TokenAccount } from "../config/schema.ts";

/**
 * Resolve a manual `Cookie:` header for a provider's web source.
 *
 * Precedence: the selected token account's `cookieHeader`, then the provider config's
 * `cookieHeader`. Throws a typed unsupported-import error when neither is set.
 */
export function resolveCookieHeader(opts: {
  provider: string;
  config: ProviderConfig;
  account?: TokenAccount;
}): string {
  const fromAccount = opts.account?.cookieHeader?.trim();
  if (fromAccount != null && fromAccount.length > 0) return fromAccount;

  const configured = typeof opts.config.cookieHeader === "string" ? opts.config.cookieHeader.trim() : "";
  if (configured.length > 0) return configured;

  throw new CLIError(
    `Automatic browser cookie import is not supported on this platform. ` +
      `Set a manual "cookieHeader" for ${opts.provider} in your config to use the web source.`,
    ExitCode.failure,
    opts.provider,
  );
}

/** Whether a manual cookie header is available (used to plan `auto` fallbacks without throwing). */
export function hasManualCookieHeader(config: ProviderConfig, account?: TokenAccount): boolean {
  const fromAccount = account?.cookieHeader?.trim();
  if (fromAccount != null && fromAccount.length > 0) return true;
  const configured = typeof config.cookieHeader === "string" ? config.cookieHeader.trim() : "";
  return configured.length > 0;
}
