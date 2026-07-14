// Per-model USD pricing tables + cost formulas — direct port of `CostUsagePricing.swift`
// (built-in Claude + Codex tables; models.dev live pricing is out of scope for the port).
//
// Rates are USD per token. Owned by Slice D.

interface CodexPricing {
  inputCostPerToken: number;
  outputCostPerToken: number;
  cacheReadInputCostPerToken: number | null;
  displayLabel: string | null;
  thresholdTokens?: number | null;
  inputCostPerTokenAboveThreshold?: number | null;
  outputCostPerTokenAboveThreshold?: number | null;
  cacheReadInputCostPerTokenAboveThreshold?: number | null;
}

interface ClaudePricing {
  inputCostPerToken: number;
  outputCostPerToken: number;
  cacheCreationInputCostPerToken: number;
  cacheReadInputCostPerToken: number;
  thresholdTokens?: number | null;
  inputCostPerTokenAboveThreshold?: number | null;
  outputCostPerTokenAboveThreshold?: number | null;
  cacheCreationInputCostPerTokenAboveThreshold?: number | null;
  cacheReadInputCostPerTokenAboveThreshold?: number | null;
}

const CODEX: Record<string, CodexPricing> = {
  "gpt-5": { inputCostPerToken: 1.25e-6, outputCostPerToken: 1e-5, cacheReadInputCostPerToken: 1.25e-7, displayLabel: null },
  "gpt-5-codex": { inputCostPerToken: 1.25e-6, outputCostPerToken: 1e-5, cacheReadInputCostPerToken: 1.25e-7, displayLabel: null },
  "gpt-5-mini": { inputCostPerToken: 2.5e-7, outputCostPerToken: 2e-6, cacheReadInputCostPerToken: 2.5e-8, displayLabel: null },
  "gpt-5-nano": { inputCostPerToken: 5e-8, outputCostPerToken: 4e-7, cacheReadInputCostPerToken: 5e-9, displayLabel: null },
  "gpt-5-pro": { inputCostPerToken: 1.5e-5, outputCostPerToken: 1.2e-4, cacheReadInputCostPerToken: null, displayLabel: null },
  "gpt-5.1": { inputCostPerToken: 1.25e-6, outputCostPerToken: 1e-5, cacheReadInputCostPerToken: 1.25e-7, displayLabel: null },
  "gpt-5.1-codex": { inputCostPerToken: 1.25e-6, outputCostPerToken: 1e-5, cacheReadInputCostPerToken: 1.25e-7, displayLabel: null },
  "gpt-5.1-codex-max": { inputCostPerToken: 1.25e-6, outputCostPerToken: 1e-5, cacheReadInputCostPerToken: 1.25e-7, displayLabel: null },
  "gpt-5.1-codex-mini": { inputCostPerToken: 2.5e-7, outputCostPerToken: 2e-6, cacheReadInputCostPerToken: 2.5e-8, displayLabel: null },
  "gpt-5.2": { inputCostPerToken: 1.75e-6, outputCostPerToken: 1.4e-5, cacheReadInputCostPerToken: 1.75e-7, displayLabel: null },
  "gpt-5.2-codex": { inputCostPerToken: 1.75e-6, outputCostPerToken: 1.4e-5, cacheReadInputCostPerToken: 1.75e-7, displayLabel: null },
  "gpt-5.2-pro": { inputCostPerToken: 2.1e-5, outputCostPerToken: 1.68e-4, cacheReadInputCostPerToken: null, displayLabel: null },
  "gpt-5.3-codex": { inputCostPerToken: 1.75e-6, outputCostPerToken: 1.4e-5, cacheReadInputCostPerToken: 1.75e-7, displayLabel: null },
  "gpt-5.3-codex-spark": { inputCostPerToken: 0, outputCostPerToken: 0, cacheReadInputCostPerToken: 0, displayLabel: "Research Preview" },
  "gpt-5.4": {
    inputCostPerToken: 2.5e-6, outputCostPerToken: 1.5e-5, cacheReadInputCostPerToken: 2.5e-7, displayLabel: null,
    thresholdTokens: 272_000, inputCostPerTokenAboveThreshold: 5e-6, outputCostPerTokenAboveThreshold: 2.25e-5,
    cacheReadInputCostPerTokenAboveThreshold: 5e-7,
  },
  "gpt-5.4-mini": { inputCostPerToken: 7.5e-7, outputCostPerToken: 4.5e-6, cacheReadInputCostPerToken: 7.5e-8, displayLabel: null },
  "gpt-5.4-nano": { inputCostPerToken: 2e-7, outputCostPerToken: 1.25e-6, cacheReadInputCostPerToken: 2e-8, displayLabel: null },
  "gpt-5.4-pro": { inputCostPerToken: 3e-5, outputCostPerToken: 1.8e-4, cacheReadInputCostPerToken: null, displayLabel: null },
  "gpt-5.5": {
    inputCostPerToken: 5e-6, outputCostPerToken: 3e-5, cacheReadInputCostPerToken: 5e-7, displayLabel: null,
    thresholdTokens: 272_000, inputCostPerTokenAboveThreshold: 1e-5, outputCostPerTokenAboveThreshold: 4.5e-5,
    cacheReadInputCostPerTokenAboveThreshold: 1e-6,
  },
  "gpt-5.5-pro": { inputCostPerToken: 3e-5, outputCostPerToken: 1.8e-4, cacheReadInputCostPerToken: null, displayLabel: null },
};

