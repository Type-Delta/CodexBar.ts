// statuspage.io status fetcher — port of `StatusFetcher` from `CLIPayloads.swift`.
//
// Fetches `<baseURL>/api/v2/status.json`, maps the indicator, and normalizes the page
// `updated_at` timestamp to an ISO-8601 UTC string. Owned by Slice A.

import type { StatusPayload } from "./payloads.ts";

type StatusIndicator = StatusPayload["indicator"];

const VALID_INDICATORS: readonly StatusIndicator[] = [
  "none",
  "minor",
  "major",
  "critical",
  "maintenance",
  "unknown",
] as const;

interface StatusResponse {
  page?: { updated_at?: string | null } | null;
  status?: { indicator?: string | null; description?: string | null } | null;
}

function normalizeISO(raw: string): string | null {
  const ts = Date.parse(raw);
  if (Number.isNaN(ts)) return null;
  return new Date(ts).toISOString();
}

/**
 * Fetch and map a provider's statuspage.io status.
 *
 * @param baseURL statuspage.io base (e.g. "https://status.anthropic.com")
 * @param timeoutMs request timeout; defaults to 10s to match the Swift implementation.
 */
export async function fetchProviderStatus(baseURL: string, timeoutMs = 10_000): Promise<StatusPayload> {
  const base = baseURL.endsWith("/") ? baseURL.slice(0, -1) : baseURL;
  const apiURL = `${base}/api/v2/status.json`;

  const response = await fetch(apiURL, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    return { indicator: "unknown", description: null, updatedAt: null, url: baseURL };
  }

  const data = (await response.json()) as StatusResponse;
  const rawIndicator = data.status?.indicator ?? "unknown";
  const indicator: StatusIndicator = VALID_INDICATORS.includes(rawIndicator as StatusIndicator)
    ? (rawIndicator as StatusIndicator)
    : "unknown";

  const updatedAtRaw = data.page?.updated_at ?? null;
  const updatedAt = updatedAtRaw != null ? normalizeISO(updatedAtRaw) : null;

  return {
    indicator,
    description: data.status?.description ?? null,
    updatedAt,
    url: baseURL,
  };
}
