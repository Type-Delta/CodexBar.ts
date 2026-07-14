import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CLIError, ExitCode } from "../src/cli/io.ts";
import type { CodexBarConfig } from "../src/config/schema.ts";
import { runUsageQuery } from "../src/providers/query.ts";
import { renderProviderText } from "../src/commands/render/text.ts";
import { FileSecretStore, defaultSecretStore } from "../src/providers/secrets.ts";
import { KeytarSecretStore, type KeytarLike } from "../src/providers/keychain.ts";
import { resolveCookieHeader, hasManualCookieHeader } from "../src/providers/cookies.ts";
import { defaultRegistry } from "../src/providers/registry.ts";
import {
  parseClaudeCredentials,
  isMcpOAuthOnlyPayload,
  validateClaudeUsageScope,
  type ClaudeOAuthCredentials,
} from "../src/providers/claude/oauth.ts";
import { mapClaudeUsage, claudeOAuthLoginMethod, type OAuthUsageResponse } from "../src/providers/claude/api.ts";
import { parseCodexCredentials } from "../src/providers/codex/auth.ts";
import { mapCodexUsage, type CodexUsageResponse } from "../src/providers/codex/api.ts";

// ----- Deterministic clock + fixtures -----

const NOW = new Date("2026-07-10T08:00:00.000Z");
const FIXTURES = join(import.meta.dir, "fixtures", "providers");

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURES, name), "utf8")) as T;
}

const claudeUsageFixture = fixture<OAuthUsageResponse>("claude-oauth-usage.json");
const openRouterCreditsFixture = fixture<unknown>("openrouter-credits.json");
const openRouterKeyFixture = fixture<unknown>("openrouter-key.json");
const codexUsageFixture = fixture<CodexUsageResponse>("codex-usage.json");

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function urlOf(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/** Build a fetch mock that dispatches by URL substring. */
function mockFetch(routes: Array<{ match: string; body: unknown; status?: number }>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = urlOf(input);
    for (const route of routes) {
      if (url.includes(route.match)) return jsonResponse(route.body, route.status ?? 200);
    }
    throw new Error(`mockFetch: unexpected URL ${url}`);
  }) as unknown as typeof fetch;
}

const claudeFetch = () => mockFetch([{ match: "/api/oauth/usage", body: claudeUsageFixture }]);
const codexFetch = () => mockFetch([{ match: "/wham/usage", body: codexUsageFixture }]);
const openRouterFetch = () =>
  mockFetch([
    { match: "/credits", body: openRouterCreditsFixture },
    { match: "/key", body: openRouterKeyFixture },
  ]);
const combinedFetch = () =>
  mockFetch([
    { match: "/api/oauth/usage", body: claudeUsageFixture },
    { match: "/wham/usage", body: codexUsageFixture },
    { match: "/credits", body: openRouterCreditsFixture },
    { match: "/key", body: openRouterKeyFixture },
  ]);

// Common option baseline; each test overrides selection/source/fetch/config.
const baseOpts = {
  source: "oauth" as const,
  includeStatus: false,
  includeCredits: true,
  timeoutMs: 5_000,
  now: NOW,
};

// ----- FileSecretStore -----

let secretDir: string;
beforeEach(() => {
  secretDir = mkdtempSync(join(tmpdir(), "codexbar-secrets-"));
});
afterEach(() => {
  rmSync(secretDir, { recursive: true, force: true });
});

test("FileSecretStore round-trips values and deletes by prefix", async () => {
  const path = join(secretDir, "secrets.json");
  const store = new FileSecretStore(path);

  expect(await store.get("cookie.claude")).toBeNull();
  await store.set("cookie.claude", "sessionKey=abc");
  await store.set("cookie.codex", "sessionKey=def");
  await store.set("apikey.openrouter", "sk-or-1");

  expect(await store.get("cookie.claude")).toBe("sessionKey=abc");
  expect(existsSync(path)).toBe(true);

  const removed = await store.delete("cookie.");
  expect(removed).toBe(2);
  expect(await store.get("cookie.claude")).toBeNull();
  expect(await store.get("apikey.openrouter")).toBe("sk-or-1");

  const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
  expect(Object.keys(raw)).toEqual(["apikey.openrouter"]);
});

