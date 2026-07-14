// stderr logger: text or JSONL output, level-gated.
//
// Levels mirror the Swift CLI `--log-level` set. Owned by Slice A.

export type LogLevel = "trace" | "verbose" | "debug" | "info" | "warning" | "error" | "critical";

const LEVEL_ORDER: Record<LogLevel, number> = {
  trace: 0,
  verbose: 1,
  debug: 2,
  info: 3,
  warning: 4,
  error: 5,
  critical: 6,
};

/** Parse a `--log-level` string; returns null for unknown values. */
export function parseLogLevel(raw: string | null | undefined): LogLevel | null {
  if (raw == null) return null;
  const value = raw.trim().toLowerCase();
  return value in LEVEL_ORDER ? (value as LogLevel) : null;
}

export interface LoggerOptions {
  level?: LogLevel;
  /** Emit machine-readable JSONL instead of human text. */
  json?: boolean;
  /** Sink for a formatted line (without trailing newline). Defaults to stderr. */
  stream?: (line: string) => void;
}

export class Logger {
  private level: LogLevel;
  private readonly json: boolean;
  private readonly sink: (line: string) => void;

  constructor(opts: LoggerOptions = {}) {
    this.level = opts.level ?? "info";
    this.json = opts.json ?? false;
    this.sink =
      opts.stream ??
      ((line: string) => {
        process.stderr.write(`${line}\n`);
      });
  }

  setLevel(level: LogLevel): void {
    this.level = level;
  }

  isEnabled(level: LogLevel): boolean {
    return LEVEL_ORDER[level] >= LEVEL_ORDER[this.level];
  }

  log(level: LogLevel, message: string, fields?: Record<string, unknown>): void {
    if (!this.isEnabled(level)) return;
    if (this.json) {
      const record: Record<string, unknown> = {
        time: new Date().toISOString(),
        level,
        message,
        ...(fields ?? {}),
      };
      this.sink(JSON.stringify(record));
    } else {
      const suffix = fields && Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : "";
      this.sink(`[${level}] ${message}${suffix}`);
    }
  }

  trace(message: string, fields?: Record<string, unknown>): void {
    this.log("trace", message, fields);
  }
  verbose(message: string, fields?: Record<string, unknown>): void {
    this.log("verbose", message, fields);
  }
  debug(message: string, fields?: Record<string, unknown>): void {
    this.log("debug", message, fields);
  }
  info(message: string, fields?: Record<string, unknown>): void {
    this.log("info", message, fields);
  }
  warning(message: string, fields?: Record<string, unknown>): void {
    this.log("warning", message, fields);
  }
  error(message: string, fields?: Record<string, unknown>): void {
    this.log("error", message, fields);
  }
  critical(message: string, fields?: Record<string, unknown>): void {
    this.log("critical", message, fields);
  }
}

/** Convenience factory. */
export function createLogger(opts: LoggerOptions = {}): Logger {
  return new Logger(opts);
}
