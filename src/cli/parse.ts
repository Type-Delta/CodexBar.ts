// Argument parsing helpers — `parseArgs` wrappers and value decoders shared by the commands.
//
// Provider selection accepts `<id|both|all>` (any other token is passed through as a single id
// so the query layer can report an unknown provider with `ExitCode.providerMissing`, mirroring the
// task contract). `--source` accepts auto|web|cli|oauth|api; `--format` accepts text|json.
//
// Owned by Slice B.

import { parseArgs } from "node:util";
import { CLIError, ExitCode } from "./io.ts";
import type { FetchSource, ProviderSelection } from "../core/contracts.ts";

export type OutputFormat = "text" | "json";

const SOURCES: readonly string[] = ["auto", "web", "cli", "oauth", "api"];

/** Decode `--provider <id|both|all>`. Returns null when unset/empty. Unknown ids stay `{single,id}`. */
export function parseProviderSelection(raw: string | undefined | null): ProviderSelection | null {
  if (raw == null) return null;
  const value = raw.trim().toLowerCase();
  if (value.length === 0) return null;
  if (value === "both") return { kind: "both" };
  if (value === "all") return { kind: "all" };
  return { kind: "single", id: value };
}

/** Decode `--source`. Returns null for unrecognized values (caller reports a parse failure). */
export function parseSource(raw: string | undefined | null): FetchSource | null {
  if (raw == null) return null;
  const value = raw.trim().toLowerCase();
  return SOURCES.includes(value) ? (value as FetchSource) : null;
}

/** Decode `--format`. Returns null for unrecognized values (caller reports a parse failure). */
export function parseFormat(raw: string | undefined | null): OutputFormat | null {
  if (raw == null) return null;
  const value = raw.trim().toLowerCase();
  if (value === "text") return "text";
  if (value === "json") return "json";
  return null;
}

/** node:util `parseArgs` option table type (kept loose to mirror per-command definitions). */
export type OptionsConfig = NonNullable<Parameters<typeof parseArgs>[0]>["options"];

export interface ParsedArgs {
  values: Record<string, string | boolean | undefined>;
  positionals: string[];
}

/**
 * Strict `parseArgs` wrapper. Throws `CLIError(parseFailure)` (exit 3) with an optional usage hint
 * on malformed flags so the command can print a clean message.
 */
export function parseCommandArgs(argv: string[], options: OptionsConfig, usageHint?: string): ParsedArgs {
  try {
    const { values, positionals } = parseArgs({ args: argv, options, allowPositionals: true, strict: true });
    return { values: values as Record<string, string | boolean | undefined>, positionals };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const hint = usageHint != null && usageHint.length > 0 ? ` ${usageHint}` : "";
    throw new CLIError(`Error: ${message}${hint}`, ExitCode.parseFailure);
  }
}

/** Parse a 1-based `--account-index` into a 0-based array index; throws parseFailure when invalid. */
export function parseAccountIndex(raw: string | undefined | null): number | undefined {
  if (raw == null) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed <= 0 || String(parsed) !== raw.trim()) {
    throw new CLIError("Error: --account-index must be a positive integer.", ExitCode.parseFailure);
  }
  return parsed - 1;
}
