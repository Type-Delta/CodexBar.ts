// `codexbar cards` — one-shot usage snapshot as a terminal card grid or compact `--brief` table.
//
// Ports `CLICardsCommand.swift` / `CardsOptions`. Reuses `runUsageQuery` (same fetch flags as
// `usage`); output is always rendered text (`--json-output` only affects stderr logs). Failed
// providers are summarized in a footer. Layout honors $COLUMNS (fallback 80). Owned by Slice B.

import { CLIError, ExitCode, type OutputPrefs } from "../cli/io.ts";
import type { CommandModule, FetchSource } from "../core/contracts.ts";
import { parseAccountIndex, parseCommandArgs, parseProviderSelection, parseSource, type OptionsConfig } from "../cli/parse.ts";
import { runUsageQuery } from "../providers/query.ts";
import { buildCard, renderBrief, renderCards, terminalColumnCount, type CardFailure, type CardModel } from "./render/cards.ts";

const CARDS_OPTIONS: OptionsConfig = {
  verbose: { type: "boolean", short: "v" },
  "json-output": { type: "boolean" },
  "log-level": { type: "string" },
  provider: { type: "string" },
  account: { type: "string" },
  "account-index": { type: "string" },
  "all-accounts": { type: "boolean" },
  "no-credits": { type: "boolean" },
  "no-color": { type: "boolean" },
  status: { type: "boolean" },
  web: { type: "boolean" },
  source: { type: "string" },
  "web-timeout": { type: "string" },
  "web-debug-dump-html": { type: "boolean" },
  "antigravity-plan-debug": { type: "boolean" },
  "augment-debug": { type: "boolean" },
  brief: { type: "boolean" },
};

const HELP_HINT = "See 'codexbar cards --help'.";

function colorCapable(): boolean {
  const noColor = process.env["NO_COLOR"];
  if (noColor != null && noColor !== "") return false;
  if (process.env["TERM"] === "dumb") return false;
  return process.stdout.isTTY === true;
}

export const command: CommandModule = {
  path: ["cards"],
  abstract: "Render provider usage as a card grid",
  async run(argv: string[], prefs: OutputPrefs): Promise<ExitCode> {
    let values: Record<string, string | boolean | undefined>;
    try {
      ({ values } = parseCommandArgs(argv, CARDS_OPTIONS, HELP_HINT));
    } catch (err) {
      if (err instanceof CLIError) {
        process.stderr.write(`${err.message}\n`);
        return err.code;
      }
      throw err;
    }

    const selection = parseProviderSelection(values["provider"] as string | undefined);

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

    const includeCredits = values["no-credits"] !== true;
    const includeStatus = values["status"] === true;
    const useColor = prefs.useColor && values["no-color"] !== true && colorCapable();
    const brief = values["brief"] === true;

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
        process.stderr.write(`${err.message}\n`);
        return err.code;
      }
      process.stderr.write(`Error: ${(err as Error)?.message ?? String(err)}\n`);
      return ExitCode.failure;
    }

    const cards: CardModel[] = [];
    const failures: CardFailure[] = [];
    for (const payload of result.payloads) {
      if (payload.error != null) {
        failures.push({ provider: payload.provider, accountLabel: payload.account, message: payload.error.message });
      } else {
        cards.push(buildCard(payload, { useColor, resetStyle: "countdown", now }));
      }
    }

    const terminalWidth = terminalColumnCount();
    const rendered = brief
      ? renderBrief(cards, failures, terminalWidth, useColor, now)
      : renderCards(cards, failures, terminalWidth, useColor);
    if (rendered.length > 0) process.stdout.write(`${rendered}\n`);

    return result.exitCode;
  },
};
