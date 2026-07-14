import { describe, expect, test } from "bun:test";
import type { ProviderPayload } from "../src/core/payloads.ts";
import { renderProviderText } from "../src/commands/render/text.ts";
import { buildCard, renderBrief, renderCards, terminalColumnCount } from "../src/commands/render/cards.ts";

const NOW = new Date("2026-07-10T12:00:00.000Z");

/** Claude with a 5h session (60% left) + weekly (80% left), identity + plan. */
function claudePayload(): ProviderPayload {
  return {
    provider: "claude",
    account: null,
    version: "1.2.3",
    source: "oauth",
    status: null,
    usage: {
      primary: { usedPercent: 40, windowMinutes: 300, resetsAt: "2026-07-10T14:00:00Z", resetDescription: null },
      secondary: { usedPercent: 20, windowMinutes: 10080, resetsAt: "2026-07-15T12:00:00Z", resetDescription: null },
      tertiary: null,
      updatedAt: "2026-07-10T12:00:00Z",
      identity: {
        providerID: "claude",
        accountEmail: "user@example.com",
        accountOrganization: null,
        loginMethod: "Claude Max 5x",
      },
      dataConfidence: "exact",
    },
    credits: null,
    antigravityPlanInfo: null,
    openaiDashboard: null,
    error: null,
    pace: null,
  };
}

function codexPayload(): ProviderPayload {
  return {
    provider: "codex",
    account: null,
    version: null,
    source: "oauth",
    status: null,
    usage: {
      primary: { usedPercent: 10, windowMinutes: 300, resetsAt: "2026-07-10T13:00:00Z", resetDescription: null },
      secondary: { usedPercent: 50, windowMinutes: 10080, resetsAt: "2026-07-13T12:00:00Z", resetDescription: null },
      tertiary: { usedPercent: 5, windowMinutes: 10080, resetsAt: "2026-07-13T12:00:00Z", resetDescription: null },
      updatedAt: "2026-07-10T12:00:00Z",
      identity: { providerID: "codex", accountEmail: null, accountOrganization: null, loginMethod: "pro" },
      dataConfidence: "exact",
    },
    credits: { remaining: 12.5, updatedAt: "2026-07-10T12:00:00Z" },
    antigravityPlanInfo: null,
    openaiDashboard: null,
    error: null,
    pace: null,
  };
}

describe("renderProviderText", () => {
  test("claude text snapshot (no color)", () => {
    const output = renderProviderText(claudePayload(), { useColor: false, resetStyle: "countdown", now: NOW });
    expect(output).toBe(
      [
        "== Claude 1.2.3 (oauth) ==",
        "Session: 60% left [=======-----]",
        "Pace: 20% in reserve | Expected 60% used | Lasts until reset",
        "Resets in 2h",
        "Weekly: 80% left [=========---]",
        "Pace: 9% in reserve | Expected 29% used | Lasts until reset",
        "Resets in 5d",
        "Account: user@example.com",
        "Plan: Claude Max 5x",
      ].join("\n"),
    );
  });

  test("codex renders credits, plan, and (no) tertiary — codex has no Sonnet lane", () => {
    const output = renderProviderText(codexPayload(), { useColor: false, resetStyle: "countdown", now: NOW });
    expect(output.startsWith("== Codex (oauth) ==")).toBe(true);
    expect(output).toContain("Session: 90% left");
    expect(output).toContain("Weekly: 50% left");
    expect(output).toContain("Credits: 12.5 left");
    expect(output).toContain("Plan: Pro 20x");
    // Codex `supportsOpus` is false — the tertiary window must not render.
    expect(output).not.toContain("Sonnet");
  });

  test("color path wraps the header in bold-accent ANSI", () => {
    const output = renderProviderText(claudePayload(), { useColor: true, resetStyle: "countdown", now: NOW });
    expect(output).toContain("\u001B[1;95m== Claude 1.2.3 (oauth) ==\u001B[0m");
    // 12-char bar colored with accent 95.
    expect(output).toContain("\u001B[95m[");
  });

  test("no-color output contains no ANSI escapes", () => {
    const output = renderProviderText(claudePayload(), { useColor: false, resetStyle: "countdown", now: NOW });
    expect(output.includes("\u001B")).toBe(false);
  });
});

describe("renderCards", () => {
  test("grid renders a bordered card with title, badge, plan, and block bars", () => {
    const card = buildCard(claudePayload(), { useColor: false, resetStyle: "countdown", now: NOW });
    const output = renderCards([card], [], 80, false);
    expect(output).toContain("\u256D"); // ╭ top border
    expect(output).toContain("\u2570"); // ╰ bottom border
    expect(output).toContain("Claude");
    expect(output).toContain("[oauth]");
    expect(output).toContain("PLAN Claude Max 5x");
    expect(output).toContain("Session");
    expect(output).toContain("Weekly");
    expect(output).toContain("@ user@example.com");
    expect(output).toContain("\u2501"); // ━ block bar
    expect(output.includes("\u001B")).toBe(false);
  });

  test("empty cards + failures renders the failure footer only", () => {
    const output = renderCards([], [{ provider: "claude", accountLabel: null, message: "boom" }], 80, false);
    expect(output).toBe("Failed providers:\n  - Claude: boom");
  });
});

describe("renderBrief", () => {
  test("brief table has headers, provider row, used percent, and reset", () => {
    const card = buildCard(claudePayload(), { useColor: false, resetStyle: "countdown", now: NOW });
    const output = renderBrief([card], [], 100, false, NOW);
    expect(output).toContain("Provider");
    expect(output).toContain("Usage");
    expect(output).toContain("Reset");
    expect(output).toContain("Claude");
    expect(output).toContain("40%"); // 100 - 60% remaining on the session lane
    expect(output).toContain("2h"); // reset label distilled from "Resets in 2h"
    expect(output).toContain("Next reset:");
    expect(output).toContain("\u250C"); // ┌ table corner
    expect(output.includes("\u001B")).toBe(false);
  });
});

describe("terminalColumnCount", () => {
  test("honors $COLUMNS with an 80-column fallback when not a TTY", () => {
    const previous = process.env["COLUMNS"];
    try {
      process.env["COLUMNS"] = "123";
      if (process.stdout.isTTY !== true) {
        expect(terminalColumnCount()).toBe(123);
        delete process.env["COLUMNS"];
        expect(terminalColumnCount()).toBe(80);
      }
    } finally {
      if (previous === undefined) delete process.env["COLUMNS"];
      else process.env["COLUMNS"] = previous;
    }
  });
});
