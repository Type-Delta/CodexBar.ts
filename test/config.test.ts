import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultOutputPrefs, ExitCode, type OutputPrefs } from "../src/cli/io.ts";
import { command as configCmd } from "../src/commands/config.ts";
import { command as cacheCmd } from "../src/commands/cache.ts";
import { command as diagnoseCmd } from "../src/commands/diagnose.ts";
import { FileSecretStore } from "../src/providers/secrets.ts";
import { costCacheDir, secretsPath } from "../src/config/store.ts";

// ---- env + I/O harness ---------------------------------------------------

const savedEnv: Record<string, string | undefined> = {};
const tempDirs: string[] = [];
let configPath = "";

function setEnv(key: string, value: string | undefined): void {
  if (!(key in savedEnv)) savedEnv[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

beforeEach(() => {
  const base = mkdtempSync(join(tmpdir(), "codexbar-config-"));
  tempDirs.push(base);
  configPath = join(base, "config.json");
  const cacheHome = join(base, "cache");
  setEnv("CODEXBAR_CONFIG", configPath);
  // Isolate the cache dir on both Windows (LOCALAPPDATA) and POSIX (XDG_CACHE_HOME).
  setEnv("LOCALAPPDATA", cacheHome);
  setEnv("XDG_CACHE_HOME", cacheHome);
  // Force the file-backed secret store (bypassing the system keychain) at the isolated path so
  // `cache clear` operates on a real, disposable file rather than the developer's keychain.
  setEnv("CODEXBAR_SECRETS_FILE", secretsPath());
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const key of Object.keys(savedEnv)) delete savedEnv[key];
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Captured {
  out: string;
  err: string;
  code: ExitCode;
}

async function capture(fn: () => Promise<ExitCode>): Promise<Captured> {
  const origOut = process.stdout.write.bind(process.stdout);
  const origErr = process.stderr.write.bind(process.stderr);
  let out = "";
  let err = "";
  (process.stdout.write as unknown) = (chunk: unknown): boolean => {
    out += String(chunk);
    return true;
  };
  (process.stderr.write as unknown) = (chunk: unknown): boolean => {
    err += String(chunk);
    return true;
  };
  try {
    const code = await fn();
    return { out, err, code };
  } finally {
    (process.stdout.write as unknown) = origOut;
    (process.stderr.write as unknown) = origErr;
  }
}

function prefs(overrides: Partial<OutputPrefs> = {}): OutputPrefs {
  return { ...defaultOutputPrefs(), ...overrides };
}

// ---- config enable → providers round-trip --------------------------------

test("config enable then providers shows the provider enabled (known provider)", async () => {
  const enable = await capture(() => configCmd.run(["enable", "--provider", "claude"], prefs()));
  expect(enable.code).toBe(ExitCode.success);

  const list = await capture(() => configCmd.run(["providers", "--format", "json"], prefs()));
  expect(list.code).toBe(ExitCode.success);
  const results = JSON.parse(list.out) as Array<{ provider: string; enabled: boolean; displayName: string }>;
  const claude = results.find((r) => r.provider === "claude");
  expect(claude).toBeDefined();
  expect(claude!.enabled).toBe(true);
  expect(claude!.displayName).toBe("Claude");
});

test("config enable accepts an arbitrary (unported) provider id and round-trips it", async () => {
  const enable = await capture(() => configCmd.run(["enable", "--provider", "grok"], prefs()));
  expect(enable.code).toBe(ExitCode.success);

  const list = await capture(() => configCmd.run(["providers", "--format", "json"], prefs()));
  const results = JSON.parse(list.out) as Array<{ provider: string; enabled: boolean }>;
  const grok = results.find((r) => r.provider === "grok");
  expect(grok).toBeDefined();
  expect(grok!.enabled).toBe(true);
});

test("config disable flips a previously-enabled provider", async () => {
  await capture(() => configCmd.run(["enable", "--provider", "claude"], prefs()));
  const disable = await capture(() => configCmd.run(["disable", "--provider", "claude"], prefs()));
  expect(disable.code).toBe(ExitCode.success);

  const list = await capture(() => configCmd.run(["providers", "--format", "json"], prefs()));
  const results = JSON.parse(list.out) as Array<{ provider: string; enabled: boolean }>;
  expect(results.find((r) => r.provider === "claude")!.enabled).toBe(false);
});

test("config enable with no provider fails with a message", async () => {
  const result = await capture(() => configCmd.run(["enable"], prefs()));
  expect(result.code).toBe(ExitCode.failure);
  expect(result.err).toContain("Unknown or missing provider");
});

// ---- config validate -----------------------------------------------------

test("config validate reports OK for an empty config (exit 0)", async () => {
  const result = await capture(() => configCmd.run(["validate"], prefs()));
  expect(result.code).toBe(ExitCode.success);
  expect(result.out).toContain("Config: OK");
});

test("config validate: warnings keep exit 0", async () => {
  // claude does not support the api source → apiKey is unused (warning, not error).
  writeFileSync(configPath, JSON.stringify({ version: 1, providers: [{ id: "claude", apiKey: "x" }] }));
  const result = await capture(() => configCmd.run(["validate", "--format", "json"], prefs()));
  expect(result.code).toBe(ExitCode.success);
  const issues = JSON.parse(result.out) as Array<{ code: string; severity: string }>;
  expect(issues.some((i) => i.code === "api_key_unused" && i.severity === "warning")).toBe(true);
  expect(issues.some((i) => i.severity === "error")).toBe(false);
});

test("config validate: errors force a non-zero exit", async () => {
  // claude does not support --source cli → unsupported_source error.
  writeFileSync(configPath, JSON.stringify({ version: 1, providers: [{ id: "claude", source: "cli" }] }));
  const result = await capture(() => configCmd.run(["validate", "--format", "json"], prefs()));
  expect(result.code).toBe(ExitCode.failure);
  const issues = JSON.parse(result.out) as Array<{ code: string; severity: string }>;
  expect(issues.some((i) => i.code === "unsupported_source" && i.severity === "error")).toBe(true);
});

test("config validate: version mismatch is an error (raw version is not normalized away)", async () => {
  writeFileSync(configPath, JSON.stringify({ version: 99, providers: [] }));
  const result = await capture(() => configCmd.run(["validate", "--format", "json"], prefs()));
  expect(result.code).toBe(ExitCode.failure);
  const issues = JSON.parse(result.out) as Array<{ code: string }>;
  expect(issues.some((i) => i.code === "version_mismatch")).toBe(true);
});

test("config validate: corrupt JSON exits non-zero", async () => {
  writeFileSync(configPath, "{ this is not json ");
  const result = await capture(() => configCmd.run(["validate"], prefs()));
  expect(result.code).toBe(ExitCode.failure);
});

// ---- config dump ---------------------------------------------------------

test("config dump preserves unknown provider fields round-trip", async () => {
  writeFileSync(
    configPath,
    JSON.stringify({ version: 1, providers: [{ id: "claude", enabled: true, region: "eu-west", quotaWarnings: [1, 2] }] }),
  );
  const result = await capture(() => configCmd.run(["dump"], prefs()));
  expect(result.code).toBe(ExitCode.success);
  const dumped = JSON.parse(result.out) as { version: number; providers: Array<Record<string, unknown>> };
  expect(dumped.version).toBe(1);
  const claude = dumped.providers.find((p) => p["id"] === "claude")!;
  expect(claude["region"]).toBe("eu-west");
  expect(claude["quotaWarnings"]).toEqual([1, 2]);
});

// ---- config set-api-key --------------------------------------------------

test("config set-api-key writes the key and enables the provider", async () => {
  const result = await capture(() =>
    configCmd.run(["set-api-key", "--provider", "openrouter", "--api-key", "sk-or-TESTKEY"], prefs()),
  );
  expect(result.code).toBe(ExitCode.success);
  const written = JSON.parse(readFileSync(configPath, "utf8")) as {
    providers: Array<{ id: string; apiKey?: string; enabled?: boolean }>;
  };
  const or = written.providers.find((p) => p.id === "openrouter")!;
  expect(or.apiKey).toBe("sk-or-TESTKEY");
  expect(or.enabled).toBe(true);
});

test("config set-api-key rejects providers that do not support api keys", async () => {
  const result = await capture(() =>
    configCmd.run(["set-api-key", "--provider", "claude", "--api-key", "x"], prefs()),
  );
  expect(result.code).toBe(ExitCode.failure);
  expect(result.err).toContain("does not support config API keys");
});

// ---- cache clear flag-combo validation -----------------------------------

test("cache clear --provider x --cost is an invalid combo → failure", async () => {
  const result = await capture(() => cacheCmd.run(["clear", "--provider", "x", "--cost"], prefs()));
  expect(result.code).toBe(ExitCode.failure);
  expect(result.err).toContain("--provider only scopes cookie caches");
});

test("cache clear --provider x --all is also an invalid combo → failure", async () => {
  const result = await capture(() => cacheCmd.run(["clear", "--provider", "claude", "--all"], prefs()));
  expect(result.code).toBe(ExitCode.failure);
  expect(result.err).toContain("--provider only scopes cookie caches");
});

test("cache clear with no target flags → failure", async () => {
  const result = await capture(() => cacheCmd.run(["clear"], prefs()));
  expect(result.code).toBe(ExitCode.failure);
  expect(result.err).toContain("Specify --cookies, --cost, or --all");
});

test("cache clear --cookies --provider <unknown> → failure", async () => {
  const result = await capture(() => cacheCmd.run(["clear", "--cookies", "--provider", "nope"], prefs()));
  expect(result.code).toBe(ExitCode.failure);
  expect(result.err).toContain("Unknown provider: nope");
});

test("cache clear --cookies removes seeded cookie secrets via SecretStore.delete", async () => {
  // Seed the file-backed secret store (path derives from the isolated cache env set in beforeEach).
  const store = new FileSecretStore(secretsPath());
  await store.set("cookie:claude:default", "SEEDED");
  await store.set("cookie:codex:default", "SEEDED");
  await store.set("apiKey:openrouter", "keep-me");

  const result = await capture(() => cacheCmd.run(["clear", "--cookies", "--format", "json"], prefs()));
  expect(result.code).toBe(ExitCode.success);
  const results = JSON.parse(result.out) as Array<{ cache: string; cleared: number }>;
  expect(results[0]!.cache).toBe("cookies");
  expect(results[0]!.cleared).toBe(2);
  // Non-cookie secret is retained.
  expect(await store.get("apiKey:openrouter")).toBe("keep-me");
  expect(await store.get("cookie:claude:default")).toBeNull();
});

test("cache clear --cost removes the cost cache directory", async () => {
  const dir = costCacheDir();
  // Create the cost cache dir with a file inside.
  const { mkdirSync } = await import("node:fs");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "scan.json"), "{}");

  const result = await capture(() => cacheCmd.run(["clear", "--cost", "--format", "json"], prefs()));
  expect(result.code).toBe(ExitCode.success);
  const results = JSON.parse(result.out) as Array<{ cache: string; cleared: number }>;
  expect(results.find((r) => r.cache === "cost")!.cleared).toBe(1);
  const { existsSync } = await import("node:fs");
  expect(existsSync(dir)).toBe(false);
});

// ---- diagnose redaction --------------------------------------------------

const CLAUDE_SECRET = "sk-ant-oat01-SUPERSECRETVALUE-DEADBEEF";
const COOKIE_SECRET = "COOKIESECRET123";

test("diagnose never emits secret values but reports presence booleans", async () => {
  writeFileSync(
    configPath,
    JSON.stringify({
      version: 1,
      providers: [
        { id: "openrouter", enabled: true, apiKey: CLAUDE_SECRET },
        { id: "claude", enabled: true, cookieHeader: `sessionKey=${COOKIE_SECRET}` },
      ],
    }),
  );

  const result = await capture(() => diagnoseCmd.run([], prefs()));
  expect(result.code).toBe(ExitCode.success);

  // Grep clean: no fixture secret value appears anywhere in the output.
  expect(result.out).not.toContain("SUPERSECRETVALUE");
  expect(result.out).not.toContain(COOKIE_SECRET);

  const report = JSON.parse(result.out) as {
    bunVersion: string;
    configPath: string;
    providers: Array<{ provider: string; secrets: { apiKey: boolean; cookieHeader: boolean } }>;
  };
  expect(typeof report.bunVersion).toBe("string");
  expect(report.configPath).toBe(configPath);
  const or = report.providers.find((p) => p.provider === "openrouter")!;
  expect(or.secrets.apiKey).toBe(true);
  const claude = report.providers.find((p) => p.provider === "claude")!;
  expect(claude.secrets.cookieHeader).toBe(true);
});

test("diagnose rejects an explicit --format text", async () => {
  const result = await capture(() => diagnoseCmd.run(["--format", "text"], prefs()));
  expect(result.code).toBe(ExitCode.failure);
  expect(result.err).toContain("only JSON format is supported");
});
