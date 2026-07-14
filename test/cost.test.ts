import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanClaude, scanCodex } from "../src/cost/scanner.ts";
import { buildCostPayload, loadCostSnapshot, resolveCostProviders, runCostQuery, tokenSnapshot } from "../src/cost/query.ts";
import { claudeCostUSD, codexCostUSD, normalizeClaudeModel, normalizeCodexModel } from "../src/cost/pricing.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "jsonl");
// Fixed clock aligned with the static fixture timestamps.
const NOW = new Date("2025-07-10T12:00:00.000Z");

// ----- dedup: duplicate streaming chunks counted once -----

test("claude dedup: duplicate message.id+requestId chunks are counted once (last wins)", () => {
  const report = scanClaude({ roots: [join(FIXTURES, "claude-dedup")], now: NOW, historyDays: 30 });
  // msg_1 has two chunks (output 50 then 120) → keep the last (120). msg_2 is distinct.
  // Deduped: input 100+200=300, output 120+80=200, total 500. Naive sum would be 400/250/650.
  expect(report.summary).not.toBeNull();
  expect(report.summary!.totalInputTokens).toBe(300);
  expect(report.summary!.totalOutputTokens).toBe(200);
  expect(report.summary!.totalTokens).toBe(500);
  // Both surviving rows land on the same local day.
  expect(report.data.length).toBe(1);
});

// ----- --days boundary filter across a month boundary -----

test("claude --days window filters entries across a month boundary", () => {
  const roots = [join(FIXTURES, "claude-boundary")];
  // Entries: 2025-07-05 (1000), 2025-06-25 (2000), 2025-05-15 (4000). now = 2025-07-10.
  const days30 = scanClaude({ roots, now: NOW, historyDays: 30 });
  expect(days30.data.length).toBe(2); // 07-05 and 06-25; 05-15 excluded
  expect(days30.summary!.totalTokens).toBe(3000);

  const days90 = scanClaude({ roots, now: NOW, historyDays: 90 });
  expect(days90.data.length).toBe(3); // 05-15 now included
  expect(days90.summary!.totalTokens).toBe(7000);

  const days1 = scanClaude({ roots, now: NOW, historyDays: 1 });
  expect(days1.data.length).toBe(0); // nothing on 2025-07-10 itself
});

// ----- Codex token counts + project breakdown -----

test("codex scanner sums last_token_usage deltas and builds a project breakdown", () => {
  const { report, projects } = scanCodex({ roots: [join(FIXTURES, "codex")], now: NOW, historyDays: 30 });
  expect(report.summary).not.toBeNull();
  // input 1000+500=1500, cached 200+100=300, output 300+150=450; total = input + output = 1950.
  expect(report.summary!.totalInputTokens).toBe(1500);
  expect(report.summary!.totalOutputTokens).toBe(450);
  expect(report.summary!.cacheReadTokens).toBe(300);
  expect(report.summary!.totalTokens).toBe(1950);
  expect(report.data.length).toBe(1);

  expect(projects.length).toBe(1);
  expect(projects[0]!.name).toBe("proj-x");
  expect(projects[0]!.path).toBe("/home/user/proj-x");
  expect(projects[0]!.sources.length).toBe(1);
});

// ----- CostPayload key parity with docs/cli.md -----

test("claude cost payload has exactly the documented top-level and daily keys", () => {
  const report = scanClaude({ roots: [join(FIXTURES, "claude-dedup")], now: NOW, historyDays: 30 });
  const snapshot = tokenSnapshot(report, NOW, 30, []);
  const payload = buildCostPayload("claude", snapshot);

  expect(Object.keys(payload).sort()).toEqual(
    ["daily", "last30DaysCostUSD", "last30DaysTokens", "provider", "sessionCostUSD", "sessionTokens", "source", "totals", "updatedAt"].sort(),
  );
  expect(payload).not.toHaveProperty("projects"); // Claude never emits projects
  expect(payload.source).toBe("local");
  expect(payload.updatedAt).toBe("2025-07-10T12:00:00Z"); // ISO-8601, fraction stripped

  const daily = payload.daily[0]!;
  expect(Object.keys(daily).sort()).toEqual(
    ["cacheCreationTokens", "cacheReadTokens", "date", "inputTokens", "modelBreakdowns", "modelsUsed", "outputTokens", "totalCost", "totalTokens"].sort(),
  );
  const breakdown = daily.modelBreakdowns![0]!;
  expect(breakdown.modelName).toBe("claude-sonnet-4-5");
  expect(typeof breakdown.cost).toBe("number");

  // totals mirror the documented keys.
  expect(payload.totals).not.toBeNull();
  expect(payload.totals!.totalTokens).toBe(500);
});

