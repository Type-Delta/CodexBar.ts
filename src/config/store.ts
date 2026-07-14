// Config store — path resolution, load/normalize/save.
//
// Port of `CodexBarConfigStore.swift`, adapted for cross-platform (incl. Windows) use.
// Owned by Slice A. Everyone loads config through here.
//
// Config path resolution order (matches Swift):
//   1. CODEXBAR_CONFIG (explicit override, tilde-expanded)
//   2. $XDG_CONFIG_HOME/codexbar/config.json (when XDG_CONFIG_HOME is absolute)
//   3. ~/.config/codexbar/config.json          (if it exists)
//   4. legacy ~/.codexbar/config.json          (if it exists)
//   5. otherwise the XDG default from (3)
//
// Cache directory (secrets, cost cache) is Windows-aware: %LOCALAPPDATA%\codexbar on Windows,
// $XDG_CACHE_HOME/codexbar or ~/.cache/codexbar elsewhere.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { CodexBarConfig, ProviderConfig } from "./schema.ts";
import { CONFIG_CURRENT_VERSION } from "./schema.ts";

const CONFIG_ENV_KEY = "CODEXBAR_CONFIG";
const XDG_CONFIG_HOME_KEY = "XDG_CONFIG_HOME";
const XDG_CACHE_HOME_KEY = "XDG_CACHE_HOME";

type Env = Record<string, string | undefined>;

function expandTilde(input: string, home: string): string {
  if (input === "~") return home;
  if (input.startsWith("~/") || input.startsWith("~\\")) return join(home, input.slice(2));
  return input;
}

/** Resolve the config file path following the documented lookup order. */
export function defaultConfigPath(env: Env = process.env, home: string = homedir()): string {
  const override = env[CONFIG_ENV_KEY]?.trim();
  if (override != null && override.length > 0) {
    return expandTilde(override, home);
  }

  const xdg = env[XDG_CONFIG_HOME_KEY]?.trim();
  if (xdg != null && xdg.length > 0) {
    const expanded = expandTilde(xdg, home);
    if (isAbsolute(expanded)) {
      return join(expanded, "codexbar", "config.json");
    }
  }

  const xdgDefault = join(home, ".config", "codexbar", "config.json");
  if (existsSync(xdgDefault)) return xdgDefault;

  const legacy = join(home, ".codexbar", "config.json");
  if (existsSync(legacy)) return legacy;

  return xdgDefault;
}

/**
 * Base cache directory for CodexBar. Prefer %LOCALAPPDATA%\codexbar on Windows; otherwise
 * $XDG_CACHE_HOME/codexbar or ~/.cache/codexbar. Downstream slices derive secrets/cost paths from here.
 */
export function cacheDir(env: Env = process.env, home: string = homedir()): string {
  if (platform() === "win32") {
    const localAppData = env["LOCALAPPDATA"]?.trim();
    if (localAppData != null && localAppData.length > 0) {
      return join(localAppData, "codexbar");
    }
    return join(home, "AppData", "Local", "codexbar");
  }

  const xdgCache = env[XDG_CACHE_HOME_KEY]?.trim();
  if (xdgCache != null && xdgCache.length > 0) {
    const expanded = expandTilde(xdgCache, home);
    if (isAbsolute(expanded)) return join(expanded, "codexbar");
  }
  return join(home, ".cache", "codexbar");
}

/** File-backed secret store location — the fallback used when `CODEXBAR_SECRETS_FILE` is set. */
export function secretsPath(env: Env = process.env, home: string = homedir()): string {
  return join(cacheDir(env, home), "secrets.json");
}

/** Cost-usage scan cache directory. */
export function costCacheDir(env: Env = process.env, home: string = homedir()): string {
  return join(cacheDir(env, home), "cost-usage");
}

/** Coerce arbitrary parsed JSON into a `CodexBarConfig` shape defensively. */
function coerceConfig(value: unknown): CodexBarConfig {
  if (value == null || typeof value !== "object") {
    return { version: CONFIG_CURRENT_VERSION, providers: [] };
  }
  const obj = value as { version?: unknown; providers?: unknown };
  const version = typeof obj.version === "number" ? obj.version : CONFIG_CURRENT_VERSION;
  const providers = Array.isArray(obj.providers) ? (obj.providers as ProviderConfig[]) : [];
  return { version, providers };
}

/** Normalize a config: dedupe providers by id (first wins) and pin the current schema version. */
export function normalizeConfig(config: CodexBarConfig): CodexBarConfig {
  const seen = new Set<string>();
  const providers: ProviderConfig[] = [];
  for (const provider of config.providers ?? []) {
    if (provider == null || typeof provider.id !== "string") continue;
    if (seen.has(provider.id)) continue;
    seen.add(provider.id);
    providers.push(provider);
  }
  return { version: CONFIG_CURRENT_VERSION, providers };
}

/** Load and normalize the config, or `null` when the file does not exist. Throws on invalid JSON. */
export function loadConfig(path: string = defaultConfigPath()): CodexBarConfig | null {
  if (!existsSync(path)) return null;
  const raw = readFileSync(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Failed to decode CodexBar config: ${(err as Error).message}`);
  }
  return normalizeConfig(coerceConfig(parsed));
}

/** Recursively sort object keys to mirror Swift `JSONEncoder.OutputFormatting.sortedKeys`. */
function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value != null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    const out: Record<string, unknown> = {};
    for (const [key, val] of entries) out[key] = sortKeysDeep(val);
    return out;
  }
  return value;
}

/** Normalize, then atomically-ish write pretty, sorted-key JSON; 0600 perms on POSIX. */
export function saveConfig(config: CodexBarConfig, path: string = defaultConfigPath()): void {
  const normalized = normalizeConfig(config);
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

  const json = JSON.stringify(sortKeysDeep(normalized), null, 2);
  writeFileSync(path, json, { encoding: "utf8" });

  if (platform() !== "win32") {
    try {
      chmodSync(path, 0o600);
    } catch {
      // best effort — permissions are not fatal
    }
  }
}
