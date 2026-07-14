// File-backed secret store — the fallback backend for the system keychain.
//
// The default secret backend is now the OS keychain (see `KeytarSecretStore` in `keychain.ts`).
// This file store remains as an opt-in fallback for tests and for environments without a usable
// keychain; select it by setting `CODEXBAR_SECRETS_FILE=<path>` (see `defaultSecretStore`).
//
// It persists a flat `{ key: value }` JSON document (see `secretsPath`), with restrictive `0600`
// permissions on POSIX. Implements the frozen `SecretStore` contract. Owned by Slice C.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import type { SecretStore } from "../core/contracts.ts";
import { secretsPath } from "../config/store.ts";
import { KeytarSecretStore } from "./keychain.ts";

/** Environment key that forces the file-backed store at the given path (bypassing the keychain). */
const SECRETS_FILE_ENV_KEY = "CODEXBAR_SECRETS_FILE";

type Env = Record<string, string | undefined>;

export class FileSecretStore implements SecretStore {
  private readonly path: string;

  constructor(path: string = secretsPath()) {
    this.path = path;
  }

  private read(): Record<string, string> {
    if (!existsSync(this.path)) return {};
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const out: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === "string") out[key] = value;
      }
      return out;
    } catch {
      // Corrupt/unreadable store behaves as empty (matches Keychain "no entry" semantics).
      return {};
    }
  }

  private write(data: Record<string, string>): void {
    const dir = dirname(this.path);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(this.path, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    if (platform() !== "win32") {
      try {
        chmodSync(this.path, 0o600);
      } catch {
        // best effort — permissions are not fatal
      }
    }
  }

  async get(key: string): Promise<string | null> {
    return this.read()[key] ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    const data = this.read();
    data[key] = value;
    this.write(data);
  }

  async delete(prefix: string): Promise<number> {
    const data = this.read();
    let removed = 0;
    for (const key of Object.keys(data)) {
      if (key.startsWith(prefix)) {
        delete data[key];
        removed += 1;
      }
    }
    if (removed > 0) this.write(data);
    return removed;
  }
}

/**
 * Resolve the process-wide default secret store.
 *
 * Uses the system keychain (via {@link KeytarSecretStore}) by default. When `CODEXBAR_SECRETS_FILE`
 * is set to a non-empty path, the legacy file-backed {@link FileSecretStore} is used at that path
 * instead — this is how the test suite and keychain-less environments opt out of the native backend.
 */
export function defaultSecretStore(env: Env = process.env, home: string = homedir()): SecretStore {
  const filePath = env[SECRETS_FILE_ENV_KEY]?.trim();
  if (filePath != null && filePath.length > 0) {
    return new FileSecretStore(expandTilde(filePath, home));
  }
  return new KeytarSecretStore();
}

/** Expand a leading `~` to the user's home directory (mirrors `config/store.ts`). */
function expandTilde(input: string, home: string): string {
  if (input === "~") return home;
  if (input.startsWith("~/") || input.startsWith("~\\")) return join(home, input.slice(2));
  return input;
}
