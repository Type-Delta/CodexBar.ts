// Help + version text — port of `CLIHelp.swift` and `CLIIO.printHelp/printVersion`.
//
// `--version` reads the version from package.json. The per-command help texts mirror the Swift
// layout; the provider list is derived from the ported registry (primary cli name per provider,
// plus `both` and `all`). Owned by Slice B.

import pkg from "../../package.json" with { type: "json" };
import { defaultRegistry } from "../providers/registry.ts";

/** Version string from package.json (falls back to "unknown"). */
export function getVersion(): string {
  const version = (pkg as { version?: unknown }).version;
  return typeof version === "string" && version.length > 0 ? version : "unknown";
}

/** `<claude|codex|openrouter|both|all>` — primary cli name per provider plus the group selectors. */
export function providerList(): string {
  const names = defaultRegistry.all().map((descriptor) => descriptor.cliNames[0] ?? descriptor.id);
  return [...names, "both", "all"].join("|");
}

function banner(version: string): string {
  return `CodexBar ${version}`;
}

export function usageHelp(version: string): string {
  return `${banner(version)}

Usage:
  codexbar usage [--format text|json]
               [--json]
               [--json-only]
               [--json-output] [--log-level <trace|verbose|debug|info|warning|error|critical>] [-v|--verbose]
               [--provider ${providerList()}]
               [--account <label>] [--account-index <index>] [--all-accounts]
               [--no-credits] [--no-color] [--pretty] [--status] [--source <auto|web|cli|oauth|api>]
               [--web-timeout <seconds>] [--web-debug-dump-html] [--antigravity-plan-debug] [--augment-debug]

Description:
  Print usage from enabled providers as text (default) or JSON. Honors your in-app toggles.
  Output format: use --json (or --format json) for JSON on stdout; use --json-output for JSON logs on stderr.
  Source behavior is provider-specific:
  - Codex: OAuth usage endpoint.
  - Claude: claude.ai API (OAuth credentials file), with manual-cookie web fallback.
  - OpenRouter: API key (credits + optional key limit).
  Token accounts are loaded from the resolved CodexBar config file.
  Use --account or --account-index to select a specific token account.
  Use --all-accounts to fetch every token account.
  Account selection requires a single provider.

Global flags:
  -h, --help      Show help
  -V, --version   Show version
  -v, --verbose   Enable verbose logging
  --no-color      Disable ANSI colors in text output
  --log-level <trace|verbose|debug|info|warning|error|critical>
  --json-output   Emit machine-readable logs (JSONL) to stderr

Examples:
  codexbar usage
  codexbar usage --provider claude
  codexbar usage --format json --provider all --pretty
  codexbar usage --provider all --json
  codexbar usage --status
  codexbar usage --provider codex --source oauth --format json --pretty`;
}

export function cardsHelp(version: string): string {
  return `${banner(version)}

Usage:
  codexbar cards [--json-output] [--log-level <trace|verbose|debug|info|warning|error|critical>] [-v|--verbose]
                [--provider ${providerList()}]
                [--account <label>] [--account-index <index>] [--all-accounts]
                [--no-credits] [--no-color] [--status] [--source <auto|web|cli|oauth|api>]
                [--web-timeout <seconds>] [--web-debug-dump-html] [--antigravity-plan-debug] [--augment-debug]
                [--brief]

Description:
  Print a one-shot usage snapshot as a responsive card grid in the terminal.
  Honors enabled providers from config and reuses the same fetch flags as codexbar usage.
  Failed providers are summarized in a footer instead of error cards.
  Use --brief for a compact table layout (Provider / Usage / Reset).
  Honors $COLUMNS for layout; falls back to 80 columns.
  Stdout is always the rendered card/table text; --json-output only affects stderr logs.

Global flags:
  -h, --help      Show help
  -V, --version   Show version
  -v, --verbose   Enable verbose logging
  --no-color      Disable ANSI colors in text output
  --log-level <trace|verbose|debug|info|warning|error|critical>
  --json-output   Emit machine-readable logs (JSONL) to stderr

Examples:
  codexbar cards
  codexbar cards --provider codex
  codexbar cards --provider all --status
  codexbar cards --brief
  codexbar cards --no-color`;
}

