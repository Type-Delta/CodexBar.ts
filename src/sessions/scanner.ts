// Local agent session listing — file-based port of `LocalAgentSessionScanner.swift`.
//
// The Swift scanner correlates live `ps`/`lsof` processes with transcript files; on a
// cross-platform CLI we list recently-active JSONL transcripts by mtime instead (per
// PORT_PLAN §6). Claude sessions come from `~/.claude/projects`, Codex from
// `~/.codex/sessions` rollout logs. Owned by Slice D.

import { hostname } from "node:os";
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { claudeProjectsRoots, codexSessionsRoots, listJsonlFiles } from "../cost/scanner.ts";

type Env = Record<string, string | undefined>;

export interface SessionInfo {
  id: string;
  agent: "claude" | "codex";
  source: string;
  state: "active" | "idle";
  cwd: string | null;
  projectName: string | null;
  lastActivityAt: Date | null;
  path: string;
  host: string;
}

export interface SessionScanOptions {
  now?: Date;
  /** Seconds within which a transcript counts as recently active (default 30 min). */
  window?: number;
  /** Seconds within which a session is "active" vs "idle" (default 2 min). */
  activeWindow?: number;
  env?: Env;
  home?: string;
  /** Explicit root overrides (used by tests). */
  claudeRoots?: string[];
  codexRoots?: string[];
}

const DEFAULT_WINDOW = 30 * 60;
const DEFAULT_ACTIVE_WINDOW = 120;

function firstLines(path: string, max: number): string[] {
  try {
    return readFileSync(path, "utf8").split("\n", max);
  } catch {
    return [];
  }
}

function projectName(cwd: string | null): string | null {
  if (cwd == null || cwd.length === 0) return null;
  return basename(cwd) || cwd;
}

/** Read the `cwd` field from the first usable lines of a Claude transcript. */
function claudeCwd(path: string): string | null {
  for (const line of firstLines(path, 40)) {
    if (line.length === 0 || !line.includes('"cwd"')) continue;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (typeof obj["cwd"] === "string" && (obj["cwd"] as string).length > 0) return obj["cwd"] as string;
    } catch {
      // skip malformed lines
    }
  }
  return null;
}

/** Parse the Codex rollout `session_meta` header line for id/cwd/source. */
function codexMeta(path: string): { id: string | null; cwd: string | null; source: string } {
  for (const line of firstLines(path, 4)) {
    if (line.length === 0) continue;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (obj["type"] !== "session_meta") continue;
      const payload = (obj["payload"] as Record<string, unknown> | undefined) ?? undefined;
      if (payload == null) continue;
      const id =
        (typeof payload["session_id"] === "string" && (payload["session_id"] as string)) ||
        (typeof payload["id"] === "string" && (payload["id"] as string)) ||
        null;
      const cwd = typeof payload["cwd"] === "string" ? (payload["cwd"] as string) : null;
      const originator = typeof payload["originator"] === "string" ? (payload["originator"] as string).toLowerCase() : "";
      const src = typeof payload["source"] === "string" ? (payload["source"] as string).toLowerCase() : "";
      const combined = `${originator} ${src}`;
      let source = "cli";
      if (combined.includes("desktop") || combined.includes("app-server")) source = "desktopApp";
      else if (combined.includes("ide") || combined.includes("vscode") || combined.includes("cursor") || combined.includes("zed")) source = "ide";
      return { id, cwd, source };
    } catch {
      break;
    }
  }
  return { id: null, cwd: null, source: "cli" };
}

/** Scan Claude + Codex transcript roots for recently-active local sessions. */
export function scanSessions(opts: SessionScanOptions = {}): SessionInfo[] {
  const now = opts.now ?? new Date();
  const windowMs = (opts.window ?? DEFAULT_WINDOW) * 1000;
  const activeMs = (opts.activeWindow ?? DEFAULT_ACTIVE_WINDOW) * 1000;
  const env = opts.env ?? process.env;
  const home = opts.home;
  const host = hostname();

  const claudeRootList = opts.claudeRoots ?? claudeProjectsRoots(env, home);
  const codexRootList = opts.codexRoots ?? codexSessionsRoots(env, home);

  const sessions: SessionInfo[] = [];

  const withinWindow = (mtimeMs: number): boolean => now.getTime() - mtimeMs <= windowMs;
  const stateFor = (mtimeMs: number): "active" | "idle" => (now.getTime() - mtimeMs <= activeMs ? "active" : "idle");

  for (const root of claudeRootList) {
    for (const file of listJsonlFiles(root)) {
      let mtimeMs: number;
      try {
        mtimeMs = statSync(file).mtimeMs;
      } catch {
        continue;
      }
      if (!withinWindow(mtimeMs)) continue;
      const cwd = claudeCwd(file);
      sessions.push({
        id: basename(file).replace(/\.jsonl$/i, ""),
        agent: "claude",
        source: "cli",
        state: stateFor(mtimeMs),
        cwd,
        projectName: projectName(cwd),
        lastActivityAt: new Date(mtimeMs),
        path: file,
        host,
      });
    }
  }

  for (const root of codexRootList) {
    for (const file of listJsonlFiles(root)) {
      if (!basename(file).startsWith("rollout-")) continue;
      let mtimeMs: number;
      try {
        mtimeMs = statSync(file).mtimeMs;
      } catch {
        continue;
      }
      if (!withinWindow(mtimeMs)) continue;
      const meta = codexMeta(file);
      sessions.push({
        id: meta.id ?? basename(file).replace(/\.jsonl$/i, ""),
        agent: "codex",
        source: meta.source,
        state: stateFor(mtimeMs),
        cwd: meta.cwd,
        projectName: projectName(meta.cwd),
        lastActivityAt: new Date(mtimeMs),
        path: file,
        host,
      });
    }
  }

  const seen = new Set<string>();
  return sessions
    .sort((a, b) => {
      if (a.state !== b.state) return a.state === "active" ? -1 : 1;
      const at = a.lastActivityAt?.getTime() ?? 0;
      const bt = b.lastActivityAt?.getTime() ?? 0;
      return bt - at;
    })
    .filter((s) => {
      const key = `${s.host}:${s.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
