// `codexbar usage` (default command) — fetch provider usage and render text or JSON.
//
// Ports `CLIUsageCommand.swift` / `UsageOptions`. Calls the frozen `runUsageQuery`, then renders
// the text block (`CLIRenderer` port) or the JSON payload array. JSON output is ALWAYS a top-level
// array — even for a single provider — matching the Swift binary, which builds `[ProviderPayload]`
// and calls `printJSON(payload, …)` (CLIUsageCommand.swift:32,149,192) and wraps single payloads as
// `encodeJSON([payload], …)` (CLIErrorReporting.swift:46). Unknown provider → exit 2 (from the query
// layer); malformed flags → exit 3. Owned by Slice B.

import { CLIError, ExitCode, type OutputPrefs } from "../cli/io.ts";
import { stringifyJSON } from "../cli/json.ts";
import type { CommandModule, FetchSource } from "../core/contracts.ts";
import { parseAccountIndex, parseCommandArgs, parseFormat, parseProviderSelection, parseSource, type OptionsConfig } from "../cli/parse.ts";
import { runUsageQuery } from "../providers/query.ts";
import { renderProviderText } from "./render/text.ts";

const USAGE_OPTIONS: OptionsConfig = {
  verbose: { type: "boolean", short: "v" },
  "json-output": { type: "boolean" },
  "log-level": { type: "string" },
  provider: { type: "string" },
  account: { type: "string" },
  "account-index": { type: "string" },
  "all-accounts": { type: "boolean" },
  format: { type: "string" },
  json: { type: "boolean" },
  "json-only": { type: "boolean" },
  "no-credits": { type: "boolean" },
  "no-color": { type: "boolean" },
  pretty: { type: "boolean" },
  status: { type: "boolean" },
  web: { type: "boolean" },
  source: { type: "string" },
  "web-timeout": { type: "string" },
  "web-debug-dump-html": { type: "boolean" },
  "antigravity-plan-debug": { type: "boolean" },
  "augment-debug": { type: "boolean" },
};

const HELP_HINT = "See 'codexbar usage --help'.";

/** ANSI color is only used for text output on a capable TTY (mirrors `shouldUseColor`). */
function colorCapable(): boolean {
  const noColor = process.env["NO_COLOR"];
  if (noColor != null && noColor !== "") return false;
  if (process.env["TERM"] === "dumb") return false;
  return process.stdout.isTTY === true;
}

export const command: CommandModule = {
  path: ["usage"],
  abstract: "Show provider usage and pace (default command)",
  async run(argv: string[], prefs: OutputPrefs): Promise<ExitCode> {
    let values: Record<string, string | boolean | undefined>;
    try {
      ({ values } = parseCommandArgs(argv, USAGE_OPTIONS, HELP_HINT));
    } catch (err) {
      if (err instanceof CLIError) {
        process.stderr.write(`${err.message}\n`);
        return err.code;
      }
      throw err;
    }

    const jsonOnly = prefs.jsonOnly || values["json-only"] === true;
    const pretty = prefs.pretty || values["pretty"] === true;

    const selection = parseProviderSelection(values["provider"] as string | undefined);

    // Source: --web is an alias for --source web.
    let source: FetchSource;
    if (values["web"] === true) {
      source = "web";
    } else if (values["source"] != null) {
      const parsedSource = parseSource(values["source"] as string);
      if (parsedSource == null) {
        process.stderr.write(`Error: --source must be auto|web|cli|oauth|api. ${HELP_HINT}\n`);
        return ExitCode.parseFailure;
      }
      source = parsedSource;
    } else {
      source = "auto";
    }

    // Format: --format wins, else --json/--json-only, else text.
    let format: "text" | "json";
    if (values["format"] != null) {
      const parsedFormat = parseFormat(values["format"] as string);
      if (parsedFormat == null) {
        process.stderr.write(`Error: --format must be text|json. ${HELP_HINT}\n`);
        return ExitCode.parseFailure;
      }
      format = parsedFormat;
    } else if (values["json"] === true || jsonOnly) {
      format = "json";
    } else {
      format = "text";
    }

    const includeCredits = format === "json" ? true : values["no-credits"] !== true;
    const includeStatus = values["status"] === true;
    const useColor = format === "text" && prefs.useColor && values["no-color"] !== true && colorCapable();

    const account = values["account"] as string | undefined;
    let accountIndex: number | undefined;
    try {
      accountIndex = parseAccountIndex(values["account-index"] as string | undefined);
    } catch (err) {
      if (err instanceof CLIError) {
        process.stderr.write(`${err.message}\n`);
        return err.code;
      }
      throw err;
    }
    const allAccounts = values["all-accounts"] === true;

    if (allAccounts && (account != null || accountIndex != null)) {
      process.stderr.write("Error: --all-accounts cannot be combined with --account or --account-index.\n");
      return ExitCode.parseFailure;
    }
    const usesAccountSelection = account != null || accountIndex != null || allAccounts;
    if (usesAccountSelection && (selection == null || selection.kind !== "single")) {
      process.stderr.write("Error: account selection requires a single provider.\n");
      return ExitCode.parseFailure;
    }

    let timeoutMs = 60_000;
    if (values["web-timeout"] != null) {
      const seconds = Number(values["web-timeout"]);
      if (!Number.isFinite(seconds) || seconds < 0) {
        process.stderr.write(`Error: --web-timeout must be a finite, nonnegative number. ${HELP_HINT}\n`);
        return ExitCode.parseFailure;
      }
      timeoutMs = seconds * 1000;
    }

    const verbose = values["verbose"] === true;
    const now = new Date();

    let result: Awaited<ReturnType<typeof runUsageQuery>>;
    try {
      result = await runUsageQuery({
        selection,
        source,
        account,
        accountIndex,
        allAccounts,
        includeStatus,
        includeCredits,
        timeoutMs,
        now,
        verbose,
      });
    } catch (err) {
      if (err instanceof CLIError) {
        if (!jsonOnly) process.stderr.write(`${err.message}\n`);
        return err.code;
      }
      if (!jsonOnly) process.stderr.write(`Error: ${(err as Error)?.message ?? String(err)}\n`);
      return ExitCode.failure;
    }

    const { payloads, exitCode } = result;

    if (format === "json") {
      // Swift always emits a top-level array (CLIUsageCommand.swift:192 prints `[ProviderPayload]`),
      // even for a single provider. Pretty output sorts keys via the shared helper.
      process.stdout.write(`${stringifyJSON(payloads, pretty)}\n`);
      return exitCode;
    }

    const sections: string[] = [];
    for (const payload of payloads) {
      if (payload.error != null) {
        if (!jsonOnly) {
          const label = payload.account != null ? `${payload.provider} - ${payload.account}` : null;
          const line = label != null ? `Error (${label}): ${payload.error.message}` : `Error: ${payload.error.message}`;
          process.stderr.write(`${line}\n`);
        }
        continue;
      }
      sections.push(renderProviderText(payload, { useColor, resetStyle: "countdown", now, weeklyWorkDays: null }));
    }
    if (sections.length > 0) process.stdout.write(`${sections.join("\n\n")}\n`);
    return exitCode;
  },
};
