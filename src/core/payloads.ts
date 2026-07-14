// JSON payload shapes — key order mirrors `CLIPayloads.swift`.
//
// FROZEN CONTRACT (PORT_PLAN §5). Owned by Slice A.
//
// These are the *serialized* forms: all Date values become ISO-8601 UTC strings. `cacheAccountKey`
// is intentionally absent (Swift excludes it from CodingKeys — never emit it). Fields that Swift
// encodes as explicit `null` (`tertiary`, `antigravityPlanInfo`, `openaiDashboard`, …) stay present
// as `null`; fields Swift omits stay optional.

import type { PaceStage } from "./pace.ts";

/** JSON form of `RateWindow` (resetsAt → ISO string). */
export interface RateWindowJSON {
  usedPercent: number;
  windowMinutes: number | null;
  resetsAt: string | null;
  resetDescription: string | null;
  nextRegenPercent?: number | null;
  /** Emitted only when true (Swift parity). */
  isSyntheticPlaceholder?: boolean;
}

/** JSON form of `NamedRateWindow`. */
export interface NamedRateWindowJSON {
  id: string;
  title: string;
  window: RateWindowJSON;
  usageKnown: boolean;
}

/** JSON form of `ProviderIdentity`. */
export interface ProviderIdentityJSON {
  providerID: string | null;
  accountEmail: string | null;
  accountOrganization: string | null;
  loginMethod: string | null;
}

/** JSON form of `UsageSnapshot` (all Dates → ISO strings). */
export interface UsageSnapshotJSON {
  primary: RateWindowJSON | null;
  secondary: RateWindowJSON | null;
  tertiary: RateWindowJSON | null;
  extraRateWindows?: NamedRateWindowJSON[] | null;
  subscriptionExpiresAt?: string | null;
  subscriptionRenewsAt?: string | null;
  updatedAt: string;
  identity: ProviderIdentityJSON | null;
  /** Flattened identity fields Swift also emits at the usage level (after `identity`). */
  accountEmail?: string | null;
  accountOrganization?: string | null;
  loginMethod?: string | null;
  /** Omitted when it equals "unknown" (Swift parity). */
  dataConfidence?: string;
}

/** statuspage.io-derived status block. */
export interface StatusPayload {
  indicator: "none" | "minor" | "major" | "critical" | "maintenance" | "unknown";
  description: string | null;
  updatedAt: string | null;
  url: string;
}

/** Per-window pace block for JSON output. */
export interface PacePayload {
  stage: PaceStage;
  /** Rounded (used − expected); positive = deficit, negative = reserve. */
  deltaPercent: number;
  expectedUsedPercent: number;
  willLastToReset: boolean;
  etaSeconds: number | null;
  /** Always absent/null in CLI output; kept for schema parity. */
  runOutProbability: null;
  summary: string;
}

/** Top-level per-provider payload. Key order matches `ProviderPayload` in CLIPayloads.swift. */
export interface ProviderPayload {
  provider: string;
  account: string | null;
  version: string | null;
  source: string;
  status: StatusPayload | null;
  /** Date → ISO string form of `UsageSnapshot`. */
  usage: UsageSnapshotJSON | null;
  credits: { remaining: number; updatedAt: string } | null;
  /** Always null in this port. */
  antigravityPlanInfo: null;
  /** Always null in this port. */
  openaiDashboard: null;
  error: { message: string; kind: string } | null;
  pace: { primary: PacePayload | null; secondary: PacePayload | null } | null;
}