test.if(process.platform !== "win32")("FileSecretStore writes 0600 permissions on POSIX", async () => {
  const path = join(secretDir, "secrets.json");
  const store = new FileSecretStore(path);
  await store.set("k", "v");
  const mode = statSync(path).mode & 0o777;
  expect(mode).toBe(0o600);
});

// ----- KeytarSecretStore (system keychain) -----

/** In-memory keytar double implementing the subset {@link KeytarSecretStore} depends on. */
function makeKeytarStub(): KeytarLike & { readonly entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    async getPassword(_service, account) {
      return entries.get(account) ?? null;
    },
    async setPassword(_service, account, password) {
      entries.set(account, password);
    },
    async deletePassword(_service, account) {
      return entries.delete(account);
    },
    async findCredentials(_service) {
      return [...entries.entries()].map(([account, password]) => ({ account, password }));
    },
  };
}

test("KeytarSecretStore round-trips values and deletes by prefix (count removed)", async () => {
  const keytar = makeKeytarStub();
  const store = new KeytarSecretStore("codexbar-test", async () => keytar);

  expect(await store.get("cookie:claude:default")).toBeNull();
  await store.set("cookie:claude:default", "sessionKey=abc");
  await store.set("cookie:codex:default", "sessionKey=def");
  await store.set("apiKey:openrouter", "sk-or-1");

  expect(await store.get("cookie:claude:default")).toBe("sessionKey=abc");

  const removed = await store.delete("cookie:");
  expect(removed).toBe(2);
  expect(await store.get("cookie:claude:default")).toBeNull();
  expect(await store.get("cookie:codex:default")).toBeNull();
  // Non-cookie secret is retained by the prefix delete.
  expect(await store.get("apiKey:openrouter")).toBe("sk-or-1");
});

test("KeytarSecretStore.delete returns 0 when nothing matches the prefix", async () => {
  const keytar = makeKeytarStub();
  const store = new KeytarSecretStore("codexbar-test", async () => keytar);
  await store.set("apiKey:openrouter", "sk-or-1");
  expect(await store.delete("cookie:")).toBe(0);
  expect(await store.get("apiKey:openrouter")).toBe("sk-or-1");
});

test("KeytarSecretStore surfaces the loader error when keytar fails to load", async () => {
  const store = new KeytarSecretStore("codexbar-test", async () => {
    throw new Error("no native binary");
  });
  await expect(store.get("cookie:claude:default")).rejects.toThrow("no native binary");
});

// ----- defaultSecretStore backend selection -----

test("defaultSecretStore uses the file backend when CODEXBAR_SECRETS_FILE is set", async () => {
  const path = join(secretDir, "custom-secrets.json");
  const store = defaultSecretStore({ CODEXBAR_SECRETS_FILE: path });
  expect(store).toBeInstanceOf(FileSecretStore);

  await store.set("cookie:claude:default", "sessionKey=abc");
  expect(existsSync(path)).toBe(true);
  const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
  expect(raw["cookie:claude:default"]).toBe("sessionKey=abc");
});

test("defaultSecretStore falls back to the keychain when no file override is set", () => {
  // Constructing the keychain store must not touch the native module (loading is lazy).
  const store = defaultSecretStore({});
  expect(store).toBeInstanceOf(KeytarSecretStore);
});

// ----- cookies -----

test("resolveCookieHeader returns the manual header from config", () => {
  const header = resolveCookieHeader({ provider: "claude", config: { id: "claude", cookieHeader: "sessionKey=xyz" } });
  expect(header).toBe("sessionKey=xyz");
});

test("resolveCookieHeader prefers the token account header", () => {
  const header = resolveCookieHeader({
    provider: "claude",
    config: { id: "claude", cookieHeader: "config-cookie" },
    account: { label: "work", cookieHeader: "account-cookie" },
  });
  expect(header).toBe("account-cookie");
});

