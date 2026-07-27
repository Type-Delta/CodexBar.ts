// `codexbar config validate|dump|providers|enable|disable|set-api-key`.
//
// The command path is ["config"]; the subcommand is routed from the first positional here.
// Parses its own flags via node:util parseArgs. Owned by Slice E.

import { existsSync, readFileSync } from "node:fs";
import { text as readStdinText } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { ExitCode, type OutputPrefs } from "../cli/io.ts";
import { stringifyJSON } from "../cli/json.ts";
import type { CommandModule } from "../core/contracts.ts";
import type { CodexBarConfig, ProviderConfig } from "../config/schema.ts";
import { CONFIG_CURRENT_VERSION } from "../config/schema.ts";
import { defaultConfigPath, loadConfig, normalizeConfig, saveConfig } from "../config/store.ts";
import { validateConfig, type ConfigIssue } from "../config/validate.ts";
import { defaultRegistry } from "../providers/registry.ts";

type Values = Record<string, string | boolean | undefined>;

function printJSON(value: unknown, pretty: boolean): void {
  process.stdout.write(`${stringifyJSON(value, pretty)}\n`);
}

/** Trim, strip a single pair of surrounding quotes, and trim again. Returns null when empty. */
function cleanSecret(raw: string | undefined | null): string | null {
  if (raw == null) return null;
  let value = raw.trim();
  if (value.length === 0) return null;
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim();
  }
  return value.length === 0 ? null : value;
}

/** Load a normalized config for editing/reading; falls back to an empty document. */
function loadNormalizedOrEmpty(path: string): CodexBarConfig {
  try {
    return loadConfig(path) ?? { version: CONFIG_CURRENT_VERSION, providers: [] };
  } catch {
    // Corrupt/undecodable config behaves as empty so edit commands can still recover it.
    return { version: CONFIG_CURRENT_VERSION, providers: [] };
  }
}

/**
 * Load the config file *raw* (without version normalization) for validation, so that a mismatched
 * `version` can actually be detected. Returns a parse error message when the JSON is malformed.
 */
