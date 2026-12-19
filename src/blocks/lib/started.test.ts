import { test } from "node:test";
import assert from "node:assert/strict";
import { MIN_FILL_MS, REFRESH_AFTER_MS, startedPlan } from "./started";

const held = (at: number) => ({ token: "1766142000.AAAAAAAAAAAAAAAAAAAAAA", at });

test("no time yet: ask for one, then wait out the minimum", () => {
  assert.deepEqual(startedPlan(null, 1000), { mint: true, waitMs: MIN_FILL_MS });
});

test("a fresh time: a very fast submit waits for what is left, a slower one sends at once", () => {
  assert.deepEqual(startedPlan(held(1000), 1000), { mint: false, waitMs: MIN_FILL_MS });
  assert.deepEqual(startedPlan(held(1000), 2000), { mint: false, waitMs: MIN_FILL_MS - 1000 });
  assert.deepEqual(startedPlan(held(1000), 1000 + MIN_FILL_MS), { mint: false, waitMs: 0 });
  assert.deepEqual(startedPlan(held(1000), 60_000), { mint: false, waitMs: 0 });
});

test("an old time is replaced before the API's 2 hour limit, and the new one is waited out too", () => {
  assert.equal(startedPlan(held(0), REFRESH_AFTER_MS - 1).mint, false);
  assert.deepEqual(startedPlan(held(0), REFRESH_AFTER_MS), { mint: true, waitMs: MIN_FILL_MS });
  assert.ok(REFRESH_AFTER_MS <= 60 * 60 * 1000, "must refresh well before the API's 2 hour limit");
  assert.ok(MIN_FILL_MS >= 3000, "the API's 2 s is counted in whole seconds on both ends: keep a full second of margin");
});