const CLAUDE: Record<string, ClaudePricing> = {
  "claude-fable-5": { inputCostPerToken: 1e-5, outputCostPerToken: 5e-5, cacheCreationInputCostPerToken: 1.25e-5, cacheReadInputCostPerToken: 1e-6 },
  "claude-haiku-4-5-20251001": { inputCostPerToken: 1e-6, outputCostPerToken: 5e-6, cacheCreationInputCostPerToken: 1.25e-6, cacheReadInputCostPerToken: 1e-7 },
  "claude-haiku-4-5": { inputCostPerToken: 1e-6, outputCostPerToken: 5e-6, cacheCreationInputCostPerToken: 1.25e-6, cacheReadInputCostPerToken: 1e-7 },
  "claude-opus-4-5-20251101": { inputCostPerToken: 5e-6, outputCostPerToken: 2.5e-5, cacheCreationInputCostPerToken: 6.25e-6, cacheReadInputCostPerToken: 5e-7 },
  "claude-opus-4-5": { inputCostPerToken: 5e-6, outputCostPerToken: 2.5e-5, cacheCreationInputCostPerToken: 6.25e-6, cacheReadInputCostPerToken: 5e-7 },
  "claude-opus-4-6-20260205": { inputCostPerToken: 5e-6, outputCostPerToken: 2.5e-5, cacheCreationInputCostPerToken: 6.25e-6, cacheReadInputCostPerToken: 5e-7 },
  "claude-opus-4-6": { inputCostPerToken: 5e-6, outputCostPerToken: 2.5e-5, cacheCreationInputCostPerToken: 6.25e-6, cacheReadInputCostPerToken: 5e-7 },
  "claude-opus-4-7": { inputCostPerToken: 5e-6, outputCostPerToken: 2.5e-5, cacheCreationInputCostPerToken: 6.25e-6, cacheReadInputCostPerToken: 5e-7 },
  "claude-opus-4-8": { inputCostPerToken: 5e-6, outputCostPerToken: 2.5e-5, cacheCreationInputCostPerToken: 6.25e-6, cacheReadInputCostPerToken: 5e-7 },
  "claude-sonnet-4-5": {
    inputCostPerToken: 3e-6, outputCostPerToken: 1.5e-5, cacheCreationInputCostPerToken: 3.75e-6, cacheReadInputCostPerToken: 3e-7,
    thresholdTokens: 200_000, inputCostPerTokenAboveThreshold: 6e-6, outputCostPerTokenAboveThreshold: 2.25e-5,
    cacheCreationInputCostPerTokenAboveThreshold: 7.5e-6, cacheReadInputCostPerTokenAboveThreshold: 6e-7,
  },
  "claude-sonnet-4-6": { inputCostPerToken: 3e-6, outputCostPerToken: 1.5e-5, cacheCreationInputCostPerToken: 3.75e-6, cacheReadInputCostPerToken: 3e-7 },
  "claude-sonnet-4-5-20250929": {
    inputCostPerToken: 3e-6, outputCostPerToken: 1.5e-5, cacheCreationInputCostPerToken: 3.75e-6, cacheReadInputCostPerToken: 3e-7,
    thresholdTokens: 200_000, inputCostPerTokenAboveThreshold: 6e-6, outputCostPerTokenAboveThreshold: 2.25e-5,
    cacheCreationInputCostPerTokenAboveThreshold: 7.5e-6, cacheReadInputCostPerTokenAboveThreshold: 6e-7,
  },
  "claude-opus-4-20250514": { inputCostPerToken: 1.5e-5, outputCostPerToken: 7.5e-5, cacheCreationInputCostPerToken: 1.875e-5, cacheReadInputCostPerToken: 1.5e-6 },
  "claude-opus-4-1": { inputCostPerToken: 1.5e-5, outputCostPerToken: 7.5e-5, cacheCreationInputCostPerToken: 1.875e-5, cacheReadInputCostPerToken: 1.5e-6 },
  "claude-sonnet-4-20250514": {
    inputCostPerToken: 3e-6, outputCostPerToken: 1.5e-5, cacheCreationInputCostPerToken: 3.75e-6, cacheReadInputCostPerToken: 3e-7,
    thresholdTokens: 200_000, inputCostPerTokenAboveThreshold: 6e-6, outputCostPerTokenAboveThreshold: 2.25e-5,
    cacheCreationInputCostPerTokenAboveThreshold: 7.5e-6, cacheReadInputCostPerTokenAboveThreshold: 6e-7,
  },
};

