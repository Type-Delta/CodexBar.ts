import { expect, test } from "bun:test";
import { weeklyPace } from "../src/core/pace.ts";
import type { RateWindow } from "../src/core/models.ts";

// Fixed reference clock for deterministic pace math.
const NOW = new Date("2026-07-10T08:00:00.000Z");

function windowAt(usedPercent: number, secondsUntilReset: number, windowMinutes: number | null): RateWindow {
  return {
    usedPercent,
    windowMinutes,
    resetsAt: new Date(NOW.getTime() + secondsUntilReset * 1000),
    resetDescription: null,
  };
}

// 300-minute window (18000s). With 9000s remaining, exactly half has elapsed → expected 50%.

test("delta of 12 yields the 'ahead' stage", () => {
  const pace = weeklyPace(windowAt(62, 9000, 300), NOW);
  expect(pace).not.toBeNull();
  expect(pace!.stage).toBe("ahead");
  expect(pace!.expectedUsedPercent).toBeCloseTo(50, 6);
  expect(pace!.actualUsedPercent).toBe(62);
  expect(pace!.deltaPercent).toBeCloseTo(12, 6);
  expect(pace!.willLastToReset).toBe(false);
  // candidate = remaining / rate = 38 / (62 / 9000)
  expect(pace!.etaSeconds).toBeCloseTo((38 * 9000) / 62, 3);
  expect(pace!.runOutProbability).toBeNull();
});

test("small delta stays 'onTrack'", () => {
  const pace = weeklyPace(windowAt(51, 9000, 300), NOW);
  expect(pace!.stage).toBe("onTrack"); // delta = +1
});

test("delta between 6 and 12 behind yields 'behind'", () => {
  const pace = weeklyPace(windowAt(40, 9000, 300), NOW);
  expect(pace!.stage).toBe("behind"); // delta = 40 - 50 = -10
});

test("low usage will last to reset with no ETA", () => {
  const pace = weeklyPace(windowAt(10, 9000, 300), NOW);
  expect(pace!.stage).toBe("farBehind"); // delta = -40
  expect(pace!.willLastToReset).toBe(true);
  expect(pace!.etaSeconds).toBeNull();
});

test("zero usage will last to reset", () => {
  const pace = weeklyPace(windowAt(0, 9000, 300), NOW);
  expect(pace!.willLastToReset).toBe(true);
  expect(pace!.etaSeconds).toBeNull();
});

test("fully used window reports zero ETA and 'farAhead'", () => {
  const pace = weeklyPace(windowAt(100, 9000, 300), NOW);
  expect(pace!.etaSeconds).toBe(0);
  expect(pace!.stage).toBe("farAhead"); // delta = +50
  expect(pace!.speedMultiplierToReset).toBeNull(); // no remaining capacity
});

test("returns null once the window has already reset", () => {
  expect(weeklyPace(windowAt(50, -100, 300), NOW)).toBeNull();
});

test("returns null before the window has started (reset beyond duration)", () => {
  // 300 min = 18000s window; reset 20000s away means the window has not begun.
  expect(weeklyPace(windowAt(50, 20000, 300), NOW)).toBeNull();
});

test("returns null when no reset time is available", () => {
  const window: RateWindow = {
    usedPercent: 42,
    windowMinutes: 300,
    resetsAt: null,
    resetDescription: null,
  };
  expect(weeklyPace(window, NOW)).toBeNull();
});

test("falls back to the default weekly window when windowMinutes is null", () => {
  // 10080 min = 604800s. Half elapsed → expected 50%.
  const halfWeek = 604800 / 2;
  const pace = weeklyPace(windowAt(50, halfWeek, null), NOW);
  expect(pace).not.toBeNull();
  expect(pace!.expectedUsedPercent).toBeCloseTo(50, 6);
  expect(pace!.stage).toBe("onTrack");
});
