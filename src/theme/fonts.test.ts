import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { FontPairing } from "../spec";
import { PAIRINGS } from "./pairings";
import { FAMILIES, PAIRING_FAMILIES } from "./font-manifest";

const ids = FontPairing.options;

test("20 pairings, and the original six ids are unchanged", () => {
  assert.equal(ids.length, 20);
  assert.deepEqual(ids.slice(0, 6), ["editorial-serif", "modern-sans", "friendly-rounded", "bold-grotesk", "classic-serif", "tech-mono"]);
});

test("every pairing id has CSS stacks, families, and the files exist on disk", () => {
  for (const id of ids) {
    assert.ok(PAIRINGS[id], `stack for ${id}`);
    assert.ok(PAIRING_FAMILIES[id].length >= 1, `families for ${id}`);
    for (const fam of PAIRING_FAMILIES[id]) {
      const f = FAMILIES[fam];
      assert.ok(f, `manifest entry ${fam}`);
      assert.ok(fs.existsSync(`public${f.css}`), `css ${f.css}`);
      for (const p of f.preload) assert.ok(fs.existsSync(`public${p}`), `preload ${p}`);
      const css = fs.readFileSync(`public${f.css}`, "utf8");
      for (const m of css.matchAll(/url\((\/fonts\/[^)]+)\)/g)) assert.ok(fs.existsSync(`public${m[1]}`), `font file ${m[1]}`);
      assert.ok(css.includes(`font-family:"${fam}"`), `${fam} declared`);
    }
  }
});

test("each stack names a family that its stylesheet declares, with a generic fallback", () => {
  for (const id of ids) {
    const declared = new Set(PAIRING_FAMILIES[id]);
    for (const stack of Object.values(PAIRINGS[id])) {
      const first = /^"([^"]+)"/.exec(stack)?.[1];
      assert.ok(first && declared.has(first), `${id}: ${stack}`);
      assert.match(stack, /(serif|sans-serif|monospace)$/);
    }
  }
});
