import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanSummary, judge, summarise, type SeedResult } from "./score";
import type { Finding } from "../types";

const f = (over: Partial<Finding>): Finding => ({ code: "QA_OVERFLOW_X", severity: "error", message: "", viewports: [360], ...over });

test("judge: expected code at warning/error is a hit, info is not, localisation compares section ids", () => {
  const r = judge({ expect: ["QA_OVERFLOW_X"], shouldBlock: true, targetSection: "hero", baseline: [], injected: [f({ sectionId: "hero" }), f({ code: "QA_OVERFLOW_X", severity: "info", sectionId: "x" })] });
  assert.equal(r.detected, true);
  assert.equal(r.blocked, true);
  assert.equal(r.localised, true);
  assert.equal(judge({ expect: ["QA_OVERFLOW_X"], shouldBlock: true, targetSection: "hero", baseline: [], injected: [f({ sectionId: "faq" })] }).localised, false);
  assert.equal(judge({ expect: ["QA_OVERFLOW_X"], shouldBlock: true, baseline: [], injected: [f({ severity: "info" })] }).detected, false);
});

test("judge: collateral = new non-expected findings not already in the clean baseline", () => {
  const baseline = [f({ code: "QA_TAP_TARGET_SMALL", severity: "warning", sectionId: "hero" })];
  const r = judge({ expect: ["QA_CONTRAST_LOW"], shouldBlock: true, baseline, injected: [f({ code: "QA_CONTRAST_LOW" }), f({ code: "QA_TAP_TARGET_SMALL", severity: "warning", sectionId: "hero" }), f({ code: "QA_TEXT_OVERLAP", severity: "error", sectionId: "faq" })] });
  assert.deepEqual(r.collateral, [{ code: "QA_TEXT_OVERLAP", severity: "error", sectionId: "faq" }]);
});

test("summarise computes detection, block-where-required and per-type rates, ignoring n/a runs", () => {
  const base = { site: "a", kind: "spec" as const, expect: [], hits: [], localised: null, collateral: [], durationMs: 1 };
  const rs: SeedResult[] = [
    { ...base, defect: "d1", type: "overflow", status: "ran", shouldBlock: true, detected: true, blocked: true },
    { ...base, defect: "d1", type: "overflow", status: "ran", shouldBlock: true, detected: true, blocked: false },
    { ...base, defect: "d2", type: "images", status: "ran", shouldBlock: false, detected: false, blocked: false },
    { ...base, defect: "d2", type: "images", status: "not-applicable", shouldBlock: false, detected: false, blocked: false },
  ];
  const s = summarise(rs);
  assert.equal(s.ran, 3);
  assert.equal(s.notApplicable, 1);
  assert.deepEqual(s.detected, { n: 2, of: 3, pct: 66.7 });
  assert.deepEqual(s.blockedWhereRequired, { n: 1, of: 2, pct: 50 });
  assert.equal(s.byType.overflow.shouldBlockButDidNot, 1);
  assert.equal(s.byType.images.detected.pct, 0);
});

test("cleanSummary counts blocking false positives per site", () => {
  const c = cleanSummary([{ site: "a", durationMs: 1, findings: [f({}), f({ severity: "warning", code: "QA_CONTRAST_AA" })] }, { site: "b", durationMs: 1, findings: [] }]);
  assert.equal(c.sitesBlocked, 1);
  assert.equal(c.errors, 1);
  assert.deepEqual(c.byCode, { "error:QA_OVERFLOW_X": 1, "warning:QA_CONTRAST_AA": 1 });
});
