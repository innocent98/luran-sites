import assert from "node:assert/strict";
import { test } from "node:test";
import { isBlocked, mergeFindings, summarize } from "./report";
import type { Finding } from "./types";

const f = (over: Partial<Finding>): Finding => ({ code: "QA_OVERFLOW_X", severity: "error", message: "m", viewports: [360], page: "", ...over });

test("same problem at several viewports merges into one finding listing them, sorted by severity", () => {
  const merged = mergeFindings([f({ viewports: [768] }), f({ viewports: [360] }), f({ code: "QA_CONTRAST_AA", severity: "warning" }), f({ code: "QA_A11Y_REGION", severity: "info" })]);
  assert.equal(merged.length, 3);
  assert.deepEqual(merged[0].viewports, [360, 768]);
  assert.deepEqual(merged.map((x) => x.severity), ["error", "warning", "info"]);
});

test("different sections or pages are separate findings", () => {
  assert.equal(mergeFindings([f({ sectionId: "a" }), f({ sectionId: "b" }), f({ sectionId: "a", page: "shop" })]).length, 3);
});

test("only error-level findings block publish", () => {
  assert.equal(isBlocked([f({ severity: "warning" }), f({ severity: "info" })]), false);
  assert.equal(isBlocked([f({ severity: "warning" }), f({})]), true);
  assert.deepEqual(summarize([f({}), f({ severity: "warning" }), f({ severity: "warning" })]), { errors: 1, warnings: 2, info: 0 });
});
