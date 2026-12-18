import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PNG } from "pngjs";
import type OpenAI from "openai";
import { tileScreenshot } from "./images";
import { judgePair } from "./judge";
import { ACTIONABLE, buildInstruction } from "./loop";
import { claudeProvider } from "./provider";
import type { Finding } from "../types";

function writePng(w: number, h: number): string {
  const p = new PNG({ width: w, height: h });
  p.data.fill(200);
  const file = path.join(mkdtempSync(path.join(tmpdir(), "qa-")), "p.png");
  writeFileSync(file, PNG.sync.write(p));
  return file;
}

test("tileScreenshot cuts a tall page into labelled tiles, maps sections, and notes truncation", () => {
  const file = writePng(360, 3000);
  const tiles = tileScreenshot(file, 360, [{ id: "hero", type: "hero", y: 0, h: 900 }, { id: "faq", type: "faq", y: 1200, h: 900 }], { width: 360, tileHeight: 1000, maxTiles: 2, name: "phone" });
  assert.equal(tiles.length, 2);
  assert.match(tiles[0].label, /page y 0-1000.*hero/);
  assert.match(tiles[1].label, /faq/);
  assert.match(tiles[1].label, /continues to y 3000; not shown/);
  assert.ok(tiles[0].dataUrl.startsWith("data:image/png;base64,"));
});

test("tileScreenshot downscales wide pages and keeps page-coordinate labels", () => {
  const tiles = tileScreenshot(writePng(1280, 1600), 1280, [], { width: 640, tileHeight: 400, maxTiles: 5, name: "desktop" });
  assert.equal(tiles.length, 2); // 1600px page at half scale = 800 image px = 2 tiles of 400
  assert.match(tiles[1].label, /page y 800-1600/);
});

const fakeClient = (reply: unknown) => ({ chat: { completions: { create: async () => ({ choices: [{ message: { content: JSON.stringify(reply) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }) } } }) as unknown as OpenAI;
const tile = { dataUrl: "data:image/png;base64,AA", label: "t", y0: 0, y1: 1, bytes: 1 };
const sc = (n: number) => ({ hierarchy: n, spacing: n, imagery: n, copy: n, brand_fit: n, mobile: n });

test("judgePair maps scores back to before/after whichever order it showed them in", async () => {
  // seed 0: before shown as A. A scores 2, B scores 4 -> before 2, after 4, preferred B = after
  const a = await judgePair({ client: fakeClient({ A: sc(2), B: sc(4), preferred: "B" }), model: "gpt-5.5", before: [tile], after: [tile], seed: 0 });
  assert.equal(a.meanBefore, 2);
  assert.equal(a.meanAfter, 4);
  assert.equal(a.preferred, "after");
  // seed 1: after shown as A. Same raw reply now means after=2, before=4
  const b = await judgePair({ client: fakeClient({ A: sc(2), B: sc(4), preferred: "B" }), model: "gpt-5.5", before: [tile], after: [tile], seed: 1 });
  assert.equal(b.meanBefore, 4);
  assert.equal(b.meanAfter, 2);
  assert.equal(b.preferred, "before");
});

test("judgePair clamps garbage scores into 1..5", async () => {
  const r = await judgePair({ client: fakeClient({ A: { hierarchy: 9, spacing: -1 }, B: sc(3), preferred: "tie" }), model: "gpt-5.5", before: [tile], after: [tile], seed: 0 });
  assert.equal(r.before.hierarchy, 5);
  assert.equal(r.before.spacing, 1);
  assert.equal(r.preferred, "tie");
});

test("buildInstruction shows the model only spec-fixable findings, never info, never renderer-level ones", () => {
  const f = (code: string, severity: Finding["severity"]): Finding => ({ code, severity, message: "m", viewports: [360] });
  const text = buildInstruction([f("QA_CONTRAST_LOW", "error"), f("QA_EDGE_GUTTER", "warning"), f("QA_CONTRAST_UNVERIFIABLE", "info"), f("QA_TAP_TARGET_SMALL", "warning"), f("QA_LINK_BROKEN", "error")], [tile]);
  assert.match(text, /QA_CONTRAST_LOW/);
  assert.match(text, /QA_LINK_BROKEN/);
  assert.doesNotMatch(text, /EDGE_GUTTER|TAP_TARGET|UNVERIFIABLE/);
  assert.ok(ACTIONABLE.has("QA_OVERFLOW_X") && !ACTIONABLE.has("QA_A11Y_REGION"));
});

test("the Claude provider is explicitly untested and refuses instead of pretending", async () => {
  const p = claudeProvider();
  assert.equal(p.tested, false);
  await assert.rejects(() => p.critique({} as never), /not implemented\/tested/);
});
