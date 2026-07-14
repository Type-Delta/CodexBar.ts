// Claude OAuth credential reader — cross-platform port of `ClaudeOAuthCredentials`.
//
// Reads the plain credentials file `~/.claude/.credentials.json` (the documented file fallback in
// docs/claude.md), extracts `claudeAiOauth.accessToken`, and surfaces typed errors for the
// missing/mcp-only/inference-only cases. macOS Keychain reads are intentionally NOT ported.
//
// Owned by Slice C.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CLIError, ExitCode } from "../../cli/io.ts";

/** Parsed OAuth credentials from the Claude credentials file. */
export interface ClaudeOAuthCredentials {
  accessToken: string;
  refreshToken: string | null;
  /** Expiry as a `Date` (from the epoch-millis `expiresAt`). */
  expiresAt: Date | null;
  scopes: string[];
  rateLimitTier: string | null;
  subscriptionType: string | null;
}

type Env = Record<string, string | undefined>;

const CREDENTIALS_ENV_KEY = "CODEXBAR_CLAUDE_CREDENTIALS";

/**
 * Resolve the Claude credentials file path.
 *
 * `CODEXBAR_CLAUDE_CREDENTIALS` overrides the location (used by tests and non-standard installs);
 * otherwise it is `~/.claude/.credentials.json`.
 */
export function claudeCredentialsPath(env: Env = process.env, home: string = homedir()): string {
  const override = env[CREDENTIALS_ENV_KEY]?.trim();
  if (override != null && override.length > 0) return override;
  return join(home, ".claude", ".credentials.json");
}

/** True when the payload only carries MCP OAuth state and no `claudeAiOauth` block. */
export function isMcpOAuthOnlyPayload(value: unknown): boolean {
  if (value == null || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return obj["claudeAiOauth"] == null && obj["mcpOAuth"] != null;
}

/** Parse the raw JSON contents of a Claude credentials file. Throws a typed `CLIError` on failure. */
export function parseClaudeCredentials(raw: string): ClaudeOAuthCredentials {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CLIError("Claude OAuth credentials are invalid.", ExitCode.failure, "claude");
  }

  if (isMcpOAuthOnlyPayload(parsed)) {
    throw new CLIError(
      "Claude credentials contain MCP OAuth state only (no claudeAiOauth). " +
        "Re-authenticate with `claude`, or switch Claude usage source to Web/CLI.",
      ExitCode.failure,
      "claude",
    );
  }

  if (parsed == null || typeof parsed !== "object") {
    throw new CLIError("Claude OAuth credentials missing. Run `claude` to authenticate.", ExitCode.failure, "claude");
  }

  const oauth = (parsed as Record<string, unknown>)["claudeAiOauth"];
  if (oauth == null || typeof oauth !== "object") {
    throw new CLIError("Claude OAuth credentials missing. Run `claude` to authenticate.", ExitCode.failure, "claude");
  }

  const o = oauth as Record<string, unknown>;
  const accessToken = typeof o["accessToken"] === "string" ? o["accessToken"].trim() : "";
  if (accessToken.length === 0) {
    throw new CLIError("Claude OAuth access token missing. Run `claude` to authenticate.", ExitCode.failure, "claude");
  }

  const expiresAtMs = typeof o["expiresAt"] === "number" ? o["expiresAt"] : null;
  const scopes = Array.isArray(o["scopes"]) ? o["scopes"].filter((s): s is string => typeof s === "string") : [];

  return {
    accessToken,
    refreshToken: typeof o["refreshToken"] === "string" ? o["refreshToken"] : null,
    expiresAt: expiresAtMs != null ? new Date(expiresAtMs) : null,
    scopes,
    rateLimitTier: typeof o["rateLimitTier"] === "string" ? o["rateLimitTier"] : null,
    subscriptionType: typeof o["subscriptionType"] === "string" ? o["subscriptionType"] : null,
  };
}

/** Load + parse the Claude credentials file, or throw a typed `CLIError` when absent/invalid. */
export function loadClaudeCredentials(env: Env = process.env, home: string = homedir()): ClaudeOAuthCredentials {
  const path = claudeCredentialsPath(env, home);
  if (!existsSync(path)) {
    throw new CLIError("Claude OAuth credentials not found. Run `claude` to authenticate.", ExitCode.failure, "claude");
  }
  return parseClaudeCredentials(readFileSync(path, "utf8"));
}

/**
 * Enforce the `user:profile` scope requirement (inference-only CLI tokens cannot call the usage
 * endpoint). Empty scope lists (e.g. a raw token supplied by a token account) are allowed through.
 */
export function validateClaudeUsageScope(credentials: ClaudeOAuthCredentials): void {
  if (credentials.scopes.length === 0) return;
  if (credentials.scopes.includes("user:profile")) return;
  const scopes = credentials.scopes.join(", ");
  throw new CLIError(
    `Claude OAuth token missing 'user:profile' scope (has: ${scopes}). ` +
      "Run `claude setup-token` to regenerate credentials, or switch Claude source to Web/CLI.",
    ExitCode.failure,
    "claude",
  );
}
