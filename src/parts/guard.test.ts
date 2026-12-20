// Run: npx tsx --test src/parts/guard.test.ts
// The parts runtime never parses markup: no API that turns a string into elements or runs one as code may appear in it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const DIR = __dirname;
const FORBIDDEN = [/\binnerHTML\b/, /\bouterHTML\b/, /\binsertAdjacentHTML\b/, /\bdocument\.write(ln)?\b/, /\beval\s*\(/, /\bnew\s+Function\b/, /\bsetTimeout\s*\(\s*["'`]/, /\bsetInterval\s*\(\s*["'`]/, /\bDOMParser\b/, /\bcreateContextualFragment\b/, /\bsrcdoc\b/, /\bimportScripts\b/];

test("no source file in src/parts parses markup or runs strings as code", () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  assert.ok(files.length >= 10, "expected the runtime sources");
  for (const f of files) {
    // Strip comments first: the rules are described in them.
    const src = readFileSync(path.join(DIR, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    for (const re of FORBIDDEN) assert.ok(!re.test(src), `${f} uses ${re}`);
  }
});

test("the built runtime has none of them either", () => {
  const dir = path.join(DIR, "../../public/parts");
  const m = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")) as { current: string };
  const out = readFileSync(path.join(dir, `parts.${m.current}.js`), "utf8");
  for (const re of [/\.innerHTML\b/, /\.outerHTML\b/, /insertAdjacentHTML/, /document\.write/, /\beval\(/, /new Function\(/]) assert.ok(!re.test(out), `built file matches ${re}`);
});
