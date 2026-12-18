/**
 * USD per 1M tokens (input, output). Cached-input discounts are ignored (conservative upper bound).
 * Sources: gpt-6-luna from the Luran backend config comment (app/core/config.py, 2026-11); the
 * others are OpenAI list prices as known on 2026-12-18 and are MARKED ESTIMATES in the eval report.
 */
export const PRICES: Record<string, { in: number; out: number; estimate: boolean }> = {
  "gpt-6-luna": { in: 0.1, out: 0.5, estimate: false },
  "gpt-4.1-mini": { in: 0.4, out: 1.6, estimate: true },
  "gpt-4.1": { in: 2.0, out: 8.0, estimate: true },
  // Anthropic list price from platform.claude.com/docs/en/about-claude/pricing (2026-12-18), not an estimate
  "claude-sonnet-5-5": { in: 2.0, out: 10.0, estimate: false },
  "gpt-5.4-mini": { in: 0.25, out: 2.0, estimate: true },
};

export function costUsd(model: string, inputTokens: number, outputTokens: number): number | null {
  const p = PRICES[model];
  if (!p) return null;
  return (inputTokens * p.in + outputTokens * p.out) / 1_000_000;
}
