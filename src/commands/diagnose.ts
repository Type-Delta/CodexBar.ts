// `codexbar diagnose` — export a redacted diagnostic report as JSON.
//
// Emits platform/runtime info, the resolved config path, and per-provider enablement plus
// *presence-only* (boolean) secret flags. Secret values are NEVER emitted; a final redaction pass
// masks any token-like material as defense in depth. Only JSON is supported (as in the Swift CLI).
//
// Owned by Slice E.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { arch, platform } from "node:os";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { ExitCode, type OutputPrefs } from "../cli/io.ts";
import { stringifyJSON } from "../cli/json.ts";
import type { CommandModule } from "../core/contracts.ts";
import type { CodexBarConfig, ProviderConfig } from "../config/schema.ts";
import { CONFIG_CURRENT_VERSION } from "../config/schema.ts";
import { defaultConfigPath, loadConfig } from "../config/store.ts";
import { defaultRegistry } from "../providers/registry.ts";

type Values = Record<string, string | boolean | undefined>;

interface ProviderDiagnostic {
  provider: string;
  displayName: string;
  enabled: boolean;
  defaultEnabled: boolean;
  source: string | null;
  /** Presence-only secret flags — booleans, never values. */
  secrets: { apiKey: boolean; cookieHeader: boolean; tokenAccounts: number };
}

interface DiagnosticExport {
  timestamp: string;
  platform: string;
  arch: string;
  /** Bun version when running under Bun, else "unknown" — the shipped CLI runs on Node. */
  bunVersion: string;
  /** Node version (`vX.Y.Z`), or "unknown" outside Node. */
  nodeVersion: string;
  configPath: string;
  configExists: boolean;
  configVersion: number;
  providers: ProviderDiagnostic[];
}

/** Mask token-like material. Belt-and-suspenders — the payload only contains booleans anyway. */
function redact(input: string): string {
  return input
    .replace(/sk-ant-[A-Za-z0-9._-]+/g, "sk-ant-REDACTED")
    .replace(/sk-[A-Za-z0-9._-]{8,}/g, "sk-REDACTED")
    .replace(/(sessionKey=)[^;"'\s]+/gi, "$1REDACTED")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1REDACTED");
}

function hasValue(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function buildProviderDiagnostic(id: string, entry: ProviderConfig | undefined): ProviderDiagnostic {
  const descriptor = defaultRegistry.get(id);
  const defaultEnabled = descriptor?.defaultEnabled ?? false;
  const tokenAccounts = entry != null && Array.isArray(entry.tokenAccounts) ? entry.tokenAccounts.length : 0;
  return {
    provider: id,
    displayName: descriptor?.displayName ?? id,
    enabled: typeof entry?.enabled === "boolean" ? entry.enabled : defaultEnabled,
    defaultEnabled,
    source: typeof entry?.source === "string" ? entry.source : null,
    secrets: {
      apiKey: hasValue(entry?.apiKey),
      cookieHeader: hasValue(entry?.cookieHeader),
      tokenAccounts,
    },
  };
}

export const command: CommandModule = {
  path: ["diagnose"],
  abstract: "Export a redacted diagnostic report",
  async run(argv: string[], prefs: OutputPrefs): Promise<ExitCode> {
    let values: Values;
    try {
      ({ values } = parseArgs({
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
          output: { type: "string" },
          // Advertised in help; redaction is always applied, so this is a no-op reinforcing the
          // default. Secret values are NEVER emitted regardless of this flag.
          redact: { type: "boolean" },
        },
        allowPositionals: true,
        strict: true,
      }) as { values: Values });
    } catch (err) {
      process.stderr.write(`Error: ${(err as Error).message}\n`);
      return ExitCode.parseFailure;
    }

    // Diagnose is JSON-only. An explicit `--format text` is rejected (matches Swift).
    const rawFormat = (values["format"] as string | undefined)?.toLowerCase();
    if (rawFormat != null && rawFormat !== "json") {
      process.stderr.write("Error: only JSON format is supported for diagnose\n");
      return ExitCode.failure;
    }

    const configPath = defaultConfigPath();
    const configExists = existsSync(configPath);
    let config: CodexBarConfig | null = null;
    try {
      config = loadConfig(configPath);
    } catch {
      // Corrupt config still yields a diagnostic (with whatever we can determine).
      config = null;
    }
    const providers = config?.providers ?? [];

    // Optional `--provider` filter (id or CLI alias). Falls back to config defaults when absent.
    let diagnostics: ProviderDiagnostic[];
    const rawProvider = (values["provider"] as string | undefined)?.trim();
    if (rawProvider != null && rawProvider.length > 0) {
      const descriptor = defaultRegistry.resolve(rawProvider.toLowerCase());
      const id = descriptor?.id ?? rawProvider.toLowerCase();
      const entry = providers.find((p) => p.id === id);
      diagnostics = [buildProviderDiagnostic(id, entry)];
    } else {
      diagnostics = providers.map((entry) => buildProviderDiagnostic(entry.id, entry));
    }

    const report: DiagnosticExport = {
      timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      platform: platform(),
      arch: arch(),
      bunVersion: typeof Bun !== "undefined" ? Bun.version : "unknown",
      nodeVersion: process.versions.node != null ? `v${process.versions.node}` : "unknown",
      configPath,
      configExists,
      configVersion: config?.version ?? CONFIG_CURRENT_VERSION,
      providers: diagnostics,
    };

    const pretty = prefs.pretty || values["pretty"] === true;
    const json = redact(stringifyJSON(report, pretty));

    const outputPath = (values["output"] as string | undefined)?.trim();
    if (outputPath != null && outputPath.length > 0) {
      try {
        const parent = dirname(outputPath);
        if (parent.length > 0 && !existsSync(parent)) mkdirSync(parent, { recursive: true });
        writeFileSync(outputPath, `${json}\n`, { encoding: "utf8" });
      } catch (err) {
        process.stderr.write(`Error encoding diagnostic: ${(err as Error).message}\n`);
        return ExitCode.failure;
      }
    } else {
      process.stdout.write(`${json}\n`);
    }

    return ExitCode.success;
  },
};
