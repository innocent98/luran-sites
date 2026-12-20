// Run: npx tsx --test src/blocks/client/luran.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { openLuranChat } from "./luran";

const g = globalThis as unknown as { window?: unknown };

test("openLuranChat passes the prompt to Luran.open, and says false when the widget is not up", () => {
  const calls: unknown[] = [];
  g.window = { Luran: { isInitialized: () => true, open: (o: unknown) => calls.push(o) } };
  assert.equal(openLuranChat("Hi there"), true);
  assert.equal(openLuranChat(), true);
  assert.deepEqual(calls, [{ prompt: "Hi there" }, undefined]);
  g.window = { Luran: { isInitialized: () => false, open: () => assert.fail("must not open") } };
  assert.equal(openLuranChat("x"), false);
  g.window = {};
  assert.equal(openLuranChat("x"), false);
  g.window = { Luran: { isInitialized: () => true, open: () => { throw new Error("boom"); } } };
  assert.equal(openLuranChat("x"), false);
  delete g.window;
});