test("resolveCookieHeader throws a typed unsupported error when no manual cookie is set", () => {
  expect(hasManualCookieHeader({ id: "claude" })).toBe(false);
  try {
    resolveCookieHeader({ provider: "claude", config: { id: "claude" } });
    throw new Error("expected throw");
  } catch (err) {
    expect(err).toBeInstanceOf(CLIError);
    expect((err as CLIError).provider).toBe("claude");
    expect((err as CLIError).message).toContain("not supported");
  }
});

// ----- Claude OAuth credential parsing -----

test("parseClaudeCredentials extracts the access token and metadata", () => {
  const creds = parseClaudeCredentials(readFileSync(join(FIXTURES, "claude-credentials.json"), "utf8"));
  expect(creds.accessToken).toBe("sk-ant-oat-fixture-access-token");
  expect(creds.scopes).toContain("user:profile");
  expect(creds.subscriptionType).toBe("max");
  expect(creds.rateLimitTier).toBe("default_claude_max_20x");
});

test("parseClaudeCredentials rejects an MCP-only payload", () => {
  const raw = readFileSync(join(FIXTURES, "claude-credentials-mcp-only.json"), "utf8");
  expect(isMcpOAuthOnlyPayload(JSON.parse(raw))).toBe(true);
  expect(() => parseClaudeCredentials(raw)).toThrow(CLIError);
});

test("parseClaudeCredentials rejects a missing access token", () => {
  expect(() => parseClaudeCredentials(JSON.stringify({ claudeAiOauth: { scopes: [] } }))).toThrow(CLIError);
});

test("validateClaudeUsageScope rejects inference-only tokens but allows empty scopes", () => {
  const inferenceOnly: ClaudeOAuthCredentials = {
    accessToken: "t",
    refreshToken: null,
    expiresAt: null,
    scopes: ["user:inference"],
    rateLimitTier: null,
    subscriptionType: null,
  };
  expect(() => validateClaudeUsageScope(inferenceOnly)).toThrow(CLIError);
  expect(() => validateClaudeUsageScope({ ...inferenceOnly, scopes: [] })).not.toThrow();
});

// ----- Claude window mapping -----

test("mapClaudeUsage maps five_hour→primary(300), seven_day→secondary(10080), sonnet/opus→tertiary/extra", () => {
  const usage = mapClaudeUsage(claudeUsageFixture, { subscriptionType: "max", rateLimitTier: "default_claude_max_20x", now: NOW });
  expect(usage.primary?.usedPercent).toBe(62);
  expect(usage.primary?.windowMinutes).toBe(300);
  expect(usage.primary?.isSyntheticPlaceholder).toBeUndefined();
  expect(usage.secondary?.usedPercent).toBe(50);
  expect(usage.secondary?.windowMinutes).toBe(10080);
  expect(usage.tertiary?.usedPercent).toBe(30); // sonnet
  expect(usage.extraRateWindows?.[0]?.id).toBe("seven_day_opus");
  expect(usage.extraRateWindows?.[0]?.window.usedPercent).toBe(20);
  expect(usage.identity?.loginMethod).toBe("Claude Max 20x");
});

test("mapClaudeUsage promotes seven_day into primary when five_hour is absent (Swift ClaudeUsageFetcher:1049-1053)", () => {
  const usage = mapClaudeUsage({ seven_day: { utilization: 40, resets_at: "2026-07-13T20:00:00Z" } }, { now: NOW });
  // No five_hour → seven_day is promoted into primary (weekly window), not a synthetic 0% placeholder.
  expect(usage.primary?.usedPercent).toBe(40);
  expect(usage.primary?.windowMinutes).toBe(7 * 24 * 60);
  expect(usage.primary?.isSyntheticPlaceholder).toBeUndefined();
  expect(usage.secondary?.usedPercent).toBe(40);
});