function loadRawConfig(path: string): { config: CodexBarConfig; parseError: string | null } {
  if (!existsSync(path)) {
    return { config: { version: CONFIG_CURRENT_VERSION, providers: [] }, parseError: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return { config: { version: CONFIG_CURRENT_VERSION, providers: [] }, parseError: (err as Error).message };
  }
  const obj = parsed != null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  const version = typeof obj["version"] === "number" ? (obj["version"] as number) : CONFIG_CURRENT_VERSION;
  const providersRaw = Array.isArray(obj["providers"]) ? (obj["providers"] as unknown[]) : [];
  const providers = providersRaw.filter(
    (p): p is ProviderConfig => p != null && typeof p === "object" && typeof (p as { id?: unknown }).id === "string",
  );
  return { config: { version, providers }, parseError: null };
}

/** Upsert a provider config entry by id and return a new normalized config. */
function upsertProvider(
  config: CodexBarConfig,
  id: string,
  mutate: (entry: ProviderConfig) => void,
): { config: CodexBarConfig; entry: ProviderConfig } {
  const normalized = normalizeConfig(config);
  const providers = [...normalized.providers];
  const idx = providers.findIndex((p) => p.id === id);
  const existing = idx >= 0 ? providers[idx] : undefined;
  const entry: ProviderConfig = existing != null ? { ...existing } : { id };
  mutate(entry);
  if (idx >= 0) providers[idx] = entry;
  else providers.push(entry);
  return { config: { version: normalized.version, providers }, entry };
}

/** Resolve a provider id from `--provider` (or a positional), canonicalizing known ids. */
function resolveProviderId(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (trimmed == null || trimmed.length === 0) return null;
  const descriptor = defaultRegistry.resolve(trimmed.toLowerCase());
  return descriptor?.id ?? trimmed.toLowerCase();
}

function displayNameFor(id: string): string {
  return defaultRegistry.get(id)?.displayName ?? id;
}

function runValidate(values: Values, useJson: boolean, pretty: boolean, path: string): ExitCode {
  const { config, parseError } = loadRawConfig(path);
  let issues: ConfigIssue[];
  if (parseError != null) {
    issues = [
      { severity: "error", provider: null, field: null, code: "invalid_json", message: `Failed to decode config: ${parseError}` },
    ];
  } else {
    issues = validateConfig(config);
  }

  const hasErrors = issues.some((issue) => issue.severity === "error");

  if (useJson) {
    printJSON(issues, pretty);
  } else if (issues.length === 0) {
    process.stdout.write("Config: OK\n");
  } else {
    for (const issue of issues) {
      const provider = issue.provider ?? "config";
      const field = issue.field ?? "";
      const prefix = `[${issue.severity.toUpperCase()}]`;
      const suffix = field.length === 0 ? "" : ` (${field})`;
      process.stdout.write(`${prefix} ${provider}${suffix}: ${issue.message}\n`);
    }
  }

  return hasErrors ? ExitCode.failure : ExitCode.success;
}

function runDump(useJson: boolean, pretty: boolean, path: string): ExitCode {
  const config = loadNormalizedOrEmpty(path);
  // `dump` is inherently JSON; `useJson` is honored for symmetry but text also emits JSON.
  void useJson;
  printJSON(config, pretty);
  return ExitCode.success;
}

interface ProviderStatus {
  provider: string;
  displayName: string;
  enabled: boolean;
  defaultEnabled: boolean;
}

function runProviders(useJson: boolean, pretty: boolean, path: string): ExitCode {
  const config = loadNormalizedOrEmpty(path);
  const results: ProviderStatus[] = config.providers.map((entry) => {
    const descriptor = defaultRegistry.get(entry.id);
    const defaultEnabled = descriptor?.defaultEnabled ?? false;
    return {
      provider: entry.id,
      displayName: descriptor?.displayName ?? entry.id,
      enabled: typeof entry.enabled === "boolean" ? entry.enabled : defaultEnabled,
      defaultEnabled,
    };
  });

  if (useJson) {
    printJSON(results, pretty);
  } else {
    for (const result of results) {
      const state = result.enabled ? "enabled" : "disabled";
      const marker = result.defaultEnabled ? " default" : "";
      process.stdout.write(`${result.provider}: ${state}${marker} (${result.displayName})\n`);
    }
  }
  return ExitCode.success;
}

function runToggle(
  enabled: boolean,
  rawProvider: string | undefined,
  useJson: boolean,
  pretty: boolean,
  path: string,
): ExitCode {
  const id = resolveProviderId(rawProvider);
  if (id == null) {
    process.stderr.write("Unknown or missing provider. Use --provider <name>.\n");
    return ExitCode.failure;
  }

  const current = loadNormalizedOrEmpty(path);
  const { config } = upsertProvider(current, id, (entry) => {
    entry.enabled = enabled;
  });

  try {
    saveConfig(config, path);
  } catch (err) {
    process.stderr.write(`Error: ${(err as Error).message}\n`);
    return ExitCode.failure;
  }

  const displayName = displayNameFor(id);
  const result = { provider: id, displayName, enabled, configPath: path };
  if (useJson) {
    printJSON(result, pretty);
  } else {
    process.stdout.write(`Config: ${enabled ? "enabled" : "disabled"} ${displayName}\n`);
  }
  return ExitCode.success;
}

async function runSetAPIKey(values: Values, useJson: boolean, pretty: boolean, path: string): Promise<ExitCode> {
  const rawProvider = (values["provider"] as string | undefined);
  const id = resolveProviderId(rawProvider);
  if (id == null) {
    process.stderr.write("Unknown or missing provider. Use --provider <name>.\n");
    return ExitCode.failure;
  }

  const descriptor = defaultRegistry.get(id);
  if (descriptor == null) {
    process.stderr.write("Unknown or missing provider. Use --provider <name>.\n");
    return ExitCode.failure;
  }
  if (!descriptor.supportedSources.includes("api")) {
    process.stderr.write(`${id} does not support config API keys.\n`);
    return ExitCode.failure;
  }

  // Token-account options only exist for z.ai, which is not ported.
  const hasAccountOptions =
    values["label"] != null ||
    values["usage-scope"] != null ||
    values["organization-id"] != null ||
    values["workspace-id"] != null;
  if (hasAccountOptions) {
    process.stderr.write("Token-account options are only supported for --provider zai.\n");
    return ExitCode.failure;
  }

  const apiKeyOption = values["api-key"] as string | undefined;
  const readFromStdin = values["stdin"] === true;
  if (apiKeyOption != null && readFromStdin) {
    process.stderr.write("Use either --api-key or --stdin, not both.\n");
    return ExitCode.failure;
  }

  let rawKey: string | undefined = apiKeyOption;
  if (readFromStdin) {
    try {
      rawKey = await readStdinText(process.stdin);
    } catch (err) {
      process.stderr.write(`Error reading stdin: ${(err as Error).message}\n`);
      return ExitCode.failure;
    }
  }

  const apiKey = cleanSecret(rawKey);
  if (apiKey == null) {
    process.stderr.write("Missing API key. Pass --api-key <key> or pipe it with --stdin.\n");
    return ExitCode.failure;
  }

  const enableProvider = values["no-enable"] !== true;
  const current = loadNormalizedOrEmpty(path);
  const { config, entry } = upsertProvider(current, id, (e) => {
    e.apiKey = apiKey;
    if (enableProvider) e.enabled = true;
  });

  try {
    saveConfig(config, path);
  } catch (err) {
    process.stderr.write(`Error: ${(err as Error).message}\n`);
    return ExitCode.failure;
  }

  const enabled = entry.enabled === true;
  const result = { provider: id, enabled, configPath: path };
  if (useJson) {
    printJSON(result, pretty);
  } else {
    const suffix = enabled ? " and enabled" : "";
    process.stdout.write(`Config: stored API key for ${displayNameFor(id)}${suffix}\n`);
  }
  return ExitCode.success;
}

export const command: CommandModule = {
  path: ["config"],
  abstract: "Inspect and edit configuration",
  async run(argv: string[], prefs: OutputPrefs): Promise<ExitCode> {
    let values: Values;
    let positionals: string[];
    try {
      ({ values, positionals } = parseArgs({
        args: argv,
        options: {
          verbose: { type: "boolean", short: "v" },
          "json-output": { type: "boolean" },
          "log-level": { type: "string" },
          format: { type: "string" },
          json: { type: "boolean" },
          "json-only": { type: "boolean" },
          pretty: { type: "boolean" },
          "no-color": { type: "boolean" },
          provider: { type: "string" },
          "api-key": { type: "string" },
          stdin: { type: "boolean" },
          "no-enable": { type: "boolean" },
          label: { type: "string" },
          "usage-scope": { type: "string" },
          "organization-id": { type: "string" },
          "workspace-id": { type: "string" },
        },
        allowPositionals: true,
        strict: true,
      }) as { values: Values; positionals: string[] });
    } catch (err) {
      process.stderr.write(`Error: ${(err as Error).message}\n`);
      return ExitCode.parseFailure;
    }

    const subcommand = positionals[0];
    const jsonOnly = prefs.jsonOnly || values["json-only"] === true;
    const format: "text" | "json" =
      values["json"] === true || (values["format"] as string | undefined)?.toLowerCase() === "json" ? "json" : "text";
    const useJson = format === "json" || jsonOnly;
    const pretty = prefs.pretty || values["pretty"] === true;
    const path = defaultConfigPath();

    switch (subcommand) {
      case "validate":
        return runValidate(values, useJson, pretty, path);
      case "dump":
        return runDump(useJson, pretty, path);
      case "providers":
        return runProviders(useJson, pretty, path);
      case "enable":
        return runToggle(true, (values["provider"] as string | undefined) ?? positionals[1], useJson, pretty, path);
      case "disable":
        return runToggle(false, (values["provider"] as string | undefined) ?? positionals[1], useJson, pretty, path);
      case "set-api-key": {
        if (values["provider"] == null) values["provider"] = positionals[1];
        return runSetAPIKey(values, useJson, pretty, path);
      }
      default:
        process.stderr.write(
          `Unknown config subcommand${subcommand != null ? `: ${subcommand}` : ""}. ` +
            "Use validate|dump|providers|enable|disable|set-api-key.\n",
        );
        return ExitCode.parseFailure;
    }
  },
};
