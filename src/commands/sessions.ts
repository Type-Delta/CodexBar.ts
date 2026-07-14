// `codexbar sessions list|focus` — list local agent sessions from transcript files.
// The command path is ["sessions"]; the list/focus subcommand is routed from argv here.
// Parses its own flags via node:util parseArgs. Owned by Slice D.

import { parseArgs } from "node:util";
import { ExitCode, type OutputPrefs } from "../cli/io.ts";
import type { CommandModule } from "../core/contracts.ts";
import { scanSessions, type SessionInfo } from "../sessions/scanner.ts";

function sessionAge(session: SessionInfo, now: Date): string {
  const date = session.lastActivityAt;
  if (date == null) return "now";
  const seconds = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

function renderTable(sessions: SessionInfo[], now: Date): string {
  if (sessions.length === 0) return "No agent sessions found.";
  const headers = ["STATE", "AGENT", "SOURCE", "PROJECT", "ACTIVITY", "CWD", "ID"];
  const rows = sessions.map((s) => [
    s.state,
    s.agent,
    s.source,
    s.projectName ?? "\u2014",
    sessionAge(s, now),
    s.cwd ?? "\u2014",
    s.id,
  ]);
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const render = (cols: string[]): string => cols.map((c, i) => c.padEnd(widths[i] ?? c.length)).join("  ");
  return [render(headers), ...rows.map(render)].join("\n");
}

export const command: CommandModule = {
  path: ["sessions"],
  abstract: "List or focus local agent sessions",
  async run(argv: string[], prefs: OutputPrefs): Promise<ExitCode> {
    let values: Record<string, string | boolean | undefined>;
    let positionals: string[];
    try {
      ({ values, positionals } = parseArgs({
        args: argv,
        options: {
          verbose: { type: "boolean", short: "v" },
          "json-output": { type: "boolean" },
          "log-level": { type: "string" },
          "json-only": { type: "boolean" },
          json: { type: "boolean" },
          pretty: { type: "boolean" },
          "no-color": { type: "boolean" },
        },
        allowPositionals: true,
        strict: true,
      }) as { values: Record<string, string | boolean | undefined>; positionals: string[] });
    } catch (err) {
      process.stderr.write(`Error: ${(err as Error).message}\n`);
      return ExitCode.parseFailure;
    }

    const subcommand = positionals[0];

    if (subcommand === "focus") {
      const id = positionals[1];
      if (id == null || id.length === 0) {
        process.stderr.write("Missing session id.\n");
        return ExitCode.failure;
      }
      // Window activation is macOS-only in the app; unsupported on this cross-platform CLI.
      process.stderr.write("Session focus is not supported on this platform.\n");
      return ExitCode.failure;
    }

    // Default subcommand is `list` (also matches a leading `list` token).
    const now = new Date();
    const sessions = scanSessions({ now });
    const asJson = prefs.jsonOnly || values["json"] === true;
    if (asJson) {
      const pretty = prefs.pretty || values["pretty"] === true;
      const serializable = sessions.map((s) => ({
        id: s.id,
        agent: s.agent,
        source: s.source,
        state: s.state,
        cwd: s.cwd,
        projectName: s.projectName,
        lastActivityAt: s.lastActivityAt != null ? s.lastActivityAt.toISOString().replace(/\.\d{3}Z$/, "Z") : null,
        host: s.host,
      }));
      process.stdout.write(`${pretty ? JSON.stringify(serializable, null, 2) : JSON.stringify(serializable)}\n`);
    } else {
      process.stdout.write(`${renderTable(sessions, now)}\n`);
    }
    return ExitCode.success;
  },
};
