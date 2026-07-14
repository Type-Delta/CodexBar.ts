import { expect, test } from "bun:test";
import {
  creditShort,
  creditsNumberString,
  creditsString,
  percentString,
  percentText,
  resetCountdownDescription,
  resetLine,
  tokenCountString,
  usdString,
} from "../src/core/formatter.ts";
import type { RateWindow } from "../src/core/models.ts";

const NOW = new Date("2026-07-10T08:00:00.000Z");

test("sub-1% renders as '<1%'", () => {
  expect(percentText(0.5, "left")).toBe("<1% left");
  expect(percentString(0.4)).toBe("<1%");
});

test("percent rounds to a whole number with suffix", () => {
  expect(percentText(42.3, "used")).toBe("42% used");
  expect(percentString(42.3)).toBe("42%");
  expect(percentText(0, "left")).toBe("0% left"); // exactly 0 is not sub-1%
  expect(percentText(150, "used")).toBe("100% used"); // clamped
});

test("countdown renders as 'in 2h 30m'", () => {
  const target = new Date(NOW.getTime() + 9000 * 1000); // 2h 30m
  expect(resetCountdownDescription(target, NOW)).toBe("in 2h 30m");
});

test("countdown collapses to 'now' when the reset has passed", () => {
  expect(resetCountdownDescription(NOW, NOW)).toBe("now");
});

test("countdown handles day-scale offsets", () => {
  const target = new Date(NOW.getTime() + (26 * 60 + 30) * 60 * 1000); // 1d 2h
  expect(resetCountdownDescription(target, NOW)).toBe("in 1d 2h");
});

test("reset line uses countdown phrasing", () => {
  const window: RateWindow = {
    usedPercent: 10,
    windowMinutes: 300,
    resetsAt: new Date(NOW.getTime() + 9000 * 1000),
    resetDescription: null,
  };
  expect(resetLine(window, "countdown", NOW)).toBe("Resets in 2h 30m");
});

test("reset line reports 'Resets now' at the boundary", () => {
  const window: RateWindow = { usedPercent: 0, windowMinutes: 300, resetsAt: NOW, resetDescription: null };
  expect(resetLine(window, "countdown", NOW)).toBe("Resets now");
});

test("reset line falls back to textual reset description", () => {
  const window: RateWindow = {
    usedPercent: 0,
    windowMinutes: 300,
    resetsAt: null,
    resetDescription: "Resets in 3 hours",
  };
  expect(resetLine(window, "countdown", NOW)).toBe("Resets in 3 hours");
});

test("token counts scale to K / M / B", () => {
  expect(tokenCountString(1500)).toBe("1.5K");
  expect(tokenCountString(15000)).toBe("15K");
  expect(tokenCountString(2_000_000)).toBe("2M");
  expect(tokenCountString(3_400_000_000)).toBe("3.4B");
  expect(tokenCountString(999)).toBe("999");
  expect(tokenCountString(-1500)).toBe("-1.5K");
});

test("USD formatting handles negatives", () => {
  expect(usdString(54.72)).toBe("$54.72");
  expect(usdString(-54.72)).toBe("-$54.72");
  expect(usdString(0)).toBe("$0.00");
});

test("credits use thousands separators", () => {
  expect(creditsNumberString(1234.5)).toBe("1,234.5");
  expect(creditsString(1234.5)).toBe("1,234.5 left");
  expect(creditShort(1500)).toBe("1.5k");
  expect(creditShort(500)).toBe("500");
});
