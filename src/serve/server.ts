// Local HTTP server (`codexbar serve`) — a `node:http` app exposing `/health`, `/usage`, `/cost`.
//
// Ported from `CLIServeCommand.swift` + `CLILocalHTTPServer.swift`, simplified per PORT_PLAN §6-SliceF.
// Owned by Slice F. Consumes `runUsageQuery` (Slice C) and `runCostQuery` (Slice D) plus the frozen
// payload types (Slice A). Produces nothing shared.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────────
// SECURITY NOTE (v1, intentional):
//   The server binds to 127.0.0.1 ONLY and additionally rejects any request whose `Host` header is
//   not a loopback name (defense-in-depth against DNS-rebinding). There is deliberately NO
//   authentication, NO TLS, and NO CORS handling. This surface is meant purely for a local menubar
//   client / scripts on the same machine. Do NOT expose it to a network interface, reverse-proxy it,
//   or add credentials without revisiting this whole module's threat model.
// ─────────────────────────────────────────────────────────────────────────────────────────────────
//
// Behaviour:
//   • GET /health           → {"status":"ok","version":<pkg version>}   (resolved once at startup)
//   • GET /usage[?provider=] → ProviderPayload[]  (config reloaded per request)
//   • GET /cost[?provider=]  → CostPayload[]
//   • Non-loopback Host      → 403; unknown route → 404; non-GET → 405.
//   • In-memory response cache keyed by (route, provider selection, config hash) with a
//     `--refresh-interval` TTL (0 disables the cache entirely).
//   • Stale-fallback: when a refresh fails (timeout / error / provider-error rows) the last good
//     response is served for up to max(10×interval, 5min).
//   • `--request-timeout` (seconds; 0 = infinite) bounds each request via Promise.race → 504.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import pkg from "../../package.json" with { type: "json" };
import type { CodexBarConfig } from "../config/schema.ts";
import { loadConfig } from "../config/store.ts";
import type { ProviderSelection } from "../core/contracts.ts";
import { runCostQuery } from "../cost/query.ts";
import { runUsageQuery } from "../providers/query.ts";

/** The `runUsageQuery` signature (frozen in Slice C); injectable so tests can avoid the network. */
export type RunUsageFn = typeof runUsageQuery;
/** The `runCostQuery` signature (frozen in Slice D); injectable for tests. */
export type RunCostFn = typeof runCostQuery;
/** Config loader shape; injectable for tests. */
export type LoadConfigFn = (path?: string) => CodexBarConfig | null;

/** Options for {@link startServer}. Required flags mirror the CLI; the rest are test injectables. */
export interface ServeServerOptions {
  /** TCP port to bind. Pass 0 for an ephemeral port (tests). */
  port: number;
  /** Response-cache TTL in seconds; 0 disables caching (and stale-fallback). */
  refreshIntervalSeconds: number;
  /** Per-request deadline in seconds; 0 = infinite (no 504 timeout). */
  requestTimeoutSeconds: number;
  /** Bind host; defaults to 127.0.0.1 (loopback only — see security note). */
  hostname?: string;
  // ---- Injectables (default to real implementations) ----
  runUsage?: RunUsageFn;
  runCost?: RunCostFn;
  loadConfig?: LoadConfigFn;
  /** Clock in epoch milliseconds; defaults to `Date.now`. */
  now?: () => number;
  /** Health `version` value; defaults to the on-disk package.json version. */
  version?: string;
}

interface ServeRuntime {
  hostname: string;
  refreshIntervalSeconds: number;
  requestTimeoutSeconds: number;
  providerTimeoutMs: number;
  version: string;
  runUsage: RunUsageFn;
  runCost: RunCostFn;
  loadConfig: LoadConfigFn;
  now: () => number;
  cache: ResponseCache;
}

interface HttpResult {
  status: number;
  body: string;
  /** True when the response is cacheable and eligible to become "last good". */
  good: boolean;
}

const JSON_CONTENT_TYPE = "application/json; charset=utf-8";
const DEFAULT_PROVIDER_TIMEOUT_MS = 60_000;
const TIMEOUT_RESULT: HttpResult = {
  status: 504,
  body: JSON.stringify({ error: "request timed out" }),
  good: false,
};

// ----- package version (resolved once at startup, mirroring the Swift note) -----

/** Version from package.json — inlined by the bundler, so it needs no runtime file lookup. */
function resolvePackageVersion(): string {
  const version = (pkg as { version?: unknown }).version;
  return typeof version === "string" ? version : "0.0.0";
}

