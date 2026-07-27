// `codexbar serve` — run a local loopback HTTP server exposing usage/cost. Owned by Slice F.
//
// Parses its own flags via node:util parseArgs, validates them, starts `startServer`, prints the
// listening line, and blocks until SIGINT/SIGTERM triggers a graceful shutdown. See
// `src/serve/server.ts` for the security model (loopback-only, no auth/TLS/CORS).

import { parseArgs } from "node:util";
import { ExitCode, type OutputPrefs } from "../cli/io.ts";
import type { CommandModule } from "../core/contracts.ts";
import { startServer, type ServeHandle } from "../serve/server.ts";

/** Parse a strict, non-negative integer port in 1..65535; `undefined` → default; invalid → null. */
function decodePort(raw: string | undefined): number | null {
  if (raw == null) return 8080;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (parsed < 1 || parsed > 65535) return null;
  return parsed;
}

/** Parse a finite, non-negative number of seconds; `undefined` → fallback; invalid → null. */
function decodeNonNegativeSeconds(raw: string | undefined, fallback: number): number | null {
  if (raw == null) return fallback;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

export const command: CommandModule = {
  path: ["serve"],
  abstract: "Run a local HTTP server exposing usage/cost",
  async run(argv: string[], _prefs: OutputPrefs): Promise<ExitCode> {
    let values: Record<string, string | boolean | undefined>;
    try {
      ({ values } = parseArgs({
        args: argv,
        options: {
          verbose: { type: "boolean", short: "v" },
          "json-output": { type: "boolean" },
          "log-level": { type: "string" },
          port: { type: "string" },
          "refresh-interval": { type: "string" },
          "request-timeout": { type: "string" },
        },
        allowPositionals: true,
        strict: true,
      }) as { values: Record<string, string | boolean | undefined> });
    } catch (err) {
      process.stderr.write(`Error: ${(err as Error).message}\n`);
      return ExitCode.parseFailure;
    }

    const port = decodePort(values["port"] as string | undefined);
    if (port == null) {
      process.stderr.write("Error: --port must be between 1 and 65535.\n");
      return ExitCode.failure;
    }
    const refreshInterval = decodeNonNegativeSeconds(values["refresh-interval"] as string | undefined, 60);
    if (refreshInterval == null) {
      process.stderr.write("Error: --refresh-interval must be zero or greater.\n");
      return ExitCode.failure;
    }
    const requestTimeout = decodeNonNegativeSeconds(values["request-timeout"] as string | undefined, 30);
    if (requestTimeout == null) {
      process.stderr.write("Error: --request-timeout must be zero or greater.\n");
      return ExitCode.failure;
    }

    let server: ServeHandle;
    try {
      server = await startServer({
        port,
        refreshIntervalSeconds: refreshInterval,
        requestTimeoutSeconds: requestTimeout,
      });
    } catch (err) {
      process.stderr.write(`Error: ${(err as Error).message}\n`);
      return ExitCode.failure;
    }

    process.stderr.write(`CodexBar server listening on http://127.0.0.1:${server.port}\n`);

    // Block until a termination signal arrives, then stop the server. Active connections are closed
    // forcefully: under Node an open listener/socket keeps the process alive, so a purely graceful
    // close would leave Ctrl-C hanging on any idle keep-alive client.
    await new Promise<void>((resolve) => {
      const shutdown = (): void => {
        process.removeListener("SIGINT", shutdown);
        process.removeListener("SIGTERM", shutdown);
        void server.stop(true).then(
          () => resolve(),
          () => resolve(),
        );
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    });

    return ExitCode.success;
  },
};
