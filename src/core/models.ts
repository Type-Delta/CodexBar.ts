// Shared usage data models — direct port of the Swift core structs
// (RateWindow / NamedRateWindow / ProviderIdentitySnapshot / UsageSnapshot / CreditsSnapshot).
//
// FROZEN CONTRACT (PORT_PLAN §5). Owned by Slice A. Do not edit outside the orchestrator.

/** A single rate-limited usage window (session / weekly / model-specific lane). */
export interface RateWindow {
  usedPercent: number;
  windowMinutes: number | null;
  resetsAt: Date | null;
  resetDescription: string | null;
  /** Percent restored on the next regeneration tick for providers with rolling recovery. */
  nextRegenPercent?: number | null;
  /**
   * Whether this window was synthesized to stand in for a quota lane the provider did not
   * actually report. Omitted from JSON when false (Swift parity).
   */
  isSyntheticPlaceholder?: boolean;
}

/** A named quota window with a stable id/title (e.g. Claude `seven_day_opus`). */
export interface NamedRateWindow {
  id: string;
  title: string;
  window: RateWindow;
  /** Whether `window.usedPercent` reflects known quota usage. */
  usageKnown: boolean;
}

/** Account identity attached to a usage snapshot. */
export interface ProviderIdentity {
  providerID: string | null;
  accountEmail: string | null;
  accountOrganization: string | null;
  loginMethod: string | null;
}

export type UsageDataConfidence = "exact" | "estimated" | "percentOnly" | "unknown";

/** A full usage snapshot for one provider account at a point in time. */
export interface UsageSnapshot {
  primary: RateWindow | null;
  secondary: RateWindow | null;
  tertiary: RateWindow | null;
  extraRateWindows?: NamedRateWindow[] | null;
  subscriptionExpiresAt?: Date | null;
  subscriptionRenewsAt?: Date | null;
  updatedAt: Date;
  identity: ProviderIdentity | null;
  dataConfidence: UsageDataConfidence;
}

/** Remaining prepaid credits for providers that expose a credit balance. */
export interface CreditsSnapshot {
  remaining: number;
  updatedAt: Date;
}
