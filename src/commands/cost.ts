// `codexbar cost` — local token-cost estimate for Claude + Codex (no web/CLI fetch).
// Parses its own flags via node:util parseArgs. Owned by Slice D.

import { parseArgs } from "node:util";
import { ExitCode, type OutputPrefs } from "../cli/io.ts";
import { stringifyJSON } from "../cli/json.ts";
import type { CommandModule, ProviderSelection } from "../core/contracts.ts";
import { costEstimateHint, tokenCountString, usdString } from "../core/formatter.ts";
import type { CostPayload, CostProjectPayload } from "../cost/models.ts";
import { resolveCostProviders, runCostQuery } from "../cost/query.ts";

const DISPLAY_NAMES: Record<string, string> = { claude: "Claude Code", codex: "Codex" };

function displayName(provider: string): string {
  return DISPLAY_NAMES[provider] ?? provider;
}

function decodeSelection(raw: string | undefined): ProviderSelection | null {
  if (raw == null) return null;
  const value = raw.trim().toLowerCase();
  if (value.length === 0) return null;
  if (value === "both") return { kind: "both" };
  if (value === "all") return { kind: "all" };
  return { kind: "single", id: value };
}

function decodeDays(raw: string | undefined): number {
  if (raw == null) return 30;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return 30;
  return Math.max(1, Math.min(365, parsed));
}

function colorCapable(): boolean {
  if (process.env["NO_COLOR"] != null && process.env["NO_COLOR"] !== "") return false;
  if (process.env["TERM"] === "dumb") return false;
  return process.stdout.isTTY === true;
}

function header(title: string, useColor: boolean): string {
  const line = `== ${title} Cost (API-rate estimate) ==`;
  return useColor ? `\u001B[1;36m${line}\u001B[0m` : line;
}

function costText(value: number | null): string {
  return value != null ? usdString(value) : "\u2014";
}

function summaryLine(label: string, cost: number | null, tokens: number | null): string {
  const costStr = costText(cost);
  return tokens != null ? `${label}: ${costStr} \u00b7 ${tokenCountString(tokens)} tokens` : `${label}: ${costStr}`;
}

function renderStandard(payload: CostPayload, days: number, useColor: boolean): string {
  const historyLabel = days === 1 ? "Today" : `Last ${days} days`;
  return [
    header(displayName(payload.provider), useColor),
    summaryLine("Today", payload.sessionCostUSD, payload.sessionTokens),
    summaryLine(historyLabel, payload.last30DaysCostUSD, payload.last30DaysTokens),
    costEstimateHint,
  ].join("\n");
}

function renderProjects(payload: CostPayload, days: number, useColor: boolean): string {
  const historyLabel = days === 1 ? "Today" : `Last ${days} days`;
  const lines = [header(displayName(payload.provider), useColor), `Projects (${historyLabel}):`];
  const projects = payload.projects ?? [];
  if (projects.length === 0) {
    lines.push("\u2014");
    lines.push(costEstimateHint);
    return lines.join("\n");
  }
  const summarize = (cost: number | undefined, tokens: number | undefined): string => {
    const costStr = cost != null ? usdString(cost) : "\u2014";
    return tokens != null ? `${costStr} \u00b7 ${tokenCountString(tokens)} tokens` : costStr;
  };
  for (const project of projects) {
    lines.push(`${project.name}: ${summarize(project.totalCost, project.totalTokens)}`);
    if (project.path != null) lines.push(`  ${project.path}`);
    for (const source of project.sources) {
      lines.push(`  - ${source.name}: ${summarize(source.totalCost, source.totalTokens)}`);
      if (source.path != null) lines.push(`    ${source.path}`);
    }
  }
  lines.push(costEstimateHint);
  return lines.join("\n");
}

export const command: CommandModule = {
  path: ["cost"],
  abstract: "Estimate token cost from local logs",
  async run(argv: string[], prefs: OutputPrefs): Promise<ExitCode> {
    let values: Record<string, string | boolean | undefined>;
    try {
      ({ values } = parseArgs({
        args: argv,
        options: {
          verbose: { type: "boolean", short: "v" },
          "json-output": { type: "boolean" },
          "log-level": { type: "string" },
          provider: { type: "string" },
          format: { type: "string" },
          json: { type: "boolean" },
          "json-only": { type: "boolean" },
          pretty: { type: "boolean" },
          "no-color": { type: "boolean" },
          refresh: { type: "boolean" },
          days: { type: "string" },
          "group-by": { type: "string" },
        },
        allowPositionals: true,
        strict: true,
      }) as { values: Record<string, string | boolean | undefined> });
    } catch (err) {
      process.stderr.write(`Error: ${(err as Error).message}\n`);
      return ExitCode.parseFailure;
    }

    const selection = decodeSelection(values["provider"] as string | undefined);
    const days = decodeDays(values["days"] as string | undefined);
    const refresh = values["refresh"] === true;
    const groupBy: "provider" | "project" =
      (values["group-by"] as string | undefined)?.trim().toLowerCase() === "project" ? "project" : "provider";

    const jsonOnly = prefs.jsonOnly || values["json-only"] === true;
    const format: "text" | "json" =
      values["json"] === true || (values["format"] as string | undefined)?.toLowerCase() === "json" ? "json" : "text";
    const pretty = prefs.pretty || values["pretty"] === true;
    const useColor = format === "text" && prefs.useColor && values["no-color"] !== true && colorCapable();

    const providers = resolveCostProviders(selection);
    if (providers.length === 0) {
      if (!jsonOnly) process.stderr.write("Error: cost is only supported for Claude and Codex.\n");
      return ExitCode.failure;
    }

    if (groupBy === "project" && !jsonOnly) {
      const nonCodex = providers.filter((p) => p !== "codex");
      if (nonCodex.length > 0) {
        const names = nonCodex.map(displayName).sort().join(", ");
        process.stderr.write(`Skipping project grouping for providers without Codex project data: ${names}\n`);
      }
    }

    let payloads: CostPayload[];
    try {
      payloads = await runCostQuery({ selection, days, refresh, groupBy });
    } catch (err) {
      if (!jsonOnly) process.stderr.write(`Error: ${(err as Error).message}\n`);
      return ExitCode.failure;
    }

    if (format === "json") {
      if (payloads.length > 0) {
        process.stdout.write(`${pretty ? JSON.stringify(payloads, null, 2) : JSON.stringify(payloads)}\n`);
      }
      return ExitCode.success;
    }

    const sections = payloads.map((payload) =>
      groupBy === "project" && payload.provider === "codex"
        ? renderProjects(payload, days, useColor)
        : renderStandard(payload, days, useColor),
    );
    if (sections.length > 0) process.stdout.write(`${sections.join("\n\n")}\n`);
    return ExitCode.success;
  },
};
