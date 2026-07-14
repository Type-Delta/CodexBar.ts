// Provider fan-out + usage query — implementation of the frozen `runUsageQuery` (PORT_PLAN §5).
//
// Selection: default = enabled providers in config; `both` = primary providers; `all` = every
// registered provider; single = one provider (unknown id → ExitCode.providerMissing). Each provider
// fetch is bounded by `timeoutMs` (abort → ExitCode.timeout). Account/all-accounts resolution
// requires a single provider. Pace is assembled via `weeklyPace`; status via `fetchProviderStatus`.
// Provider errors become an error payload and the worst exit code wins.
//
// Payloads are built as object literals in the exact key order of `payloads.ts`.
//
// Owned by Slice C. Produces `runUsageQuery`, consumed by Slices B and F.

import { CLIError, ExitCode } from "../cli/io.ts";
import type {
  FetchSource,
  ProviderDescriptor,
  ProviderFetchContext,
  ProviderFetchResult,
  ProviderSelection,
  SecretStore,
} from "../core/contracts.ts";
import type { NamedRateWindow, RateWindow, UsageSnapshot } from "../core/models.ts";
import type {
  NamedRateWindowJSON,
  PacePayload,
  ProviderPayload,
  RateWindowJSON,
  StatusPayload,
  UsageSnapshotJSON,
} from "../core/payloads.ts";
import type { UsagePace } from "../core/pace.ts";
import { type PaceKind, computePace, paceSummary } from "../core/pace_report.ts";
import { fetchProviderStatus } from "../core/status.ts";
import type { CodexBarConfig, ProviderConfig, TokenAccount } from "../config/schema.ts";
import { loadConfig } from "../config/store.ts";
import { defaultSecretStore } from "./secrets.ts";
import { defaultRegistry, ProviderRegistry } from "./registry.ts";

/** The HTTP fetch shape providers use; defaults to the global `fetch`, injectable for tests. */
export type FetchLike = typeof fetch;

/** Runtime augmentation of the frozen `ProviderFetchContext` carrying the injectable `fetch`. */
export interface ProviderRuntimeContext extends ProviderFetchContext {
  fetchImpl: FetchLike;
}

/** Read the injected `fetch` from a fetch context, falling back to the global `fetch`. */
export function runtimeFetch(ctx: ProviderFetchContext): FetchLike {
  const injected = (ctx as { fetchImpl?: FetchLike }).fetchImpl;
  return injected ?? globalThis.fetch;
}

/** Options for {@link runUsageQuery}. The frozen fields match PORT_PLAN §5; injectables are optional. */
export interface RunUsageQueryOptions {
  selection: ProviderSelection | null;
  source: FetchSource;
  account?: string;
  accountIndex?: number;
  allAccounts?: boolean;
  includeStatus: boolean;
  includeCredits: boolean;
  timeoutMs: number;
  now?: Date;
  // ---- Injectables (default to real implementations); used by tests and `serve`. ----
  /** Injectable `fetch` so tests can serve fixtures without network access. */
  fetch?: FetchLike;
  /** Pre-loaded config; when omitted it is loaded from disk. `null` means "no config". */
  config?: CodexBarConfig | null;
  /** Secret store (system keychain); defaults to {@link defaultSecretStore}. */
  secrets?: SecretStore;
  /** Provider registry; defaults to the process-wide registry of ported providers. */
  registry?: ProviderRegistry;
  verbose?: boolean;
}

// ----- ISO / JSON serialization helpers (Swift iso8601: no fractional seconds) -----