// ----- loopback Host-header validation (ported from CLILocalHTTPRequest.isAllowedLoopbackHost) -----

function isValidPort(raw: string): boolean {
  if (!/^\d+$/.test(raw)) return false;
  const port = Number.parseInt(raw, 10);
  return port > 0 && port <= 65535;
}

function isValidPortSuffix(raw: string): boolean {
  return raw.startsWith(":") && isValidPort(raw.slice(1));
}

/** True only for loopback host names (with an optional valid port). */
export function isAllowedLoopbackHost(host: string): boolean {
  const trimmed = host.trim();
  if (trimmed.length === 0 || trimmed.includes(",")) return false;

  let hostWithoutPort: string;
  if (trimmed.startsWith("[")) {
    const closing = trimmed.indexOf("]");
    if (closing < 0) return false;
    hostWithoutPort = trimmed.slice(0, closing + 1);
    const remainder = trimmed.slice(closing + 1);
    if (remainder.length > 0 && !isValidPortSuffix(remainder)) return false;
  } else {
    const segments = trimmed.split(":");
    if (segments.length === 1) {
      hostWithoutPort = segments[0] ?? "";
    } else if (segments.length === 2) {
      if (!isValidPort(segments[1] ?? "")) return false;
      hostWithoutPort = segments[0] ?? "";
    } else {
      return false;
    }
  }

  switch (hostWithoutPort.toLowerCase()) {
    case "127.0.0.1":
    case "localhost":
    case "localhost.":
    case "[::1]":
      return true;
    default:
      return false;
  }
}

// ----- selection + cache keying -----

/** Parse `?provider=` into a selection. Absent/empty → null (defaults to enabled providers). */
export function parseProviderSelection(raw: string | null): ProviderSelection | null {
  if (raw == null) return null;
  const value = raw.trim();
  if (value.length === 0) return null;
  const lower = value.toLowerCase();
  if (lower === "both") return { kind: "both" };
  if (lower === "all") return { kind: "all" };
  return { kind: "single", id: lower };
}

function selectionKey(selection: ProviderSelection | null): string {
  if (selection == null) return "default";
  switch (selection.kind) {
    case "both":
      return "both";
    case "all":
      return "all";
    case "single":
      return `id:${selection.id}`;
  }
}