// Long-context rates applied only to entries logged before the full-context standard-pricing cutoff.
const CLAUDE_FULL_CONTEXT_STANDARD_PRICING_CUTOFF = new Date(1_773_360_000 * 1000);
const CLAUDE_HISTORICAL_LONG_CONTEXT: Record<string, ClaudePricing> = {
  "claude-opus-4-6": {
    inputCostPerToken: 5e-6, outputCostPerToken: 2.5e-5, cacheCreationInputCostPerToken: 6.25e-6, cacheReadInputCostPerToken: 5e-7,
    thresholdTokens: 200_000, inputCostPerTokenAboveThreshold: 1e-5, outputCostPerTokenAboveThreshold: 3.75e-5,
    cacheCreationInputCostPerTokenAboveThreshold: 1.25e-5, cacheReadInputCostPerTokenAboveThreshold: 1e-6,
  },
  "claude-sonnet-4-6": {
    inputCostPerToken: 3e-6, outputCostPerToken: 1.5e-5, cacheCreationInputCostPerToken: 3.75e-6, cacheReadInputCostPerToken: 3e-7,
    thresholdTokens: 200_000, inputCostPerTokenAboveThreshold: 6e-6, outputCostPerTokenAboveThreshold: 2.25e-5,
    cacheCreationInputCostPerTokenAboveThreshold: 7.5e-6, cacheReadInputCostPerTokenAboveThreshold: 6e-7,
  },
};

/** Canonicalize a Codex/OpenAI model id to a pricing-table key. */
export function normalizeCodexModel(raw: string): string {
  let trimmed = raw.trim();
  if (trimmed.startsWith("openai/")) trimmed = trimmed.slice("openai/".length);
  if (CODEX[trimmed] != null) return trimmed;
  const dated = trimmed.match(/-\d{4}-\d{2}-\d{2}$/);
  if (dated) {
    const base = trimmed.slice(0, dated.index);
    if (CODEX[base] != null) return base;
  }
  return trimmed;
}

/** Canonicalize a Claude model id to a pricing-table key. */
export function normalizeClaudeModel(raw: string): string {
  let trimmed = raw.trim();
  if (trimmed.startsWith("anthropic.")) trimmed = trimmed.slice("anthropic.".length);

  const lastDot = trimmed.lastIndexOf(".");
  if (lastDot >= 0 && trimmed.includes("claude-")) {
    const tail = trimmed.slice(lastDot + 1);
    if (tail.startsWith("claude-")) trimmed = tail;
  }
  trimmed = trimmed.replace(/-v\d+:\d+$/, "");

  const dated = trimmed.match(/-\d{8}$/);
  if (dated) {
    const base = trimmed.slice(0, dated.index);
    if (CLAUDE[base] != null) return base;
  }
  return trimmed;
}