function isoString(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function rateWindowToJSON(window: RateWindow): RateWindowJSON {
  const json: RateWindowJSON = {
    usedPercent: window.usedPercent,
    windowMinutes: window.windowMinutes,
    resetsAt: window.resetsAt != null ? isoString(window.resetsAt) : null,
    resetDescription: window.resetDescription,
  };
  if (window.nextRegenPercent != null) json.nextRegenPercent = window.nextRegenPercent;
  if (window.isSyntheticPlaceholder === true) json.isSyntheticPlaceholder = true;
  return json;
}

function namedRateWindowToJSON(named: NamedRateWindow): NamedRateWindowJSON {
  return {
    id: named.id,
    title: named.title,
    window: rateWindowToJSON(named.window),
    usageKnown: named.usageKnown,
  };
}

function usageSnapshotToJSON(usage: UsageSnapshot): UsageSnapshotJSON {
  // Built incrementally so optional fields land in their CLIPayloads.swift positions (before
  // `updatedAt`); a Partial keeps the assignments well-typed and the final shape is complete.
  const json: Partial<UsageSnapshotJSON> = {};
  json.primary = usage.primary != null ? rateWindowToJSON(usage.primary) : null;
  json.secondary = usage.secondary != null ? rateWindowToJSON(usage.secondary) : null;
  json.tertiary = usage.tertiary != null ? rateWindowToJSON(usage.tertiary) : null;
  if (usage.extraRateWindows != null && usage.extraRateWindows.length > 0) {
    json.extraRateWindows = usage.extraRateWindows.map(namedRateWindowToJSON);
  }
  if (usage.subscriptionExpiresAt != null) json.subscriptionExpiresAt = isoString(usage.subscriptionExpiresAt);
  if (usage.subscriptionRenewsAt != null) json.subscriptionRenewsAt = isoString(usage.subscriptionRenewsAt);
  json.updatedAt = isoString(usage.updatedAt);
  const identity = usage.identity;
  json.identity =
    identity != null
      ? {
          providerID: identity.providerID,
          accountEmail: identity.accountEmail,
          accountOrganization: identity.accountOrganization,
          loginMethod: identity.loginMethod,
        }
      : null;
  // Swift encode order (UsageFetcher.swift CodingKeys 233-237 + encode 404-410):
  //   identity, then dataConfidence (only when != "unknown"), then the flattened identity fields
  //   via `encodeIfPresent` (omitted when nil — NOT emitted as null).
  if (usage.dataConfidence !== "unknown") json.dataConfidence = usage.dataConfidence;
  if (identity?.accountEmail != null) json.accountEmail = identity.accountEmail;
  if (identity?.accountOrganization != null) json.accountOrganization = identity.accountOrganization;
  if (identity?.loginMethod != null) json.loginMethod = identity.loginMethod;
  return json as UsageSnapshotJSON;
}

// ----- Pace assembly -----
//
// Single source of truth: gated compute (`computePace`) + rich summary (`paceSummary`) live in
// `core/pace_report.ts` and are shared with the text renderer, so the JSON `pace.*.summary`
// string is byte-for-byte identical to the text `Pace:` line (Swift parity).

function toPacePayload(providerId: string, pace: UsagePace | null, kind: PaceKind, now: Date): PacePayload | null {
  if (pace == null) return null;
  return {
    stage: pace.stage,
    deltaPercent: Math.round(pace.deltaPercent),
    expectedUsedPercent: Math.round(pace.expectedUsedPercent),
    willLastToReset: pace.willLastToReset,
    etaSeconds: pace.etaSeconds == null ? null : Math.round(pace.etaSeconds),
    runOutProbability: null,
    summary: paceSummary(providerId, pace, kind, now),
  };
}

function assemblePace(
  providerId: string,
  usage: UsageSnapshot,
  now: Date,
): { primary: PacePayload | null; secondary: PacePayload | null } {
  const primary =
    usage.primary != null
      ? toPacePayload(providerId, computePace(providerId, usage.primary, "session", now, null), "session", now)
      : null;
  const secondary =
    usage.secondary != null
      ? toPacePayload(providerId, computePace(providerId, usage.secondary, "weekly", now, null), "weekly", now)
      : null;
  return { primary, secondary };
}

// ----- Error classification -----

function isTimeoutError(err: unknown): boolean {
  if (err instanceof CLIError) return err.code === ExitCode.timeout;
  const name = (err as { name?: string } | null)?.name;
  return name === "AbortError" || name === "TimeoutError";
}

function exitCodeForError(err: unknown): ExitCode {
  if (err instanceof CLIError) return err.code;
  if (isTimeoutError(err)) return ExitCode.timeout;
  return ExitCode.failure;
}

function errorPayloadFor(err: unknown): { message: string; kind: string } {
  if (isTimeoutError(err)) {
    return { message: err instanceof Error ? err.message : "Request timed out", kind: "timeout" };
  }
  if (err instanceof CLIError) {
    return { message: err.message, kind: err.code === ExitCode.providerMissing ? "unsupported" : "error" };
  }
  const message = err instanceof Error ? err.message : String(err);
  const kind = (err as { name?: string } | null)?.name ?? "error";
  return { message, kind };
}

function worseExit(current: ExitCode, candidate: ExitCode): ExitCode {
  return (candidate > current ? candidate : current) as ExitCode;
}

// ----- Timeout-bounded provider fetch -----

function fetchWithTimeout(
  descriptor: ProviderDescriptor,
  ctx: ProviderFetchContext,
  timeoutMs: number,
): Promise<ProviderFetchResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new CLIError(`Timed out fetching ${descriptor.id} usage.`, ExitCode.timeout, descriptor.id));
    }, timeoutMs);
  });
  return Promise.race([descriptor.fetch(ctx), timeout]).finally(() => {
    if (timer != null) clearTimeout(timer);
  });
}

