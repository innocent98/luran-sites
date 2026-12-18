import assert from "node:assert/strict";
import { test } from "node:test";
import { contrastRatio, isLargeText, over, parseColor, requiredRatio } from "./color";

test("parseColor handles rgb, rgba, hex, srgb() and transparent", () => {
  assert.deepEqual(parseColor("rgb(10, 20, 30)"), { r: 10, g: 20, b: 30, a: 1 });
  assert.deepEqual(parseColor("rgba(10, 20, 30, 0.5)"), { r: 10, g: 20, b: 30, a: 0.5 });
  assert.deepEqual(parseColor("#fff"), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseColor("#0e1114"), { r: 14, g: 17, b: 20, a: 1 });
  assert.deepEqual(parseColor("transparent"), { r: 0, g: 0, b: 0, a: 0 });
  const s = parseColor("color(srgb 1 0.5 0 / 0.25)")!;
  assert.equal(Math.round(s.g), 128);
  assert.equal(s.a, 0.25);
  assert.equal(parseColor("oklch(0.5 0.1 20)"), null);
  assert.equal(parseColor(null), null);
});

test("contrastRatio matches the WCAG reference values", () => {
  assert.equal(Math.round(contrastRatio({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 })), 21);
  assert.equal(contrastRatio({ r: 255, g: 255, b: 255 }, { r: 255, g: 255, b: 255 }), 1);
  // #767676 on white is the classic AA boundary (4.54:1)
  const r = contrastRatio({ r: 0x76, g: 0x76, b: 0x76 }, { r: 255, g: 255, b: 255 });
  assert.ok(r > 4.5 && r < 4.6, String(r));
});

test("over blends alpha", () => {
  const c = over({ r: 255, g: 0, b: 0, a: 0.5 }, { r: 0, g: 0, b: 255, a: 1 });
  assert.equal(Math.round(c.r), 128);
  assert.equal(Math.round(c.b), 128);
  assert.equal(c.a, 1);
});

test("large text thresholds", () => {
  assert.equal(isLargeText(24, 400), true);
  assert.equal(isLargeText(19, 700), true);
  assert.equal(isLargeText(19, 400), false);
  assert.equal(requiredRatio(16, 400), 4.5);
  assert.equal(requiredRatio(32, 400), 3);
});
