// Codex OAuth credential reader — cross-platform port of `CodexOAuthCredentialsStore`.
//
// Reads `~/.codex/auth.json` (or `$CODEX_HOME/auth.json`), supporting both the `tokens` OAuth block
// and the `OPENAI_API_KEY` shape. macOS-specific mechanisms are not ported. Owned by Slice C.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CLIError, ExitCode } from "../../cli/io.ts";

/** Parsed Codex credentials from `auth.json`. */
export interface CodexOAuthCredentials {
  accessToken: string;
  refreshToken: string;
  idToken: string | null;
  accountId: string | null;
  lastRefresh: Date | null;
}

type Env = Record<string, string | undefined>;

const AUTH_ENV_KEY = "CODEXBAR_CODEX_AUTH";
const CODEX_HOME_KEY = "CODEX_HOME";

/** Resolve the Codex `auth.json` path (`CODEXBAR_CODEX_AUTH` → `$CODEX_HOME/auth.json` → `~/.codex/auth.json`). */
export function codexAuthPath(env: Env = process.env, home: string = homedir()): string {
  const override = env[AUTH_ENV_KEY]?.trim();
  if (override != null && override.length > 0) return override;
  const codexHome = env[CODEX_HOME_KEY]?.trim();
  if (codexHome != null && codexHome.length > 0) return join(codexHome, "auth.json");
  return join(home, ".codex", "auth.json");
}

function stringValue(obj: Record<string, unknown>, snake: string, camel: string): string | null {
  const snakeVal = obj[snake];
  if (typeof snakeVal === "string" && snakeVal.length > 0) return snakeVal;
  const camelVal = obj[camel];
  if (typeof camelVal === "string" && camelVal.length > 0) return camelVal;
  return null;
}

function parseLastRefresh(raw: unknown): Date | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  const ts = Date.parse(raw);
  return Number.isNaN(ts) ? null : new Date(ts);
}

/** Parse the raw JSON contents of a Codex `auth.json`. Throws a typed `CLIError` on failure. */
export function parseCodexCredentials(raw: string): CodexOAuthCredentials {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CLIError("Failed to decode Codex credentials: invalid JSON.", ExitCode.failure, "codex");
  }
  if (parsed == null || typeof parsed !== "object") {
    throw new CLIError("Codex auth.json exists but contains no tokens.", ExitCode.failure, "codex");
  }
  const json = parsed as Record<string, unknown>;

  // API-key shape.
  const apiKey = json["OPENAI_API_KEY"];
  if (typeof apiKey === "string" && apiKey.trim().length > 0) {
    return { accessToken: apiKey, refreshToken: "", idToken: null, accountId: null, lastRefresh: null };
  }

  // OAuth token shape.
  const tokens = json["tokens"];
  if (tokens != null && typeof tokens === "object") {
    const t = tokens as Record<string, unknown>;
    const accessToken = stringValue(t, "access_token", "accessToken");
    const refreshToken = stringValue(t, "refresh_token", "refreshToken");
    if (accessToken != null) {
      return {
        accessToken,
        refreshToken: refreshToken ?? "",
        idToken: stringValue(t, "id_token", "idToken"),
        accountId: stringValue(t, "account_id", "accountId"),
        lastRefresh: parseLastRefresh(json["last_refresh"]),
      };
    }
  }

  throw new CLIError("Codex auth.json exists but contains no tokens.", ExitCode.failure, "codex");
}

/** Load + parse `auth.json`, or throw a typed `CLIError` when absent/invalid. */
export function loadCodexCredentials(env: Env = process.env, home: string = homedir()): CodexOAuthCredentials {
  const path = codexAuthPath(env, home);
  if (!existsSync(path)) {
    throw new CLIError("Codex auth.json not found. Run `codex` to log in.", ExitCode.failure, "codex");
  }
  return parseCodexCredentials(readFileSync(path, "utf8"));
}