// ----- Payload builders (exact CLIPayloads.swift key order) -----

function buildSuccessPayload(args: {
  descriptor: ProviderDescriptor;
  accountLabel: string | null;
  result: ProviderFetchResult;
  status: StatusPayload | null;
  includeCredits: boolean;
  now: Date;
}): ProviderPayload {
  const { descriptor, accountLabel, result, status, includeCredits, now } = args;
  const credits =
    includeCredits && result.credits != null
      ? { remaining: result.credits.remaining, updatedAt: isoString(result.credits.updatedAt) }
      : null;
  return {
    provider: descriptor.id,
    account: accountLabel,
    version: result.version,
    source: result.resolvedSource,
    status,
    usage: result.usage != null ? usageSnapshotToJSON(result.usage) : null,
    credits,
    antigravityPlanInfo: null,
    openaiDashboard: null,
    error: null,
    pace: result.usage != null ? assemblePace(descriptor.id, result.usage, now) : null,
  };
}

function buildErrorPayload(args: {
  provider: string;
  accountLabel: string | null;
  source: string;
  error: { message: string; kind: string };
}): ProviderPayload {
  return {
    provider: args.provider,
    account: args.accountLabel,
    version: null,
    source: args.source,
    status: null,
    usage: null,
    credits: null,
    antigravityPlanInfo: null,
    openaiDashboard: null,
    error: args.error,
    pace: null,
  };
}

// ----- Selection + account resolution -----

function resolveDescriptors(
  registry: ProviderRegistry,
  selection: ProviderSelection | null,
  configById: Map<string, ProviderConfig>,
): { descriptors: ProviderDescriptor[]; unknownId?: string } {
  if (selection == null) {
    const enabled = registry.all().filter((descriptor) => {
      const cfg = configById.get(descriptor.id);
      return cfg != null ? cfg.enabled !== false : descriptor.defaultEnabled;
    });
    return { descriptors: enabled };
  }
  if (selection.kind === "both") return { descriptors: registry.primaries() };
  if (selection.kind === "all") return { descriptors: registry.all() };
  const descriptor = registry.resolve(selection.id);
  if (descriptor == null) return { descriptors: [], unknownId: selection.id };
  return { descriptors: [descriptor] };
}