test("claudeOAuthLoginMethod prefers subscriptionType then rate_limit_tier with Max multiplier", () => {
  expect(claudeOAuthLoginMethod("pro", null)).toBe("Claude Pro");
  expect(claudeOAuthLoginMethod(null, "default_claude_max_5x")).toBe("Claude Max 5x");
  expect(claudeOAuthLoginMethod(null, "team")).toBe("Claude Team");
  expect(claudeOAuthLoginMethod(null, null)).toBeNull();
});

// ----- Codex mapping / auth -----

test("parseCodexCredentials reads the OAuth token block", () => {
  const creds = parseCodexCredentials(readFileSync(join(FIXTURES, "codex-auth.json"), "utf8"));
  expect(creds.accessToken).toBe("codex-fixture-access-token");
  expect(creds.accountId).toBe("account-fixture-123");
});

test("mapCodexUsage maps primary/secondary windows and prepaid credits", () => {
  const { usage, credits } = mapCodexUsage(codexUsageFixture, { now: NOW });
  expect(usage.primary?.usedPercent).toBe(15);
  expect(usage.primary?.windowMinutes).toBe(300);
  expect(usage.secondary?.usedPercent).toBe(5);
  expect(usage.secondary?.windowMinutes).toBe(10080);
  expect(credits?.remaining).toBe(150);
});

// ----- runUsageQuery: Claude via injected fetch (token account) -----

const claudeSingleConfig: CodexBarConfig = {
  version: 1,
  providers: [{ id: "claude", enabled: true, tokenAccounts: [{ label: "main", token: "sk-ant-oat-abc" }] }],
};

test("runUsageQuery(claude, oauth) builds a payload with usage + pace in exact key order", async () => {
  const { payloads, exitCode } = await runUsageQuery({
    ...baseOpts,
    selection: { kind: "single", id: "claude" },
    account: "main",
    fetch: claudeFetch(),
    config: claudeSingleConfig,
  });

  expect(exitCode).toBe(ExitCode.success);
  expect(payloads).toHaveLength(1);
  const payload = payloads[0]!;

  expect(Object.keys(payload)).toEqual([
    "provider",
    "account",
    "version",
    "source",
    "status",
    "usage",
    "credits",
    "antigravityPlanInfo",
    "openaiDashboard",
    "error",
    "pace",
  ]);
  expect(payload.provider).toBe("claude");
  expect(payload.account).toBe("main");
  expect(payload.source).toBe("oauth");
  expect(payload.error).toBeNull();
  expect(payload.antigravityPlanInfo).toBeNull();
  expect(payload.openaiDashboard).toBeNull();

  expect(payload.usage).not.toBeNull();
  // Swift order: identity, dataConfidence, then flattened identity fields via encodeIfPresent.
  // This fixture's OAuth identity has null email/org/loginMethod, so all three are omitted.
  expect(Object.keys(payload.usage!)).toEqual([
    "primary",
    "secondary",
    "tertiary",
    "extraRateWindows",
    "updatedAt",
    "identity",
    "dataConfidence",
  ]);
  expect(payload.usage!.primary!.usedPercent).toBe(62);
  expect(payload.usage!.primary!.resetsAt).toBe("2026-07-10T10:30:00Z"); // no fractional seconds
  expect(Object.keys(payload.usage!.primary!)).toEqual([
    "usedPercent",
    "windowMinutes",
    "resetsAt",
    "resetDescription",
  ]);

  // Pace assembled from weeklyPace: primary is +12% ⇒ "ahead"; secondary is on-track.
  expect(payload.pace).not.toBeNull();
  expect(Object.keys(payload.pace!.primary!)).toEqual([
    "stage",
    "deltaPercent",
    "expectedUsedPercent",
    "willLastToReset",
    "etaSeconds",
    "runOutProbability",
    "summary",
  ]);
  expect(payload.pace!.primary!.stage).toBe("ahead");
  expect(payload.pace!.primary!.deltaPercent).toBe(12);
  expect(payload.pace!.secondary!.stage).toBe("onTrack");
});

