// File-backed scan cache under the CodexBar cache dir (`cost-usage/<provider>.json`).
//
// Mirrors the intent of `CostUsageCache` / `PiSessionCostCache`: avoid rescanning unchanged
// JSONL corpora. A cache hit requires the same history window and an unchanged file
// fingerprint (path → mtime:size). `--refresh` bypasses the cache entirely. Owned by Slice D.

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { costCacheDir } from "../config/store.ts";
import type { CostProvider, DailyReport, ProjectBreakdown } from "./models.ts";
import { listJsonlFiles } from "./scanner.ts";

interface CachedScan {
  version: number;
  historyDays: number;
  fingerprint: string;
  report: DailyReport;
  projects: ProjectBreakdown[];
}

const CACHE_VERSION = 1;

/** Fingerprint of every JSONL file under the given roots (path → mtimeMs:size). */
export function fingerprintRoots(roots: string[]): string {
  const parts: string[] = [];
  for (const root of roots) {
    for (const file of listJsonlFiles(root)) {
      try {
        const st = statSync(file);
        parts.push(`${file}=${Math.round(st.mtimeMs)}:${st.size}`);
      } catch {
        // ignore unreadable files
      }
    }
  }
  return parts.sort().join("\n");
}

function cacheFilePath(provider: CostProvider, dir: string): string {
  return join(dir, `${provider}.json`);
}

/**
 * Return the cached report when the window + file fingerprint match, else null.
 * `cacheDirPath` defaults to the resolved cost-usage cache dir.
 */
export function loadCachedScan(
  provider: CostProvider,
  historyDays: number,
  fingerprint: string,
  cacheDirPath: string = costCacheDir(),
): { report: DailyReport; projects: ProjectBreakdown[] } | null {
  const path = cacheFilePath(provider, cacheDirPath);
  if (!existsSync(path)) return null;
  let parsed: CachedScan;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as CachedScan;
  } catch {
    return null;
  }
  if (parsed.version !== CACHE_VERSION) return null;
  if (parsed.historyDays !== historyDays) return null;
  if (parsed.fingerprint !== fingerprint) return null;
  return { report: parsed.report, projects: parsed.projects ?? [] };
}

/** Persist a scan result for later reuse. Best-effort; failures are swallowed. */
export function saveCachedScan(
  provider: CostProvider,
  historyDays: number,
  fingerprint: string,
  report: DailyReport,
  projects: ProjectBreakdown[],
  cacheDirPath: string = costCacheDir(),
): void {
  try {
    if (!existsSync(cacheDirPath)) mkdirSync(cacheDirPath, { recursive: true });
    const payload: CachedScan = { version: CACHE_VERSION, historyDays, fingerprint, report, projects };
    writeFileSync(cacheFilePath(provider, cacheDirPath), JSON.stringify(payload), { encoding: "utf8" });
  } catch {
    // caching is an optimization; never fatal
  }
}