function resolveAccounts(
  descriptor: ProviderDescriptor,
  config: ProviderConfig,
  opts: RunUsageQueryOptions,
): Array<TokenAccount | undefined> {
  const accounts = Array.isArray(config.tokenAccounts) ? config.tokenAccounts : [];
  if (opts.allAccounts === true) {
    return accounts.length > 0 ? [...accounts] : [undefined];
  }
  if (opts.account != null) {
    const found = accounts.find((account) => account.label === opts.account);
    if (found == null) {
      throw new CLIError(
        `Account '${opts.account}' not found for provider '${descriptor.id}'.`,
        ExitCode.parseFailure,
        descriptor.id,
      );
    }
    return [found];
  }
  if (opts.accountIndex != null) {
    const found = accounts[opts.accountIndex];
    if (found == null) {
      throw new CLIError(
        `Account index ${opts.accountIndex} out of range for provider '${descriptor.id}'.`,
        ExitCode.parseFailure,
        descriptor.id,
      );
    }
    return [found];
  }
  return [undefined];
}

async function safeStatus(descriptor: ProviderDescriptor): Promise<StatusPayload | null> {
  if (descriptor.statusPageURL == null) return null;
  try {
    return await fetchProviderStatus(descriptor.statusPageURL);
  } catch {
    return null;
  }
}

/**
 * Query one or more providers for usage, assembling `ProviderPayload`s and an aggregate exit code.
 *
 * @returns the payloads (one per provider/account) and the worst exit code observed.
 */
export async function runUsageQuery(
  opts: RunUsageQueryOptions,
): Promise<{ payloads: ProviderPayload[]; exitCode: ExitCode }> {
  const now = opts.now ?? new Date();
  const fetchImpl: FetchLike = opts.fetch ?? globalThis.fetch;
  const verbose = opts.verbose ?? false;
  const secrets: SecretStore = opts.secrets ?? defaultSecretStore();
  const registry = opts.registry ?? defaultRegistry;

  const config = opts.config !== undefined ? opts.config : loadConfig();
  const configById = new Map<string, ProviderConfig>();
  for (const provider of config?.providers ?? []) {
    if (typeof provider.id === "string") configById.set(provider.id, provider);
  }

  const { descriptors, unknownId } = resolveDescriptors(registry, opts.selection, configById);
  if (unknownId != null) {
    return {
      payloads: [
        buildErrorPayload({
          provider: unknownId,
          accountLabel: null,
          source: opts.source,
          error: { message: `Unknown provider '${unknownId}'.`, kind: "providerMissing" },
        }),
      ],
      exitCode: ExitCode.providerMissing,
    };
  }

  const wantsAccountResolution = opts.account != null || opts.accountIndex != null || opts.allAccounts === true;
  if (wantsAccountResolution && descriptors.length !== 1) {
    throw new CLIError(
      "Account selection (--account / --account-index / --all-accounts) requires a single --provider.",
      ExitCode.parseFailure,
    );
  }

  const payloads: ProviderPayload[] = [];
  let worst: ExitCode = ExitCode.success;

  for (const descriptor of descriptors) {
    const providerConfig: ProviderConfig = configById.get(descriptor.id) ?? { id: descriptor.id };
    const accounts = resolveAccounts(descriptor, providerConfig, opts);

    for (const account of accounts) {
      const accountLabel = account?.label ?? null;
      try {
        const ctx: ProviderRuntimeContext = {
          source: opts.source,
          config: providerConfig,
          account,
          secrets,
          timeoutMs: opts.timeoutMs,
          verbose,
          now,
          fetchImpl,
        };
        const result = await fetchWithTimeout(descriptor, ctx, opts.timeoutMs);
        const status = opts.includeStatus ? await safeStatus(descriptor) : null;
        payloads.push(
          buildSuccessPayload({
            descriptor,
            accountLabel,
            result,
            status,
            includeCredits: opts.includeCredits,
            now,
          }),
        );
      } catch (err) {
        worst = worseExit(worst, exitCodeForError(err));
        payloads.push(
          buildErrorPayload({
            provider: descriptor.id,
            accountLabel,
            source: opts.source,
            error: errorPayloadFor(err),
          }),
        );
      }
    }
  }

  return { payloads, exitCode: worst };
}
