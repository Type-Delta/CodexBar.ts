// Integration tests for the `serve` slice. Each test binds an ephemeral port (port 0), exercises the
// server over real HTTP, and tears the server down in afterEach so no listener/process leaks.
//
// Determinism: /usage is driven either by the real `runUsageQuery` with an EMPTY provider registry
// (→ empty array, zero network/disk) or by an injected mock, so no test touches the network.

import { afterEach, expect, test } from "bun:test";
import { connect, createServer } from "node:net";
import { defaultOutputPrefs, ExitCode } from "../src/cli/io.ts";
import { command as serveCommand } from "../src/commands/serve.ts";
import type { CodexBarConfig } from "../src/config/schema.ts";
import type { ProviderPayload } from "../src/core/payloads.ts";
import { ProviderRegistry } from "../src/providers/registry.ts";
import { runUsageQuery } from "../src/providers/query.ts";
import {
  isAllowedLoopbackHost,
  startServer,
  type ServeHandle,
  type ServeServerOptions,
} from "../src/serve/server.ts";

const EMPTY_CONFIG: CodexBarConfig = { version: 1, providers: [] };
const EMPTY_REGISTRY = new ProviderRegistry([]);

function mockPayload(provider: string): ProviderPayload {
  return {
    provider,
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
}

let server: ServeHandle | null = null;

afterEach(async () => {
  if (server != null) {
    await server.stop(true);
    server = null;
  }
});

async function start(overrides: Partial<ServeServerOptions> = {}): Promise<ServeHandle> {
  server = await startServer({
    port: 0,
    refreshIntervalSeconds: 60,
    requestTimeoutSeconds: 30,
    version: "9.9.9-test",
    loadConfig: () => EMPTY_CONFIG,
    // Real query layer, but an empty registry guarantees an empty array with no network/disk access.
    runUsage: (opts) => runUsageQuery({ ...opts, registry: EMPTY_REGISTRY }),
    ...overrides,
  });
  return server;
}

function base(): string {
  return `http://127.0.0.1:${server!.port}`;
}

/** Raw HTTP GET so we can send an arbitrary (possibly hostile) Host header that fetch would rewrite. */
function rawGet(port: number, path: string, host: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port }, () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
    });
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.on("end", () => {
      const statusMatch = data.match(/^HTTP\/1\.1 (\d{3})/);
      const status = statusMatch?.[1] != null ? Number(statusMatch[1]) : 0;
      const idx = data.indexOf("\r\n\r\n");
      resolve({ status, body: idx >= 0 ? data.slice(idx + 4) : "" });
    });
    socket.on("error", reject);
  });
}

// ----- /health -----

