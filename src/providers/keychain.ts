// Keychain-backed secret store — the real system credential vault via `keytar`.
//
// Platform backends (provided by keytar):
//   • macOS   → Keychain
//   • Windows → Credential Manager (Credential Vault)
//   • Linux   → Secret Service API (libsecret)
//
// All CodexBar secrets live under a single keytar "service" namespace (`KEYCHAIN_SERVICE`); the
// `SecretStore` key maps to the keytar "account". Implements the frozen `SecretStore` contract.
//
// `keytar` is a native (Node-API) addon. It is imported lazily so that a missing or unbuildable
// native binary surfaces as a clear runtime error on first use, rather than crashing at import
// time (and so tests that use the file backend never touch it).

import type { SecretStore } from "../core/contracts.ts";

/** keytar "service" namespace under which every CodexBar secret is stored. */
export const KEYCHAIN_SERVICE = "codexbar";

/** The subset of the keytar API this store depends on. */
export interface KeytarLike {
  getPassword(service: string, account: string): Promise<string | null>;
  setPassword(service: string, account: string, password: string): Promise<void>;
  deletePassword(service: string, account: string): Promise<boolean>;
  findCredentials(service: string): Promise<Array<{ account: string; password: string }>>;
}

let cached: KeytarLike | null = null;
let loadFailure: Error | null = null;

/** Lazily import the native keytar module, caching success/failure. */
async function loadKeytar(): Promise<KeytarLike> {
  if (cached != null) return cached;
  if (loadFailure != null) throw loadFailure;
  try {
    const mod = (await import("keytar")) as unknown as { default?: KeytarLike } & KeytarLike;
    // keytar's CJS default-export lands on `.default` under ESM interop; fall back to the namespace.
    cached = (mod.default ?? mod) as KeytarLike;
    return cached;
  } catch (err) {
    loadFailure = new Error(
      `Unable to access the system keychain (keytar failed to load): ${(err as Error).message}. ` +
        `On Linux install libsecret (e.g. libsecret-1-0 / gnome-keyring). ` +
        `To use file-backed storage instead, set CODEXBAR_SECRETS_FILE to a writable path.`,
    );
    throw loadFailure;
  }
}

/**
 * System-keychain secret store. Satisfies the same {@link SecretStore} contract as the legacy
 * file store, so it is a drop-in replacement everywhere a store is injected.
 */
export class KeytarSecretStore implements SecretStore {
  private readonly service: string;
  private readonly loader: () => Promise<KeytarLike>;

  /**
   * @param service keytar service namespace (defaults to {@link KEYCHAIN_SERVICE}).
   * @param loader  injectable keytar loader (tests supply a stub); defaults to the native module.
   */
  constructor(service: string = KEYCHAIN_SERVICE, loader: () => Promise<KeytarLike> = loadKeytar) {
    this.service = service;
    this.loader = loader;
  }

  async get(key: string): Promise<string | null> {
    const keytar = await this.loader();
    return keytar.getPassword(this.service, key);
  }

  async set(key: string, value: string): Promise<void> {
    const keytar = await this.loader();
    await keytar.setPassword(this.service, key, value);
  }

  /**
   * Delete every stored secret whose key starts with `prefix`, returning the count removed.
   *
   * keytar has no native prefix delete, so we enumerate the service's credentials and delete the
   * matching accounts individually — preserving the `FileSecretStore` semantics used by
   * `cache clear --cookies`.
   */
  async delete(prefix: string): Promise<number> {
    const keytar = await this.loader();
    const credentials = await keytar.findCredentials(this.service);
    let removed = 0;
    for (const { account } of credentials) {
      if (account.startsWith(prefix)) {
        const deleted = await keytar.deletePassword(this.service, account);
        if (deleted) removed += 1;
      }
    }
    return removed;
  }
}
