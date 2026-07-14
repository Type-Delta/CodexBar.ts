// Config schema — the on-disk `config.json` shape.
//
// FROZEN CONTRACT (PORT_PLAN §5). Owned by Slice A.

import type { FetchSource } from "../core/contracts.ts";

/** Current config schema version, mirrors Swift `CodexBarConfig.currentVersion`. */
export const CONFIG_CURRENT_VERSION = 1;

/** A named token account under a provider (multi-account support). */
export interface TokenAccount {
  label: string;
  token?: string;
  cookieHeader?: string;
}

/**
 * Per-provider configuration entry.
 *
 * The index signature preserves unknown Swift fields (region, workspaceID, quotaWarnings, …)
 * so `config dump` round-trips them without loss.
 */
export interface ProviderConfig {
  id: string;
  enabled?: boolean;
  source?: FetchSource;
  apiKey?: string;
  cookieHeader?: string;
  tokenAccounts?: TokenAccount[];
  [extra: string]: unknown;
}

/** Top-level config document. */
export interface CodexBarConfig {
  version: number;
  providers: ProviderConfig[];
}
