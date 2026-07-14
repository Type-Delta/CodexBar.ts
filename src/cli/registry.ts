// Frozen command table. Written once in Slice A and never edited again.
// Imports every command module by fixed path so downstream slices only rewrite the stub bodies.

import type { CommandModule } from "../core/contracts.ts";
import { command as usage } from "../commands/usage.ts";
import { command as cards } from "../commands/cards.ts";
import { command as cost } from "../commands/cost.ts";
import { command as sessions } from "../commands/sessions.ts";
import { command as serve } from "../commands/serve.ts";
import { command as config } from "../commands/config.ts";
import { command as cache } from "../commands/cache.ts";
import { command as diagnose } from "../commands/diagnose.ts";

/** All registered commands, in help/display order. `usage` is the default command. */
export const commands: readonly CommandModule[] = [
  usage,
  cards,
  cost,
  sessions,
  serve,
  config,
  cache,
  diagnose,
];

/** Lookup by top-level command name (`path[0]`). */
export const commandByName: ReadonlyMap<string, CommandModule> = new Map(
  commands.map((command) => [command.path[0] ?? "", command] as const),
);

/** Resolve a command from an argv vector by its leading token, or null if unknown. */
export function findCommand(argv: readonly string[]): CommandModule | null {
  const name = argv[0];
  if (name == null) return null;
  return commandByName.get(name) ?? null;
}
