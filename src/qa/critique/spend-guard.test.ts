import assert from "node:assert/strict";
import { test } from "node:test";
import { checkSpend, DEFAULT_JUDGE, estimateRun } from "./spend-guard";

test("the default judge is the cheap model and a luna-only run passes without flags", () => {
  assert.equal(DEFAULT_JUDGE, "gpt-6-luna");
  const r = checkSpend({ models: ["gpt-6-luna"], loops: 34 });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.judge, "gpt-6-luna");
  assert.ok(estimateRun(["gpt-6-luna"], 34, "gpt-6-luna").totalUsd! < 0.5);
});

test("an expensive judge cannot be picked without --judge and --approve-usd", () => {
  const withFlag = checkSpend({ models: ["gpt-6-luna"], loops: 5, judgeFlag: "gpt-5.5" });
  assert.equal(withFlag.ok, false);
  const approved = checkSpend({ models: ["gpt-6-luna"], loops: 5, judgeFlag: "gpt-5.5", approveUsd: 1 });
  assert.equal(approved.ok, true);
});

test("a run estimated above $0.50 is refused until --approve-usd covers the estimate", () => {
  const big = checkSpend({ models: ["gpt-4.1"], loops: 34 });
  assert.equal(big.ok, false);
  assert.match((big as { reason: string }).reason, /above \$0\.5/);
  assert.equal(checkSpend({ models: ["gpt-4.1"], loops: 34, approveUsd: 0.1 }).ok, false);
  assert.equal(checkSpend({ models: ["gpt-4.1"], loops: 34, approveUsd: 5 }).ok, true);
});

test("an unpriced model is refused rather than assumed free", () => {
  const r = checkSpend({ models: ["some-new-model"], loops: 1 });
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /no price known/);
});

test("the estimate for gpt-4.1 over 34 loops is in the range the dashboard confirmed ($2.29 for 2 runs)", () => {
  const e = estimateRun(["gpt-4.1"], 34, "gpt-6-luna").totalUsd!;
  assert.ok(e > 0.8 && e < 2.5, String(e));
});
