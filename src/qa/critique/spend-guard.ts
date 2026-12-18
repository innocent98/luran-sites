/**
 * Spend guard for the paid critique eval (scripts/qa-critique-eval.ts). Written after a run whose judge model cost
 * about 2.7x the price I had guessed: nothing paid may start without an estimate, and nothing expensive without an
 * explicit flag. Prices are USD per 1M tokens; `estimate: true` in pricing.ts means not an official price.
 */
import { PRICES } from "../../edit/pricing";

/** The judge when nothing else is asked for. Deliberately cheap; `QA_JUDGE_MODEL` is NOT honoured any more. */
export const DEFAULT_JUDGE = "gpt-6-luna";
/** Any run (or judge) estimated above this needs explicit approval on the command line. */
export const APPROVAL_THRESHOLD_USD = 0.5;

/** Rough per-call token sizes measured in the v2 runs (docs/qa/spend.md): critic round, judge call. */
export const CRITIC_CALL = { in: 12_000, out: 700, roundsPerLoop: 1.5 };
export const JUDGE_CALL = { in: 8_000, out: 300 };

/** gpt-5.5 as billed on the OpenAI dashboard: $3.41 for about 936k input + 21k output tokens logged, i.e. about 2.5x my first guess. Derived, not an official price. */
const DASHBOARD_PRICES: Record<string, { in: number; out: number }> = { "gpt-5.5": { in: 3.1, out: 24.5 } };

export function priceOf(model: string): { in: number; out: number } | null {
  return PRICES[model] ?? DASHBOARD_PRICES[model] ?? null;
}

const callUsd = (model: string, c: { in: number; out: number }): number | null => {
  const p = priceOf(model);
  return p ? (c.in * p.in + c.out * p.out) / 1e6 : null;
};

export type SpendEstimate = { totalUsd: number | null; judgeUsd: number | null; unknownModels: string[] };

/** Estimated cost of `loops` critique loops per model, each followed by one judge call. A null total means an unpriced model. */
export function estimateRun(models: string[], loops: number, judge: string): SpendEstimate {
  const unknown = new Set<string>();
  let critic = 0;
  for (const m of models) {
    const c = callUsd(m, CRITIC_CALL);
    if (c === null) unknown.add(m);
    else critic += c * CRITIC_CALL.roundsPerLoop * loops;
  }
  const j = callUsd(judge, JUDGE_CALL);
  if (j === null) unknown.add(judge);
  const judgeUsd = j === null ? null : j * loops * models.length;
  const unknownModels = [...unknown];
  return { totalUsd: unknownModels.length ? null : critic + (judgeUsd ?? 0), judgeUsd, unknownModels };
}

export type GuardInput = { models: string[]; loops: number; judgeFlag?: string; approveUsd?: number };
export type GuardResult = { ok: true; judge: string; estimate: SpendEstimate } | { ok: false; reason: string; estimate?: SpendEstimate };

/** Decides whether a paid run may start. Pure, so it is unit tested. */
export function checkSpend(input: GuardInput): GuardResult {
  const judge = input.judgeFlag ?? DEFAULT_JUDGE;
  const est = estimateRun(input.models, input.loops, judge);
  if (est.unknownModels.length) {
    if (input.approveUsd === undefined) return { ok: false, estimate: est, reason: `no price known for ${est.unknownModels.join(", ")}; add it to src/edit/pricing.ts or pass --approve-usd <n>` };
    return { ok: true, judge, estimate: est };
  }
  // a judge other than the cheap default is always a deliberate choice: --judge AND --approve-usd when it is expensive
  const perJudgedLoop = callUsd(judge, JUDGE_CALL)!;
  if (judge !== DEFAULT_JUDGE && perJudgedLoop * 20 > APPROVAL_THRESHOLD_USD && input.approveUsd === undefined) {
    return { ok: false, estimate: est, reason: `judge ${judge} costs about $${(perJudgedLoop * 20).toFixed(2)} per 20 judged loops; --approve-usd <n> is needed` };
  }
  if (est.totalUsd! > APPROVAL_THRESHOLD_USD && (input.approveUsd === undefined || input.approveUsd < est.totalUsd!)) {
    return { ok: false, estimate: est, reason: `estimated $${est.totalUsd!.toFixed(2)} is above $${APPROVAL_THRESHOLD_USD}; get the lead's OK, then pass --approve-usd ${Math.ceil(est.totalUsd! * 100) / 100}` };
  }
  return { ok: true, judge, estimate: est };
}
