import { describe, expect, test } from "bun:test";
import { defaultOutputPrefs, ExitCode } from "../src/cli/io.ts";
import type { ProviderDescriptor, ProviderFetchContext, ProviderFetchResult } from "../src/core/contracts.ts";
import type { ProviderPayload } from "../src/core/payloads.ts";
import type { UsageSnapshot } from "../src/core/models.ts";
import { ProviderRegistry } from "../src/providers/registry.ts";
import { runUsageQuery } from "../src/providers/query.ts";
import { command as usageCommand } from "../src/commands/usage.ts";
import { stringifyJSON } from "../src/cli/json.ts";

const NOW = new Date("2026-07-10T12:00:00.000Z");

function mockSnapshot(): UsageSnapshot {
  return {
    primary: {
      usedPercent: 25,
      windowMinutes: 300,
      resetsAt: new Date("2026-07-10T14:00:00Z"),
      resetDescription: null,
    },
    secondary: null,
    tertiary: null,
    // Deliberately carries milliseconds to prove the serializer strips them (Swift iso8601 parity).
    updatedAt: new Date("2026-07-10T12:00:00.500Z"),
    identity: { providerID: "mock", accountEmail: "mock@example.com", accountOrganization: null, loginMethod: "Mock Plan" },
    dataConfidence: "exact",
  };
}

function mockDescriptor(id: string): ProviderDescriptor {
  return {
    id,
    displayName: `Mock ${id}`,
    cliNames: [id],
    isPrimaryProvider: true,
    defaultEnabled: true,
    statusPageURL: null,
    supportedSources: ["auto"],
    supportsTokenCost: false,
    async fetch(_ctx: ProviderFetchContext): Promise<ProviderFetchResult> {
      return { usage: mockSnapshot(), credits: null, resolvedSource: "mock-source", version: null };
    },
  };
}

/** Mirrors the emission rule in `commands/usage.ts`: ALWAYS a top-level array (Swift binary parity). */
function serializeUsageJSON(payloads: ProviderPayload[], pretty: boolean): string {
  return stringifyJSON(payloads, pretty);
}

describe("runUsageQuery payload shape (mock provider)", () => {
  test("single provider → one payload with the CLIPayloads key order", async () => {
    const registry = new ProviderRegistry([mockDescriptor("mock")]);
    const { payloads, exitCode } = await runUsageQuery({
      selection: { kind: "single", id: "mock" },
      source: "auto",
      includeStatus: false,
      includeCredits: true,
      timeoutMs: 5000,
      now: NOW,
      config: null,
      registry,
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
    expect(payload.provider).toBe("mock");
    expect(payload.source).toBe("mock-source");
    expect(payload.error).toBeNull();
    expect(payload.antigravityPlanInfo).toBeNull();
    expect(payload.openaiDashboard).toBeNull();

    // Dates serialize to ISO-8601 UTC with milliseconds stripped.
    expect(payload.usage?.updatedAt).toBe("2026-07-10T12:00:00Z");
    expect(payload.usage?.primary?.resetsAt).toBe("2026-07-10T14:00:00Z");
    // Swift encode order (UsageFetcher.swift): identity, dataConfidence, then the flattened
    // identity fields via encodeIfPresent (nil omitted). The mock's accountOrganization is null →
    // omitted; accountEmail + loginMethod are present.
    expect(Object.keys(payload.usage!)).toEqual([
      "primary",
      "secondary",
      "tertiary",
      "updatedAt",
      "identity",
      "dataConfidence",
      "accountEmail",
      "loginMethod",
    ]);
  });

  test("multiple providers → an array of payloads", async () => {
    const registry = new ProviderRegistry([mockDescriptor("mockA"), mockDescriptor("mockB")]);
    const { payloads } = await runUsageQuery({
      selection: { kind: "all" },
      source: "auto",
      includeStatus: false,
      includeCredits: true,
      timeoutMs: 5000,
      now: NOW,
      config: null,
      registry,
    });
    expect(payloads.map((p) => p.provider)).toEqual(["mockA", "mockB"]);
  });

  test("unknown provider → exit 2 and a single error payload", async () => {
    const { payloads, exitCode } = await runUsageQuery({
      selection: { kind: "single", id: "definitely-not-real" },
      source: "auto",
      includeStatus: false,
      includeCredits: true,
      timeoutMs: 5000,
      now: NOW,
      config: null,
    });
    expect(exitCode).toBe(ExitCode.providerMissing);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]!.error?.kind).toBe("providerMissing");
  });
});

describe("usage JSON emission", () => {
  test("always emits a top-level array (Swift binary parity)", () => {
    const one: ProviderPayload = {
      provider: "a",
      account: null,
      version: null,
      source: "auto",
      status: null,
      usage: null,
      credits: null,
      antigravityPlanInfo: null,
      openaiDashboard: null,
      error: null,
      pace: null,
    };
    const two: ProviderPayload = { ...one, provider: "b" };

    const single = JSON.parse(serializeUsageJSON([one], false));
    expect(Array.isArray(single)).toBe(true);
    expect(single).toHaveLength(1);
    expect(single[0].provider).toBe("a");

    const many = JSON.parse(serializeUsageJSON([one, two], false));
    expect(Array.isArray(many)).toBe(true);
    expect(many).toHaveLength(2);

    // pretty adds indentation.
    expect(serializeUsageJSON([one], true)).toContain("\n  ");
  });

  test("usage command emits a JSON array + exit 2 for an unknown provider", async () => {
    const chunks: string[] = [];
    const original = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string): boolean => {
      chunks.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    let code: ExitCode;
    try {
      code = await usageCommand.run(["--provider", "definitely-not-real", "--format", "json"], defaultOutputPrefs());
    } finally {
      process.stdout.write = original;
    }

    expect(code).toBe(ExitCode.providerMissing);
    const parsed = JSON.parse(chunks.join("").trim());
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].provider).toBe("definitely-not-real");
    expect(parsed[0].error?.kind).toBe("providerMissing");
  });
});

describe("stringifyJSON (Swift .sortedKeys parity)", () => {
  test("pretty sorts object keys recursively; compact preserves insertion order", () => {
    const value = { b: 1, a: { d: 2, c: 3 } };
    const pretty = stringifyJSON(value, true);
    expect(pretty.indexOf('"a"')).toBeLessThan(pretty.indexOf('"b"'));
    expect(pretty.indexOf('"c"')).toBeLessThan(pretty.indexOf('"d"'));
    expect(stringifyJSON(value, false)).toBe('{"b":1,"a":{"d":2,"c":3}}');
  });
});