/** Deterministic key-sorted stringify (mirrors Swift's `sortedKeys` fingerprint input). */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(",")}}`;
}

/** FNV-1a (64-bit) fingerprint of the normalized config; distinguishes cache entries per config. */
function configHash(config: CodexBarConfig | null): string {
  const json = config == null ? "null" : stableStringify(config);
  const mask = 0xffffffffffffffffn;
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < json.length; i++) {
    hash = (hash ^ BigInt(json.charCodeAt(i))) & mask;
    hash = (hash * prime) & mask;
  }
  return hash.toString(16);
}

/** How long a last-good response may stand in for a failed refresh (ms). 0 when caching disabled. */
export function staleTTLMillis(refreshIntervalSeconds: number): number {
  if (refreshIntervalSeconds <= 0) return 0;
  return Math.max(refreshIntervalSeconds * 10, 300) * 1000;
}

// ----- in-memory response cache with stale-fallback -----

interface CacheEntry {
  body: string;
  /** Epoch ms; the entry is "fresh" while `now < freshUntil`. */
  freshUntil: number;
  /** Epoch ms the entry was recorded; drives the stale window. */
  recordedAt: number;
}

/** Keyed cache of last-good response bodies with separate fresh + stale windows. */
export class ResponseCache {
  private readonly entries = new Map<string, CacheEntry>();

  /** Return a still-fresh body, or undefined. */
  getFresh(key: string, now: number): string | undefined {
    const entry = this.entries.get(key);
    if (entry == null) return undefined;
    return now < entry.freshUntil ? entry.body : undefined;
  }

  /** Return a last-good body recorded within `staleTTLms`, or undefined. */
  getStale(key: string, now: number, staleTTLms: number): string | undefined {
    if (staleTTLms <= 0) return undefined;
    const entry = this.entries.get(key);
    if (entry == null) return undefined;
    return now - entry.recordedAt <= staleTTLms ? entry.body : undefined;
  }

  /** Record a good response as both the fresh entry and the last-good stand-in. */
  store(key: string, body: string, now: number, ttlMs: number): void {
    this.entries.set(key, { body, freshUntil: now + ttlMs, recordedAt: now });
  }

  size(): number {
    return this.entries.size;
  }
}

// ----- response helpers -----

function jsonResponse(status: number, body: string): Response {
  return new Response(body, { status, headers: { "Content-Type": JSON_CONTENT_TYPE } });
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Race a response builder against a deadline; a timeout resolves to a 504 result. */
async function runWithTimeout(
  makeResponse: () => Promise<HttpResult>,
  timeoutMs: number,
): Promise<HttpResult> {
  if (timeoutMs <= 0) return makeResponse();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<HttpResult>((resolve) => {
    timer = setTimeout(() => resolve(TIMEOUT_RESULT), timeoutMs);
  });
  try {
    return await Promise.race([makeResponse(), timeoutPromise]);
  } finally {
    if (timer != null) clearTimeout(timer);
  }
}

// ----- route handlers -----

async function makeUsageResult(
  runtime: ServeRuntime,
  selection: ProviderSelection | null,
  config: CodexBarConfig | null,
  nowMs: number,
): Promise<HttpResult> {
  const { payloads } = await runtime.runUsage({
    selection,
    source: "auto",
    includeStatus: false,
    includeCredits: true,
    timeoutMs: runtime.providerTimeoutMs,
    now: new Date(nowMs),
    config,
  });
  const body = JSON.stringify(payloads);
  // A response is "good" (cacheable) only when no provider row carries an error (Swift parity).
  const good = !payloads.some((payload) => payload.error != null);
  return { status: 200, body, good };
}

async function makeCostResult(
  runtime: ServeRuntime,
  selection: ProviderSelection | null,
): Promise<HttpResult> {
  const payloads = await runtime.runCost({
    selection,
    days: 30,
    refresh: false,
    groupBy: "provider",
  });
  // CostPayload has no error channel; a successful scan is always cacheable.
  return { status: 200, body: JSON.stringify(payloads), good: true };
}

async function handleRequest(request: Request, runtime: ServeRuntime): Promise<Response> {
  // 1. Host must be loopback (defense-in-depth beyond the 127.0.0.1 bind).
  const host = request.headers.get("host");
  if (host == null || host.trim().length === 0) {
    return jsonResponse(400, JSON.stringify({ error: "invalid request" }));
  }
  if (!isAllowedLoopbackHost(host)) {
    return jsonResponse(403, JSON.stringify({ error: "forbidden host" }));
  }

  // 2. Only GET is supported.
  if (request.method.toUpperCase() !== "GET") {
    return jsonResponse(405, JSON.stringify({ error: "method not allowed" }));
  }

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return jsonResponse(400, JSON.stringify({ error: "invalid request" }));
  }
  const path = url.pathname;

  // 3. /health is cheap, uncached, and Host-checked like everything else.
  if (path === "/health") {
    return jsonResponse(200, JSON.stringify({ status: "ok", version: runtime.version }));
  }

  if (path !== "/usage" && path !== "/cost") {
    return jsonResponse(404, JSON.stringify({ error: "not found" }));
  }

  const route: "usage" | "cost" = path === "/usage" ? "usage" : "cost";
  const selection = parseProviderSelection(url.searchParams.get("provider"));

  // 4. Reload provider config on every request so edits apply without a restart.
  let config: CodexBarConfig | null;
  try {
    config = runtime.loadConfig();
  } catch (err) {
    return jsonResponse(500, JSON.stringify({ error: errorMessage(err) }));
  }

  const cacheKey = `${route}:${selectionKey(selection)}:${configHash(config)}`;
  const ttlMs = runtime.refreshIntervalSeconds > 0 ? runtime.refreshIntervalSeconds * 1000 : 0;
  const staleTTLms = staleTTLMillis(runtime.refreshIntervalSeconds);
  const nowMs = runtime.now();

  // 5. Serve a still-fresh cached response without refreshing.
  if (ttlMs > 0) {
    const fresh = runtime.cache.getFresh(cacheKey, nowMs);
    if (fresh != null) return jsonResponse(200, fresh);
  }

  // 6. Refresh (bounded by the request deadline).
  const makeResponse: () => Promise<HttpResult> =
    route === "usage"
      ? () => makeUsageResult(runtime, selection, config, nowMs)
      : () => makeCostResult(runtime, selection);

  let result: HttpResult;
  try {
    result = await runWithTimeout(makeResponse, runtime.requestTimeoutSeconds * 1000);
  } catch (err) {
    result = { status: 500, body: JSON.stringify({ error: errorMessage(err) }), good: false };
  }

  if (result.good) {
    if (ttlMs > 0) runtime.cache.store(cacheKey, result.body, nowMs, ttlMs);
    return jsonResponse(200, result.body);
  }

  // 7. Refresh failed (timeout / error / provider-error rows): fall back to last-good if fresh enough.
  if (ttlMs > 0) {
    const stale = runtime.cache.getStale(cacheKey, nowMs, staleTTLms);
    if (stale != null) return jsonResponse(200, stale);
  }
  return jsonResponse(result.status, result.body);
}

// ----- node:http <-> fetch adapter -----

/**
 * Build a Web `Request` from a Node request.
 *
 * The URL is always rebuilt origin-form against a fixed loopback base, so an absolute-form request
 * target (`GET http://evil.example.com/health`, which a proxy may emit) can never re-point routing
 * at another origin — it degrades to an unknown path (404). The raw `Host` header is preserved
 * verbatim, including Node's `", "` join of duplicates, so {@link isAllowedLoopbackHost} still sees
 * exactly what the client sent.
 *
 * Throws on a malformed target/header set; callers map that to 400.
 */