export function costHelp(version: string): string {
  return `${banner(version)}

Usage:
  codexbar cost [--format text|json]
               [--json]
               [--json-only]
               [--json-output] [--log-level <trace|verbose|debug|info|warning|error|critical>] [-v|--verbose]
               [--provider ${providerList()}]
               [--no-color] [--pretty] [--refresh] [--days <days>] [--group-by project]

Description:
  Print local token cost usage from Claude/Codex native logs.
  This does not require web or CLI access and uses cached scan results unless --refresh is provided.

Examples:
  codexbar cost
  codexbar cost --provider codex --group-by project
  codexbar cost --provider claude --format json --pretty`;
}

export function sessionsHelp(version: string): string {
  return `${banner(version)}

Usage:
  codexbar sessions [--json] [--pretty]
  codexbar sessions focus <id>

Description:
  List live local Codex and Claude Code agent sessions.
  JSON uses stable AgentSession field names and ISO-8601 dates.
  Focus is not supported on this platform.

Examples:
  codexbar sessions
  codexbar sessions --json
  codexbar sessions focus 019f3497-73bf-7df3-a173-4f67d968914a`;
}

export function serveHelp(version: string): string {
  return `${banner(version)}

Usage:
  codexbar serve [--port <port>] [--refresh-interval <seconds>]
                 [--request-timeout <seconds>]
                 [--json-output] [--log-level <trace|verbose|debug|info|warning|error|critical>]
                 [-v|--verbose]

Description:
  Start a foreground localhost-only HTTP server that exposes existing CLI JSON payloads.
  The server binds to 127.0.0.1 only in this initial version.

Endpoints:
  GET /health
  GET /usage
  GET /usage?provider=claude
  GET /usage?provider=all
  GET /cost
  GET /cost?provider=codex

Examples:
  codexbar serve
  codexbar serve --port 8080 --refresh-interval 60 --request-timeout 30
  curl http://127.0.0.1:8080/usage?provider=all`;
}

export function configHelp(version: string): string {
  return `${banner(version)}

Usage:
  codexbar config validate [--format text|json] [--json] [--json-only] [--pretty]
  codexbar config dump [--format text|json] [--json] [--json-only] [--pretty]
  codexbar config providers [--format text|json] [--json] [--json-only] [--pretty]
  codexbar config enable --provider <name> [--format text|json] [--json] [--json-only] [--pretty]
  codexbar config disable --provider <name> [--format text|json] [--json] [--json-only] [--pretty]
  codexbar config set-api-key --provider <name> (--api-key <key>|--stdin)
                            [--no-enable]
                            [--format text|json] [--json] [--json-only] [--pretty]

Description:
  Validate or print the CodexBar config file (default: validate).
  providers lists persistent provider enablement.
  enable/disable updates the same provider toggle used by Settings.
  set-api-key stores a provider API key in the resolved config file and enables that provider by default.

Examples:
  codexbar config validate --format json --pretty
  codexbar config dump --pretty
  codexbar config providers
  codexbar config enable --provider grok
  codexbar config disable --provider cursor
  printf '%s' "$ELEVENLABS_API_KEY" | codexbar config set-api-key --provider elevenlabs --stdin`;
}

export function cacheHelp(version: string): string {
  return `${banner(version)}

Usage:
  codexbar cache clear <--cookies|--cost|--all>
                      [--provider <name>]
                      [--format text|json] [--json] [--json-only] [--pretty]

Description:
  Clear cached data. Use --cookies to clear cached cookie headers,
  --cost to clear cost usage scan caches, or --all for both.
  Optionally specify --provider with --cookies to clear cookies for a single provider only.

Examples:
  codexbar cache clear --cookies
  codexbar cache clear --cookies --provider claude
  codexbar cache clear --cost
  codexbar cache clear --all
  codexbar cache clear --all --format json --pretty`;
}

