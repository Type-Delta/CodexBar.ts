// Config validation — port of `CodexBarConfigValidation.swift`, scoped to the ported providers.
//
// Produces an ordered list of issues. Errors make `config validate` exit non-zero; warnings keep
// exit code 0 (see `commands/config.ts`). Only the three ported providers (claude/codex/openrouter)
// can be introspected for capabilities; unregistered ids are left untouched so they still round-trip
// through `config dump`/`config providers`.
//
// Owned by Slice E.

import type { CodexBarConfig, ProviderConfig } from "./schema.ts";
import { CONFIG_CURRENT_VERSION } from "./schema.ts";
import type { FetchSource } from "../core/contracts.ts";
import { defaultRegistry, type ProviderRegistry } from "../providers/registry.ts";

/** Severity of a config validation issue. Mirrors Swift `CodexBarConfigIssueSeverity`. */
export type ConfigIssueSeverity = "warning" | "error";

/** A single config validation issue. Mirrors Swift `CodexBarConfigIssue`. */
export interface ConfigIssue {
  severity: ConfigIssueSeverity;
  /** Provider id the issue is scoped to, or `null` for document-level issues. */
  provider: string | null;
  /** Config field the issue relates to, or `null`. */
  field: string | null;
  /** Stable machine code, e.g. `version_mismatch`, `unsupported_source`. */
  code: string;
  message: string;
}

function isBlank(value: string | undefined | null): boolean {
  return value == null || value.trim().length === 0;
}

/**
 * Validate a config document. Returns issues in a stable order: the document-level version check
 * first, then per-provider issues in provider order.
 */
export function validateConfig(
  config: CodexBarConfig,
  registry: ProviderRegistry = defaultRegistry,
): ConfigIssue[] {
  const issues: ConfigIssue[] = [];

  if (config.version !== CONFIG_CURRENT_VERSION) {
    issues.push({
      severity: "error",
      provider: null,
      field: "version",
      code: "version_mismatch",
      message: `Unsupported config version ${config.version}.`,
    });
  }

  for (const entry of config.providers ?? []) {
    if (entry == null || typeof entry.id !== "string") continue;
    validateProvider(entry, registry, issues);
  }

  return issues;
}

function validateProvider(entry: ProviderConfig, registry: ProviderRegistry, issues: ConfigIssue[]): void {
  const descriptor = registry.resolve(entry.id);
  // Only the three ported providers are registered; for anything else we cannot introspect
  // supported sources, so we skip descriptor-based checks (the id still round-trips elsewhere).
  if (descriptor == null) return;

  const provider = descriptor.id;
  const sources = descriptor.supportedSources;
  const supportsWeb = sources.includes("auto") || sources.includes("web");
  const supportsAPI = sources.includes("api");

  const source = typeof entry.source === "string" ? (entry.source as FetchSource) : undefined;
  const apiKey = typeof entry.apiKey === "string" ? entry.apiKey : undefined;
  const cookieHeader = typeof entry.cookieHeader === "string" ? entry.cookieHeader : undefined;

  if (source != null && !sources.includes(source)) {
    issues.push({
      severity: "error",
      provider,
      field: "source",
      code: "unsupported_source",
      message: `Source ${source} is not supported for ${provider}.`,
    });
  }

  if (!isBlank(apiKey) && !supportsAPI) {
    issues.push({
      severity: "warning",
      provider,
      field: "apiKey",
      code: "api_key_unused",
      message: `apiKey is set but ${provider} does not support api source.`,
    });
  }

  if (source === "api" && !supportsAPI) {
    issues.push({
      severity: "error",
      provider,
      field: "source",
      code: "api_source_unsupported",
      message: `Source api is not supported for ${provider}.`,
    });
  }

  // Faithful to Swift: the missing-key warning is emitted whenever `--source api` is selected and
  // the key is blank, independent of whether the provider actually supports api.
  if (source === "api" && isBlank(apiKey)) {
    issues.push({
      severity: "warning",
      provider,
      field: "apiKey",
      code: "api_key_missing",
      message: `Source api is selected but apiKey is missing for ${provider}.`,
    });
  }

  if (!isBlank(cookieHeader) && !supportsWeb) {
    issues.push({
      severity: "warning",
      provider,
      field: "cookieHeader",
      code: "cookie_header_unused",
      message: `cookieHeader is set but ${provider} does not use web cookies.`,
    });
  }
}