test("GET /health returns {status:'ok', version}", async () => {
  await start();
  const res = await fetch(`${base()}/health`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("application/json");
  expect(await res.json()).toEqual({ status: "ok", version: "9.9.9-test" });
});

// ----- /usage returns JSON deterministically without network -----

test("GET /usage returns an empty JSON array when no providers resolve (no network)", async () => {
  await start();
  const res = await fetch(`${base()}/usage`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("application/json");
  const json = await res.json();
  expect(Array.isArray(json)).toBe(true);
  expect(json).toEqual([]);
});

test("GET /usage serializes ProviderPayload rows produced by the query layer", async () => {
  const payload = mockPayload("mock");
  await start({ runUsage: async () => ({ payloads: [payload], exitCode: ExitCode.success }) });
  const res = await fetch(`${base()}/usage?provider=mock`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual([payload]);
});

// ----- /cost -----

test("GET /cost serializes CostPayload rows from the cost query layer", async () => {
  const costRow = {
    provider: "claude",
    source: "local",
    updatedAt: "2025-07-10T12:00:00Z",
    sessionTokens: null,
    sessionCostUSD: null,
    last30DaysTokens: null,
    last30DaysCostUSD: null,
    daily: [],
    totals: null,
  };
  await start({ runCost: async () => [costRow] });
  const res = await fetch(`${base()}/cost`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual([costRow]);
});

// ----- Host-header loopback enforcement -----

test("non-loopback Host header is rejected with 403", async () => {
  await start();
  const { status } = await rawGet(server!.port ?? 0, "/health", "evil.example.com");
  expect(status).toBe(403);
});

test("loopback Host header is accepted (200)", async () => {
  await start();
  const { status } = await rawGet(server!.port ?? 0, "/health", `127.0.0.1:${server!.port}`);
  expect(status).toBe(200);
});

test("isAllowedLoopbackHost accepts loopback names and rejects others", () => {
  expect(isAllowedLoopbackHost("127.0.0.1")).toBe(true);
  expect(isAllowedLoopbackHost("127.0.0.1:8080")).toBe(true);
  expect(isAllowedLoopbackHost("localhost")).toBe(true);
  expect(isAllowedLoopbackHost("localhost:9000")).toBe(true);
  expect(isAllowedLoopbackHost("[::1]")).toBe(true);
  expect(isAllowedLoopbackHost("evil.example.com")).toBe(false);
  expect(isAllowedLoopbackHost("169.254.169.254")).toBe(false);
  expect(isAllowedLoopbackHost("127.0.0.1, evil.com")).toBe(false);
  expect(isAllowedLoopbackHost("")).toBe(false);
});

// ----- routing edge cases -----

test("unknown route returns 404", async () => {
  await start();
  const res = await fetch(`${base()}/nope`);
  expect(res.status).toBe(404);
});

test("non-GET method returns 405", async () => {
  await start();
  const res = await fetch(`${base()}/usage`, { method: "POST" });
  expect(res.status).toBe(405);
});

// ----- caching -----

test("responses are cached within the refresh interval", async () => {
  let calls = 0;
  await start({
    refreshIntervalSeconds: 60,
    runUsage: async () => {
      calls += 1;
      return { payloads: [{ ...mockPayload("mock"), version: String(calls) }], exitCode: ExitCode.success };
    },
  });
  const first = await (await fetch(`${base()}/usage`)).json();
  const second = await (await fetch(`${base()}/usage`)).json();
  expect(calls).toBe(1); // second request served from cache
  expect(second).toEqual(first);
});

test("refresh-interval 0 disables caching", async () => {
  let calls = 0;
  await start({
    refreshIntervalSeconds: 0,
    runUsage: async () => {
      calls += 1;
      return { payloads: [], exitCode: ExitCode.success };
    },
  });
  await fetch(`${base()}/usage`);
  await fetch(`${base()}/usage`);
  expect(calls).toBe(2);
});

// ----- request timeout -----

test("request exceeding --request-timeout returns 504", async () => {
  await start({
    requestTimeoutSeconds: 0.1, // 100ms deadline
    refreshIntervalSeconds: 0,
    runUsage: async () => {
      // Resolves well after the deadline; the timeout race wins first with a 504.
      await new Promise((resolve) => setTimeout(resolve, 800));
      return { payloads: [], exitCode: ExitCode.success };
    },
  });
  const res = await fetch(`${base()}/usage`);
  expect(res.status).toBe(504);
  expect(await res.json()).toEqual({ error: "request timed out" });
});

// ----- serve command: flag validation -----

const PREFS = defaultOutputPrefs();

test("serve command rejects an out-of-range --port", async () => {
  expect(await serveCommand.run(["--port", "70000"], PREFS)).toBe(ExitCode.failure);
});

test("serve command rejects a non-numeric --port", async () => {
  expect(await serveCommand.run(["--port", "abc"], PREFS)).toBe(ExitCode.failure);
});

test("serve command rejects a negative --refresh-interval", async () => {
  // `=value` form so parseArgs forwards the dash-prefixed value to our own validation.
  expect(await serveCommand.run(["--refresh-interval=-1"], PREFS)).toBe(ExitCode.failure);
});

test("serve command rejects an invalid --request-timeout", async () => {
  expect(await serveCommand.run(["--request-timeout", "nope"], PREFS)).toBe(ExitCode.failure);
});

test("serve command reports a parse failure on unknown flags", async () => {
  expect(await serveCommand.run(["--totally-unknown"], PREFS)).toBe(ExitCode.parseFailure);
});

// ----- serve command: real startup + graceful shutdown -----

test("serve command starts a server and shuts down gracefully on SIGINT", async () => {
  // Reserve a free ephemeral port, then hand it to the command (which forbids port 0).
  const freePort = await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address != null ? address.port : 8231;
      probe.close(() => resolve(port));
    });
  });

  // Temporarily detach any pre-existing SIGINT listeners so our synthetic emit only hits the
  // command's own handler and cannot disturb the test runner; restore them afterward.
  const prior = process.listeners("SIGINT");
  for (const listener of prior) process.removeListener("SIGINT", listener);
  try {
    const runPromise = serveCommand.run(["--port", String(freePort), "--refresh-interval", "1"], PREFS);
    await new Promise((resolve) => setTimeout(resolve, 200));
    (process.emit as (event: string, ...args: unknown[]) => boolean)("SIGINT");
    expect(await runPromise).toBe(ExitCode.success);
  } finally {
    for (const listener of prior) process.on("SIGINT", listener as (...args: unknown[]) => void);
  }
});