test("JSON pace.secondary.summary exactly equals the text weekly 'Pace:' line (Swift parity)", async () => {
  const { payloads } = await runUsageQuery({
    ...baseOpts,
    selection: { kind: "single", id: "claude" },
    account: "main",
    fetch: claudeFetch(),
    config: claudeSingleConfig,
  });
  const payload = payloads[0]!;

  // Both call sites share core/pace_report.ts, so the JSON summary and the text line must match.
  const jsonSummary = payload.pace!.secondary!.summary;
  const text = renderProviderText(payload, { useColor: false, resetStyle: "countdown", now: NOW });
  const paceLines = text.split("\n").filter((line) => line.startsWith("Pace: "));
  // The weekly window is the last rendered Pace line.
  const weeklyPaceLine = paceLines[paceLines.length - 1]!.slice("Pace: ".length);

  expect(jsonSummary).toBe("On pace | Expected 50% used | Lasts until reset");
  expect(weeklyPaceLine).toBe(jsonSummary);

  // etaSeconds is an integer or null (Swift `rounded()` parity).
  const eta = payload.pace!.secondary!.etaSeconds;
  expect(eta === null || Number.isInteger(eta)).toBe(true);
});

test("runUsageQuery default selection uses enabled config providers and reads the credentials file", async () => {
  const prev = process.env["CODEXBAR_CLAUDE_CREDENTIALS"];
  process.env["CODEXBAR_CLAUDE_CREDENTIALS"] = join(FIXTURES, "claude-credentials.json");
  try {
    const config: CodexBarConfig = {
      version: 1,
      providers: [
        { id: "claude", enabled: true },
        { id: "codex", enabled: false },
      ],
    };
    const { payloads, exitCode } = await runUsageQuery({
      ...baseOpts,
      selection: null,
      includeCredits: false,
      fetch: claudeFetch(),
      config,
    });
    expect(exitCode).toBe(ExitCode.success);
    expect(payloads).toHaveLength(1); // codex disabled, openrouter not default-enabled
    expect(payloads[0]!.provider).toBe("claude");
    expect(payloads[0]!.usage!.identity!.loginMethod).toBe("Claude Max 20x");
  } finally {
    if (prev === undefined) delete process.env["CODEXBAR_CLAUDE_CREDENTIALS"];
    else process.env["CODEXBAR_CLAUDE_CREDENTIALS"] = prev;
  }
});

test("runUsageQuery(claude --source cli) yields a clean unsupported error, exit 2", async () => {
  const { payloads, exitCode } = await runUsageQuery({
    ...baseOpts,
    source: "cli",
    selection: { kind: "single", id: "claude" },
    account: "main",
    fetch: claudeFetch(),
    config: claudeSingleConfig,
  });
  expect(exitCode).toBe(ExitCode.providerMissing);
  expect(payloads).toHaveLength(1);
  expect(payloads[0]!.usage).toBeNull();
  expect(payloads[0]!.error).not.toBeNull();
  expect(payloads[0]!.error!.kind).toBe("unsupported");
  expect(payloads[0]!.error!.message).toContain("cli");
});

test("runUsageQuery maps a provider timeout to exit 4", async () => {
  const timeoutFetch = (async () => {
    const e = new Error("The operation timed out.");
    e.name = "TimeoutError";
    throw e;
  }) as unknown as typeof fetch;

  const { payloads, exitCode } = await runUsageQuery({
    ...baseOpts,
    selection: { kind: "single", id: "claude" },
    account: "main",
    fetch: timeoutFetch,
    config: claudeSingleConfig,
  });
  expect(exitCode).toBe(ExitCode.timeout);
  expect(payloads[0]!.error!.kind).toBe("timeout");
});

