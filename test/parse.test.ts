import { describe, expect, test } from "bun:test";
import { CLIError, ExitCode } from "../src/cli/io.ts";
import {
  parseAccountIndex,
  parseCommandArgs,
  parseFormat,
  parseProviderSelection,
  parseSource,
  type OptionsConfig,
} from "../src/cli/parse.ts";

describe("parseProviderSelection", () => {
  test("decodes both/all/single", () => {
    expect(parseProviderSelection("both")).toEqual({ kind: "both" });
    expect(parseProviderSelection("all")).toEqual({ kind: "all" });
    expect(parseProviderSelection("claude")).toEqual({ kind: "single", id: "claude" });
  });

  test("lowercases and trims", () => {
    expect(parseProviderSelection("  CLAUDE  ")).toEqual({ kind: "single", id: "claude" });
  });

  test("passes unknown ids through as single (query layer reports exit 2)", () => {
    expect(parseProviderSelection("definitely-not-real")).toEqual({ kind: "single", id: "definitely-not-real" });
  });

  test("null/empty → null", () => {
    expect(parseProviderSelection(undefined)).toBeNull();
    expect(parseProviderSelection("")).toBeNull();
    expect(parseProviderSelection("   ")).toBeNull();
  });
});

describe("parseSource", () => {
  test("accepts the five sources", () => {
    for (const source of ["auto", "web", "cli", "oauth", "api"] as const) {
      expect(parseSource(source)).toBe(source);
    }
    expect(parseSource("OAUTH")).toBe("oauth");
  });

  test("rejects unknown values", () => {
    expect(parseSource("nope")).toBeNull();
    expect(parseSource(undefined)).toBeNull();
  });
});

describe("parseFormat", () => {
  test("accepts text/json", () => {
    expect(parseFormat("text")).toBe("text");
    expect(parseFormat("JSON")).toBe("json");
  });
  test("rejects others", () => {
    expect(parseFormat("yaml")).toBeNull();
    expect(parseFormat(undefined)).toBeNull();
  });
});

describe("parseAccountIndex", () => {
  test("1-based → 0-based", () => {
    expect(parseAccountIndex("1")).toBe(0);
    expect(parseAccountIndex("3")).toBe(2);
  });
  test("undefined → undefined", () => {
    expect(parseAccountIndex(undefined)).toBeUndefined();
  });
  test("rejects non-positive / non-integer", () => {
    for (const bad of ["0", "-1", "abc", "1.5", "2x"]) {
      expect(() => parseAccountIndex(bad)).toThrow(CLIError);
    }
  });
});

describe("parseCommandArgs", () => {
  const options: OptionsConfig = {
    verbose: { type: "boolean", short: "v" },
    provider: { type: "string" },
  };

  test("parses flags and positionals", () => {
    const { values, positionals } = parseCommandArgs(["-v", "--provider", "claude", "list"], options);
    expect(values["verbose"]).toBe(true);
    expect(values["provider"]).toBe("claude");
    expect(positionals).toEqual(["list"]);
  });

  test("throws CLIError(parseFailure) on unknown flag", () => {
    try {
      parseCommandArgs(["--nope"], options, "See help.");
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(CLIError);
      expect((err as CLIError).code).toBe(ExitCode.parseFailure);
      expect((err as CLIError).message).toContain("See help.");
    }
  });
});