function codexCostForPricing(
  pricing: CodexPricing,
  inputTokens: number,
  cachedInputTokens: number,
  outputTokens: number,
): number {
  const cached = Math.min(Math.max(0, cachedInputTokens), Math.max(0, inputTokens));
  const nonCached = Math.max(0, inputTokens - cached);
  const cachedRate = pricing.cacheReadInputCostPerToken ?? pricing.inputCostPerToken;

  const usesLong = pricing.thresholdTokens != null ? Math.max(0, inputTokens) > pricing.thresholdTokens : false;
  const inputRate = usesLong ? pricing.inputCostPerTokenAboveThreshold ?? pricing.inputCostPerToken : pricing.inputCostPerToken;
  const cachedInputRate = usesLong
    ? pricing.cacheReadInputCostPerTokenAboveThreshold ?? pricing.cacheReadInputCostPerToken ?? inputRate
    : cachedRate;
  const outputRate = usesLong ? pricing.outputCostPerTokenAboveThreshold ?? pricing.outputCostPerToken : pricing.outputCostPerToken;

  return nonCached * inputRate + cached * cachedInputRate + Math.max(0, outputTokens) * outputRate;
}

/**
 * Estimated USD cost of a Codex/OpenAI turn. `inputTokens` is the full prompt size with
 * `cachedInputTokens` as a subset. Returns null for unknown models.
 */
export function codexCostUSD(
  model: string,
  inputTokens: number,
  cachedInputTokens: number,
  outputTokens: number,
): number | null {
  const pricing = CODEX[normalizeCodexModel(model)];
  if (pricing == null) return null;
  return codexCostForPricing(pricing, inputTokens, cachedInputTokens, outputTokens);
}

interface ClaudeCostTokens {
  input: number;
  cacheRead: number;
  cacheCreation: number;
  cacheCreation1h: number;
  output: number;
}

function claudeCostForPricing(pricing: ClaudePricing, tokens: ClaudeCostTokens): number {
  const input = Math.max(0, tokens.input);
  const cacheRead = Math.max(0, tokens.cacheRead);
  const cacheCreationTotal = Math.max(0, tokens.cacheCreation);
  const cacheCreation1h = Math.min(Math.max(0, tokens.cacheCreation1h), cacheCreationTotal);
  const cacheCreation5m = cacheCreationTotal - cacheCreation1h;

  const usesLong = pricing.thresholdTokens != null ? input + cacheRead + cacheCreationTotal > pricing.thresholdTokens : false;
  const inputRate = usesLong ? pricing.inputCostPerTokenAboveThreshold ?? pricing.inputCostPerToken : pricing.inputCostPerToken;
  const cacheReadRate = usesLong
    ? pricing.cacheReadInputCostPerTokenAboveThreshold ?? pricing.cacheReadInputCostPerToken
    : pricing.cacheReadInputCostPerToken;
  const cacheCreation5mRate = usesLong
    ? pricing.cacheCreationInputCostPerTokenAboveThreshold ?? pricing.cacheCreationInputCostPerToken
    : pricing.cacheCreationInputCostPerToken;
  const outputRate = usesLong ? pricing.outputCostPerTokenAboveThreshold ?? pricing.outputCostPerToken : pricing.outputCostPerToken;

  return (
    input * inputRate +
    cacheRead * cacheReadRate +
    cacheCreation5m * cacheCreation5mRate +
    cacheCreation1h * inputRate * 2 +
    Math.max(0, tokens.output) * outputRate
  );
}

/** Estimated USD cost of a Claude turn. Returns null for unknown models. */
export function claudeCostUSD(
  model: string,
  inputTokens: number,
  cacheReadInputTokens: number,
  cacheCreationInputTokens: number,
  outputTokens: number,
  cacheCreationInputTokens1h = 0,
  pricingDate: Date | null = null,
): number | null {
  const key = normalizeClaudeModel(model);
  const tokens: ClaudeCostTokens = {
    input: inputTokens,
    cacheRead: cacheReadInputTokens,
    cacheCreation: cacheCreationInputTokens,
    cacheCreation1h: cacheCreationInputTokens1h,
    output: outputTokens,
  };

  const historical = CLAUDE_HISTORICAL_LONG_CONTEXT[key];
  const current = CLAUDE[key];
  if (pricingDate != null && historical != null && current != null) {
    const pricing = pricingDate < CLAUDE_FULL_CONTEXT_STANDARD_PRICING_CUTOFF ? historical : current;
    return claudeCostForPricing(pricing, tokens);
  }
  if (current == null) return null;
  return claudeCostForPricing(current, tokens);
}
