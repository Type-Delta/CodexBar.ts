// CLI I/O primitives: exit codes, typed errors, and output preferences.
//
// FROZEN CONTRACT (PORT_PLAN §5). Owned by Slice A.

/** Process exit codes. Mirrors Swift `CLIExitCode` (renamed members per PORT_PLAN §5). */
export enum ExitCode {
  success = 0,
  failure = 1,
  providerMissing = 2,
  parseFailure = 3,
  timeout = 4,
}

/** A CLI-level error carrying the exit code the process should terminate with. */
export class CLIError extends Error {
  readonly code: ExitCode;
  readonly provider?: string;

  constructor(message: string, code: ExitCode, provider?: string) {
    super(message);
    this.name = "CLIError";
    this.code = code;
    this.provider = provider;
  }
}

/** Output preferences resolved from global flags (`--json-only`, `--json-output`, `--no-color`, `--pretty`). */
export interface OutputPrefs {
  jsonOnly: boolean;
  jsonLogs: boolean;
  useColor: boolean;
  pretty: boolean;
}

/** Sensible defaults for `OutputPrefs`. */
export function defaultOutputPrefs(): OutputPrefs {
  return { jsonOnly: false, jsonLogs: false, useColor: true, pretty: false };
}
