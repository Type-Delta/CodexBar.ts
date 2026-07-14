// `codexbar cache clear --cookies|--cost|--all [--provider <id>]`.
//
// Clears the system-keychain cookie cache (via SecretStore prefix delete) and/or the
// cost-usage scan cache directory. Flag combinations are validated exactly per docs/cli.md:
// `--provider` scopes cookie caches only and cannot be combined with `--cost` or `--all`.
//
// Owned by Slice E.

import { rmSync } from "node:fs";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { ExitCode, type OutputPrefs } from "../cli/io.ts";
import type { CommandModule } from "../core/contracts.ts";
import { costCacheDir } from "../config/store.ts";
import { defaultSecretStore } from "../providers/secrets.ts";
import { defaultRegistry } from "../providers/registry.ts";

type Values = Record<string, string | boolean | undefined>;

/** Secret-store key prefix under which browser-cookie headers are cached. */
const COOKIE_PREFIX = "cookie:";

interface CacheClearResult {
  cache: string;
  provider: string | null;
  cleared: number;
  error: string | null;
}

function printJSON(value: unknown, pretty: boolean): void {
  process.stdout.write(`${pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value)}\n`);
}

export const command: CommandModule = {
  path: ["cache"],
  abstract: "Clear cached cookies and cost data",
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
          cookies: { type: "boolean" },
          cost: { type: "boolean" },
          all: { type: "boolean" },
          provider: { type: "string" },
        },
        allowPositionals: true,
        strict: true,
      }) as { values: Values; positionals: string[] });
    } catch (err) {
      process.stderr.write(`Error: ${(err as Error).message}\n`);
      return ExitCode.parseFailure;
    }

    const subcommand = positionals[0];
    if (subcommand !== "clear") {
      process.stderr.write(
        `Unknown cache subcommand${subcommand != null ? `: ${subcommand}` : ""}. Use \`cache clear\`.\n`,
      );
      return ExitCode.failure;
    }

    const jsonOnly = prefs.jsonOnly || values["json-only"] === true;
    const format: "text" | "json" =
      values["json"] === true || (values["format"] as string | undefined)?.toLowerCase() === "json" ? "json" : "text";
    const useJson = format === "json" || jsonOnly;
    const pretty = prefs.pretty || values["pretty"] === true;

    const cookies = values["cookies"] === true;
    const cost = values["cost"] === true;
    const all = values["all"] === true;
    const rawProvider = values["provider"] as string | undefined;

    const clearCookies = cookies || all;
    const clearCost = cost || all;

    if (!clearCookies && !clearCost) {
      process.stderr.write("Specify --cookies, --cost, or --all.\n");
      return ExitCode.failure;
    }

    // `--provider` is cookie-only: it cannot be combined with a cost clear (`--cost`/`--all`).
    if (rawProvider != null && clearCost) {
      process.stderr.write(
        "--provider only scopes cookie caches. Use --cookies --provider <name>, or omit --provider.\n",
      );
      return ExitCode.failure;
    }

    const results: CacheClearResult[] = [];
    const store = defaultSecretStore();

    if (clearCookies) {
      if (rawProvider != null) {
        const descriptor = defaultRegistry.resolve(rawProvider.toLowerCase());
        if (descriptor == null) {
          process.stderr.write(`Unknown provider: ${rawProvider}\n`);
          return ExitCode.failure;
        }
        let cleared = 0;
        let error: string | null = null;
        try {
          cleared = await store.delete(`${COOKIE_PREFIX}${descriptor.id}:`);
        } catch (err) {
          error = (err as Error).message;
        }
        results.push({ cache: "cookies", provider: descriptor.id, cleared, error });
      } else {
        let cleared = 0;
        let error: string | null = null;
        try {
          cleared = await store.delete(COOKIE_PREFIX);
        } catch (err) {
          error = (err as Error).message;
        }
        results.push({ cache: "cookies", provider: null, cleared, error });
      }
    }

    if (clearCost) {
      const dir = costCacheDir();
      let cleared = 0;
      let error: string | null = null;
      if (existsSync(dir)) {
        try {
          rmSync(dir, { recursive: true, force: true });
          cleared = 1;
        } catch (err) {
          error = (err as Error).message;
        }
      }
      results.push({ cache: "cost", provider: null, cleared, error });
    }

    if (useJson) {
      printJSON(results, pretty);
    } else {
      for (const result of results) {
        const scope = result.provider ?? "all providers";
        if (result.error != null) {
          process.stdout.write(`${result.cache}: failed to clear (${scope}) - ${result.error}\n`);
        } else if (result.cleared > 0) {
          process.stdout.write(`${result.cache}: cleared (${scope})\n`);
        } else {
          process.stdout.write(`${result.cache}: nothing to clear (${scope})\n`);
        }
      }
    }

    const hasErrors = results.some((result) => result.error != null);
    return hasErrors ? ExitCode.failure : ExitCode.success;
  },
};