function toWebRequest(req: IncomingMessage): Request {
  const target = req.url ?? "/";
  const url = new URL(target.startsWith("/") ? target : `/${target}`, "http://127.0.0.1");
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value == null) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return new Request(url.href, { method: req.method ?? "GET", headers });
}

/** Pipe a Web `Response` out through a Node `ServerResponse`. Bodies here are small JSON strings. */
async function writeWebResponse(res: ServerResponse, response: Response): Promise<void> {
  const body = await response.text();
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    headers[name] = value;
  });
  res.writeHead(response.status, headers);
  res.end(body);
}

/**
 * The subset of the server lifecycle this CLI uses. Mirrors the shape previously provided by Bun's
 * `Server`, so `serve` and the tests are unchanged apart from awaiting {@link startServer}.
 */
export interface ServeHandle {
  /** The bound port — the real ephemeral port when `port: 0` was requested. */
  readonly port: number;
  /** Stop listening. `closeActiveConnections` force-destroys in-flight sockets. */
  stop(closeActiveConnections?: boolean): Promise<void>;
}

/**
 * Start the loopback HTTP server. Resolves once bound (rejecting on e.g. `EADDRINUSE`); the caller
 * owns the returned handle's lifecycle (`stop()`), and `port` reflects the bound port.
 */
export function startServer(options: ServeServerOptions): Promise<ServeHandle> {
  const runtime: ServeRuntime = {
    hostname: options.hostname ?? "127.0.0.1",
    refreshIntervalSeconds: options.refreshIntervalSeconds,
    requestTimeoutSeconds: options.requestTimeoutSeconds,
    // Bound provider work strictly below the request deadline (0.8×), so an empty 504 stays a last
    // resort. When the request timeout is infinite, fall back to a fixed per-provider ceiling.
    providerTimeoutMs:
      options.requestTimeoutSeconds > 0
        ? Math.max(1, Math.round(options.requestTimeoutSeconds * 0.8 * 1000))
        : DEFAULT_PROVIDER_TIMEOUT_MS,
    version: options.version ?? resolvePackageVersion(),
    runUsage: options.runUsage ?? runUsageQuery,
    runCost: options.runCost ?? runCostQuery,
    loadConfig: options.loadConfig ?? loadConfig,
    now: options.now ?? (() => Date.now()),
    cache: new ResponseCache(),
  };

  const httpServer = createServer((req, res) => {
    req.resume(); // Every route is a bodiless GET; drain so keep-alive sockets stay usable.
    void (async () => {
      let response: Response;
      try {
        const request = toWebRequest(req);
        try {
          response = await handleRequest(request, runtime);
        } catch (err) {
          response = jsonResponse(500, JSON.stringify({ error: errorMessage(err) }));
        }
      } catch {
        response = jsonResponse(400, JSON.stringify({ error: "invalid request" }));
      }
      try {
        await writeWebResponse(res, response);
      } catch {
        res.destroy(); // Client vanished mid-write; nothing left to report.
      }
    })();
  });

  return new Promise<ServeHandle>((resolve, reject) => {
    const onError = (err: Error): void => {
      httpServer.removeListener("listening", onListening);
      reject(err);
    };
    const onListening = (): void => {
      httpServer.removeListener("error", onError);
      const address = httpServer.address();
      resolve({
        port: typeof address === "object" && address != null ? address.port : options.port,
        stop: (closeActiveConnections = false) =>
          new Promise<void>((done) => {
            if (closeActiveConnections) httpServer.closeAllConnections();
            else httpServer.closeIdleConnections();
            httpServer.close(() => done());
          }),
      });
    };
    httpServer.once("error", onError);
    httpServer.once("listening", onListening);
    httpServer.listen(options.port, runtime.hostname);
  });
}