export function diagnoseHelp(version: string): string {
  return `${banner(version)}

Usage:
  codexbar diagnose --provider <name|all> --format json
                   [--json-output] [--log-level <trace|verbose|debug|info|warning|error|critical>]
                   [-v|--verbose]
                   [--redact] [--output <path>]
                   [--pretty]

Description:
  Run provider diagnostic fetches and print a safe JSON export for issue reporting.
  The export is redacted and omits raw API tokens, cookies, auth headers, emails,
  account IDs, org IDs, raw responses, and billing-history records.

Examples:
  codexbar diagnose --provider claude --format json --pretty
  codexbar diagnose --provider all --format json`;
}

export function rootHelp(version: string): string {
  return `${banner(version)}

Usage:
  codexbar [--format text|json]
          [--json]
          [--json-only]
          [--json-output] [--log-level <trace|verbose|debug|info|warning|error|critical>] [-v|--verbose]
          [--provider ${providerList()}]
          [--account <label>] [--account-index <index>] [--all-accounts]
          [--no-credits] [--no-color] [--pretty] [--status] [--source <auto|web|cli|oauth|api>]
          [--web-timeout <seconds>] [--web-debug-dump-html] [--antigravity-plan-debug] [--augment-debug]
  codexbar cards [--provider ${providerList()}] [--brief] [--no-color] [--status]
  codexbar cost [--format text|json] [--provider ${providerList()}] [--no-color] [--pretty] [--refresh]
               [--days <days>] [--group-by project]
  codexbar sessions [--json] [--pretty]
  codexbar sessions focus <id>
  codexbar serve [--port <port>] [--refresh-interval <seconds>] [--request-timeout <seconds>]
  codexbar config <validate|dump|providers> [--format text|json] [--json] [--json-only] [--pretty]
  codexbar config enable --provider <name>
  codexbar config disable --provider <name>
  codexbar config set-api-key --provider <name> (--api-key <key>|--stdin)
  codexbar cache clear <--cookies|--cost|--all> [--provider <name>]
  codexbar diagnose --provider <name|all> --format json [--redact] [--output <path>] [--pretty]

Global flags:
  -h, --help      Show help
  -V, --version   Show version
  -v, --verbose   Enable verbose logging
  --no-color      Disable ANSI colors in text output
  --log-level <trace|verbose|debug|info|warning|error|critical>
  --json-output   Emit machine-readable logs (JSONL) to stderr

Examples:
  codexbar
  codexbar --format json --provider all --pretty
  codexbar --provider all --json
  codexbar --provider claude
  codexbar cards --provider all --status
  codexbar cards --brief
  codexbar cost --provider claude --format json --pretty
  codexbar sessions --json
  codexbar serve --port 8080
  codexbar config validate --format json --pretty
  codexbar config enable --provider grok
  codexbar cache clear --cookies
  codexbar diagnose --provider all --format json`;
}

/** Resolve the help text for a given command token (mirrors `CLIIO.printHelp(for:)`). */
export function helpForCommand(command: string | undefined): string {
  const version = getVersion();
  switch (command) {
    case "cards":
      return cardsHelp(version);
    case "usage":
      return usageHelp(version);
    case "cost":
      return costHelp(version);
    case "sessions":
    case "focus":
      return sessionsHelp(version);
    case "serve":
      return serveHelp(version);
    case "config":
    case "validate":
    case "dump":
      return configHelp(version);
    case "cache":
    case "clear":
      return cacheHelp(version);
    case "diagnose":
      return diagnoseHelp(version);
    default:
      return rootHelp(version);
  }
}
