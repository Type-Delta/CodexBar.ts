// Shared JSON stringification — mirrors Swift's `CLIErrorReporting.encodeJSON` output formatting.
//
// Swift (CLIErrorReporting.swift:75): `encoder.outputFormatting = pretty ? [.prettyPrinted,
// .sortedKeys] : []`. So the CLI's PRETTY output has alphabetically-sorted keys at every level,
// while COMPACT output preserves the encoder's declaration/insertion order. This helper is the
// single source of truth for that behaviour and is routed through by every command that emits JSON
// (`usage`, `cost`, `config`, `diagnose`).
//
// FROZEN CONTRACT (PORT_PLAN §5). Owned by Slice A.

/**
 * Recursively sort object keys alphabetically; arrays keep their element order. Primitives (and
 * `null`) are returned as-is. Mirrors Foundation `JSONEncoder`'s `.sortedKeys` for the ASCII keys
 * this port emits (JS `Array#sort` uses UTF-16 code-unit order, which matches ASCII byte order).
 */
function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = sortKeysDeep(record[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Stringify a value the way the Swift CLI does:
 * - `pretty === true`  → 2-space indented with recursively **sorted** keys (`.prettyPrinted` +
 *   `.sortedKeys`).
 * - `pretty === false` → compact, preserving **insertion order** (empty `outputFormatting`).
 */
export function stringifyJSON(value: unknown, pretty: boolean): string {
  return pretty ? JSON.stringify(sortKeysDeep(value), null, 2) : JSON.stringify(value);
}