test("runUsageQuery bounds a hung provider with the timeoutMs race (exit 4)", async () => {
  const hangFetch = (async () => new Promise<Response>(() => {})) as unknown as typeof fetch;
  const { exitCode } = await runUsageQuery({
    ...baseOpts,
    timeoutMs: 25,
    selection: { kind: "single", id: "claude" },
    account: "main",
    fetch: hangFetch,
    config: claudeSingleConfig,
  });
  expect(exitCode).toBe(ExitCode.timeout);
});

test("runUsageQuery(--all-accounts) fans out over config tokenAccounts", async () => {
  const config: CodexBarConfig = {
    version: 1,
    providers: [
      {
        id: "claude",
        enabled: true,
        tokenAccounts: [
          { label: "personal", token: "sk-ant-oat-personal" },
          { label: "work", token: "sk-ant-oat-work" },
        ],
      },
    ],
  };
  const { payloads, exitCode } = await runUsageQuery({
    ...baseOpts,
    selection: { kind: "single", id: "claude" },
    allAccounts: true,
    fetch: claudeFetch(),
    config,
  });
  expect(exitCode).toBe(ExitCode.success);
  expect(payloads.map((p) => p.account)).toEqual(["personal", "work"]);
  expect(payloads.every((p) => p.usage != null)).toBe(true);
});

test("runUsageQuery rejects account selection across multiple providers", async () => {
  await expect(
    runUsageQuery({
      ...baseOpts,
      selection: { kind: "all" },
      allAccounts: true,
      fetch: combinedFetch(),
      config: { version: 1, providers: [] },
    }),
  ).rejects.toThrow(CLIError);
});

test("runUsageQuery reports an unknown provider id as exit 2", async () => {
  const { payloads, exitCode } = await runUsageQuery({
    ...baseOpts,
    selection: { kind: "single", id: "grok" },
    fetch: claudeFetch(),
    config: { version: 1, providers: [] },
  });
  expect(exitCode).toBe(ExitCode.providerMissing);
  expect(payloads).toHaveLength(1);
  expect(payloads[0]!.provider).toBe("grok");
  expect(payloads[0]!.error!.kind).toBe("providerMissing");
});

test("runUsageQuery(openrouter) reports credits balance and key-limit meter", async () => {
  const config: CodexBarConfig = {
    version: 1,
    providers: [{ id: "openrouter", enabled: true, apiKey: "sk-or-test" }],
  };
  const { payloads, exitCode } = await runUsageQuery({
    ...baseOpts,
    source: "api",
    selection: { kind: "single", id: "or" }, // alias resolves to openrouter
    fetch: openRouterFetch(),
    config,
  });
  expect(exitCode).toBe(ExitCode.success);
  const payload = payloads[0]!;
  expect(payload.provider).toBe("openrouter");
  expect(payload.source).toBe("api");
  expect(payload.credits!.remaining).toBe(57.5); // 100 - 42.5
  expect(payload.usage!.identity!.loginMethod).toBe("Balance: $57.50");
  expect(payload.usage!.primary!.usedPercent).toBe(25); // 50 / 200
});

test("runUsageQuery(codex, oauth) maps windows and credits", async () => {
  const config: CodexBarConfig = {
    version: 1,
    providers: [{ id: "codex", enabled: true, tokenAccounts: [{ label: "main", token: "codex-access" }] }],
  };
  const { payloads, exitCode } = await runUsageQuery({
    ...baseOpts,
    selection: { kind: "single", id: "codex" },
    account: "main",
    fetch: codexFetch(),
    config,
  });
  expect(exitCode).toBe(ExitCode.success);
  const payload = payloads[0]!;
  expect(payload.usage!.primary!.usedPercent).toBe(15);
  expect(payload.usage!.primary!.windowMinutes).toBe(300);
  expect(payload.usage!.secondary!.usedPercent).toBe(5);
  expect(payload.credits!.remaining).toBe(150);
});

