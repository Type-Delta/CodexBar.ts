// Provider descriptor registry — the ordered set of ported providers plus name resolution.
//
// Ported providers (PORT_PLAN §6-SliceC): Claude (reference), Codex, OpenRouter. `both` selects the
// primary providers (Claude + Codex); `all` selects everything registered here. Unregistered ids
// are resolved as `undefined` so the query layer can error with ExitCode.providerMissing.
// Owned by Slice C.

import type { ProviderDescriptor } from "../core/contracts.ts";
import { claudeDescriptor } from "./claude/descriptor.ts";
import { codexDescriptor } from "./codex/descriptor.ts";
import { openRouterDescriptor } from "./openrouter/descriptor.ts";

const DEFAULT_DESCRIPTORS: readonly ProviderDescriptor[] = [
  claudeDescriptor,
  codexDescriptor,
  openRouterDescriptor,
];

/** An ordered registry of provider descriptors with id/cli-name lookup. */
export class ProviderRegistry {
  private readonly ordered: ProviderDescriptor[];
  private readonly byId = new Map<string, ProviderDescriptor>();
  private readonly byCliName = new Map<string, ProviderDescriptor>();

  constructor(descriptors: readonly ProviderDescriptor[] = DEFAULT_DESCRIPTORS) {
    this.ordered = [...descriptors];
    for (const descriptor of this.ordered) {
      this.byId.set(descriptor.id, descriptor);
      for (const name of descriptor.cliNames) this.byCliName.set(name, descriptor);
    }
  }

  /** All registered descriptors, in registration order. */
  all(): ProviderDescriptor[] {
    return [...this.ordered];
  }

  /** Look up strictly by config/provider id. */
  get(id: string): ProviderDescriptor | undefined {
    return this.byId.get(id);
  }

  /** Resolve by id first, then by CLI name/alias (mirrors Swift `cliNameMap`). */
  resolve(nameOrId: string): ProviderDescriptor | undefined {
    return this.byId.get(nameOrId) ?? this.byCliName.get(nameOrId);
  }

  /** Providers included by `--provider both`. */
  primaries(): ProviderDescriptor[] {
    return this.ordered.filter((descriptor) => descriptor.isPrimaryProvider);
  }

  /** Map of every CLI name/alias → provider id. */
  cliNameMap(): Record<string, string> {
    const map: Record<string, string> = {};
    for (const descriptor of this.ordered) {
      for (const name of descriptor.cliNames) map[name] = descriptor.id;
    }
    return map;
  }
}

/** The process-wide registry of ported providers. */
export const defaultRegistry = new ProviderRegistry();