test("codex cost payload includes a projects array", () => {
  const { report, projects } = scanCodex({ roots: [join(FIXTURES, "codex")], now: NOW, historyDays: 30 });
  const snapshot = tokenSnapshot(report, NOW, 30, projects);
  const payload = buildCostPayload("codex", snapshot);
  expect(payload).toHaveProperty("projects");
  expect(payload.projects!.length).toBe(1);
  expect(payload.projects![0]!.name).toBe("proj-x");
});

// ----- pricing sanity -----

test("pricing normalizes model ids and prices known models", () => {
  expect(normalizeClaudeModel("claude-sonnet-4-5-20250929")).toBe("claude-sonnet-4-5");
  expect(normalizeClaudeModel("claude-fable-5")).toBe("claude-fable-5");
  expect(normalizeCodexModel("openai/gpt-5")).toBe("gpt-5");
  expect(codexCostUSD("unknown-model", 100, 0, 100)).toBeNull();
  // gpt-5: 1200 non-cached input @1.25e-6 + 300 cached @1.25e-7 + 450 output @1e-5.
  const codex = codexCostUSD("gpt-5", 1500, 300, 450);
  expect(codex).toBeCloseTo(1200 * 1.25e-6 + 300 * 1.25e-7 + 450 * 1e-5, 12);
  // claude sonnet-4-5 below the 200k threshold uses standard rates.
  const claude = claudeCostUSD("claude-sonnet-4-5", 300, 0, 0, 200);
  expect(claude).toBeCloseTo(300 * 3e-6 + 200 * 1.5e-5, 12);
});

test("resolveCostProviders filters to claude/codex", () => {
  expect(resolveCostProviders(null)).toEqual(["claude", "codex"]);
  expect(resolveCostProviders({ kind: "both" })).toEqual(["claude", "codex"]);
  expect(resolveCostProviders({ kind: "single", id: "claude" })).toEqual(["claude"]);
  expect(resolveCostProviders({ kind: "single", id: "openrouter" })).toEqual([]);
});

// ----- end-to-end runCostQuery with cache round-trip -----

const tempDirs: string[] = [];
const savedEnv: Record<string, string | undefined> = {};

function setEnv(key: string, value: string | undefined): void {
  if (!(key in savedEnv)) savedEnv[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const key of Object.keys(savedEnv)) delete savedEnv[key];
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("runCostQuery scans env-configured roots and reuses the cache", async () => {
  const base = mkdtempSync(join(tmpdir(), "codexbar-cost-"));
  tempDirs.push(base);
  const projectsRoot = join(base, "claude", "projects");
  const sessionDir = join(projectsRoot, "proj");
  mkdirSync(sessionDir, { recursive: true });

  const iso = (d: Date): string => d.toISOString();
  const today = new Date();
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
  const line = (id: string, ts: Date, out: number): string =>
    JSON.stringify({
      type: "assistant",
      timestamp: iso(ts),
      requestId: `req_${id}`,
      message: { id: `msg_${id}`, model: "claude-sonnet-4-5", usage: { input_tokens: 100, output_tokens: out, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
    });
  writeFileSync(join(sessionDir, "s.jsonl"), `${line("1", yesterday, 40)}\n${line("2", today, 60)}\n`);

  const cacheHome = join(base, "cache");
  setEnv("CLAUDE_CONFIG_DIR", projectsRoot);
  setEnv("XDG_CACHE_HOME", cacheHome); // POSIX cost cache dir
  setEnv("LOCALAPPDATA", cacheHome); // Windows cost cache dir
  setEnv("CODEX_HOME", join(base, "no-codex")); // isolate from any real ~/.codex

  const fresh = await runCostQuery({ selection: { kind: "single", id: "claude" }, days: 30, refresh: true, groupBy: "provider" });
  expect(fresh.length).toBe(1);
  const payload = fresh[0]!;
  expect(payload.provider).toBe("claude");
  expect(payload.source).toBe("local");
  expect(payload.last30DaysTokens).toBe(300); // (100+40) + (100+60)
  expect(payload.sessionTokens).toBe(160); // today's entry

  // Second call without refresh should return an identical result from the scan cache.
  const cached = await runCostQuery({ selection: { kind: "single", id: "claude" }, days: 30, refresh: false, groupBy: "provider" });
  expect(cached).toEqual(fresh);
});

test("loadCostSnapshot returns empty-but-valid snapshot when roots are missing", () => {
  const base = mkdtempSync(join(tmpdir(), "codexbar-empty-"));
  tempDirs.push(base);
  const snapshot = loadCostSnapshot("claude", {
    historyDays: 30,
    refresh: true,
    env: { CLAUDE_CONFIG_DIR: join(base, "does", "not", "exist") },
    home: base,
    cacheDirPath: join(base, "cache"),
  });
  expect(snapshot.daily.length).toBe(0);
  expect(snapshot.last30DaysTokens).toBeNull();
  expect(snapshot.sessionTokens).toBeNull();
});