test("runUsageQuery(both) fans out over the primary providers (claude + codex)", async () => {
  const prevClaude = process.env["CODEXBAR_CLAUDE_CREDENTIALS"];
  const prevCodex = process.env["CODEXBAR_CODEX_AUTH"];
  process.env["CODEXBAR_CLAUDE_CREDENTIALS"] = join(FIXTURES, "claude-credentials.json");
  process.env["CODEXBAR_CODEX_AUTH"] = join(FIXTURES, "codex-auth.json");
  try {
    const { payloads, exitCode } = await runUsageQuery({
      ...baseOpts,
      selection: { kind: "both" },
      fetch: combinedFetch(),
      config: { version: 1, providers: [] },
    });
    expect(exitCode).toBe(ExitCode.success);
    expect(payloads.map((p) => p.provider).sort()).toEqual(["claude", "codex"]);
    expect(payloads.every((p) => p.usage != null && p.error == null)).toBe(true);
  } finally {
    if (prevClaude === undefined) delete process.env["CODEXBAR_CLAUDE_CREDENTIALS"];
    else process.env["CODEXBAR_CLAUDE_CREDENTIALS"] = prevClaude;
    if (prevCodex === undefined) delete process.env["CODEXBAR_CODEX_AUTH"];
    else process.env["CODEXBAR_CODEX_AUTH"] = prevCodex;
  }
});

test("runUsageQuery(all) fans out over every registered provider", async () => {
  const prevClaude = process.env["CODEXBAR_CLAUDE_CREDENTIALS"];
  const prevCodex = process.env["CODEXBAR_CODEX_AUTH"];
  process.env["CODEXBAR_CLAUDE_CREDENTIALS"] = join(FIXTURES, "claude-credentials.json");
  process.env["CODEXBAR_CODEX_AUTH"] = join(FIXTURES, "codex-auth.json");
  try {
    const config: CodexBarConfig = {
      version: 1,
      providers: [{ id: "openrouter", apiKey: "sk-or-test" }],
    };
    const { payloads, exitCode } = await runUsageQuery({
      ...baseOpts,
      source: "auto",
      selection: { kind: "all" },
      fetch: combinedFetch(),
      config,
    });
    expect(exitCode).toBe(ExitCode.success);
    expect(payloads.map((p) => p.provider).sort()).toEqual(["claude", "codex", "openrouter"]);
  } finally {
    if (prevClaude === undefined) delete process.env["CODEXBAR_CLAUDE_CREDENTIALS"];
    else process.env["CODEXBAR_CLAUDE_CREDENTIALS"] = prevClaude;
    if (prevCodex === undefined) delete process.env["CODEXBAR_CODEX_AUTH"];
    else process.env["CODEXBAR_CODEX_AUTH"] = prevCodex;
  }
});

test("the registry exposes the three ported providers and resolves aliases", () => {
  expect(defaultRegistry.all().map((d) => d.id)).toEqual(["claude", "codex", "openrouter"]);
  expect(defaultRegistry.primaries().map((d) => d.id)).toEqual(["claude", "codex"]);
  expect(defaultRegistry.resolve("or")?.id).toBe("openrouter");
  expect(defaultRegistry.resolve("nope")).toBeUndefined();
});


// ----- Claude OAuth window promotion edge cases (Swift ClaudeUsageFetcher.swift:1049-1053) -----

test("mapClaudeUsage falls back to a synthetic 0% session only when no windows exist", () => {
  const snapshot = mapClaudeUsage({}, { now: NOW });
  expect(snapshot.primary?.usedPercent).toBe(0);
  expect(snapshot.primary?.isSyntheticPlaceholder).toBe(true);
});

test("mapClaudeUsage keeps five_hour as primary when present", () => {
  const response: OAuthUsageResponse = {
    five_hour: { utilization: 25, resets_at: "2026-07-10T14:00:00Z" },
    seven_day: { utilization: 42, resets_at: "2026-07-16T08:00:00Z" },
  };
  const snapshot = mapClaudeUsage(response, { now: NOW });
  expect(snapshot.primary?.usedPercent).toBe(25);
  expect(snapshot.primary?.windowMinutes).toBe(300);
  expect(snapshot.secondary?.usedPercent).toBe(42);
});
