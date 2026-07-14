// Shared behavioural contracts: provider interface, fetch sources, secret store,
// and the command-module shape consumed by the registry.
//
// FROZEN CONTRACT (PORT_PLAN §5). Owned by Slice A.

import type { CreditsSnapshot, UsageSnapshot } from "./models.ts";
import type { ProviderConfig, TokenAccount } from "../config/schema.ts";
import type { ExitCode, OutputPrefs } from "../cli/io.ts";

/** Where a provider should pull data from. */
export type FetchSource = "auto" | "web" | "cli" | "oauth" | "api";

/** How the user selected providers on the command line. */
export type ProviderSelection =
  | { kind: "single"; id: string }
  | { kind: "both" }
  | { kind: "all" };

/** Context handed to a provider's `fetch` implementation. */
export interface ProviderFetchContext {
  source: FetchSource;
  /** This provider's config entry. */
  config: ProviderConfig;
  /** Resolved token account, if one was selected. */
  account?: TokenAccount;
  secrets: SecretStore;
  timeoutMs: number;
  verbose: boolean;
  now: Date;
}

/** Result returned by a provider's `fetch`. */
export interface ProviderFetchResult {
  usage: UsageSnapshot | null;
  credits: CreditsSnapshot | null;
  /** e.g. "oauth", "api", "web" — goes into `payload.source`. */
  resolvedSource: string;
  /** Provider CLI/app version if detectable. */
  version: string | null;
}

/** Static + behavioural description of a provider. */
export interface ProviderDescriptor {
  /** config/provider id, e.g. "claude" */
  id: string;
  displayName: string;
  /** primary name + aliases for `--provider` */
  cliNames: string[];
  /** membership in `--provider both` */
  isPrimaryProvider: boolean;
  defaultEnabled: boolean;
  /** statuspage.io base, for `--status` */
  statusPageURL: string | null;
  supportedSources: FetchSource[];
  /** participates in `cost` */
  supportsTokenCost: boolean;
  /** Throws `CLIError` on failure. */
  fetch(ctx: ProviderFetchContext): Promise<ProviderFetchResult>;
}

/** System keychain (keytar): a key/value secret store with prefix delete. */
export interface SecretStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  /** Returns count removed (used by `cache clear`). */
  delete(prefix: string): Promise<number>;
}

/** A single dispatchable command. Each command parses its own flags via `parseArgs`. */
export interface CommandModule {
  /** e.g. ["usage"], ["config","validate"] */
  path: string[];
  abstract: string;
  run(argv: string[], prefs: OutputPrefs): Promise<ExitCode>;
}
