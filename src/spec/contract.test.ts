// Run: npx tsx --test src/spec/contract.test.ts   (node:test; also part of CI)
// Runs the WHOLE shared corpus in fixtures/contract against the TS implementation, and proves the
// exported JSON Schema agrees with it. The backend runs the same files against its port.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import Ajv from "ajv";
import { applyEditOps } from "../edit/apply";
import { buildSchemas } from "../../scripts/gen-schemas";
import { ERROR_CODES, evaluateEditSafety, migrateToLatest, parseSiteSpec, validateSiteSpec, LATEST_SCHEMA_VERSION } from "./index";

const ROOT = path.join(process.cwd(), "fixtures", "contract");
const load = (dir: string) =>
  readdirSync(path.join(ROOT, dir))
    .filter((f) => f.endsWith(".json") && !f.endsWith(".expected.json") && f !== "errors.json" && !f.startsWith("v0-"))
    .sort()
    .map((f) => ({ name: f.slice(0, -5), ...JSON.parse(readFileSync(path.join(ROOT, dir, f), "utf8")) }));

const CROSS = new Set(["duplicate_page_id", "duplicate_page_slug", "missing_home_page", "nav_target_missing", "duplicate_section_id"]);
const key = (e: { code: string; path?: string }) => `${e.code} @ ${e.path ?? ""}`;

const exported = JSON.parse(readFileSync("schema/site-spec.schema.json", "utf8"));
const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false });
const validateJsonSchema = ajv.compile(exported);

test("corpus is non-trivial (guards against an accidentally empty fixture directory)", () => {
  assert.ok(load("valid").length >= 10);
  assert.ok(load("invalid").length >= 120);
  assert.ok(load("ops").length >= 60);
});

test("every error code in the corpus is a documented code", () => {
  const used = new Set<string>();
  for (const c of load("invalid")) c.expectedErrors.forEach((e: { code: string }) => used.add(e.code));
  for (const c of load("ops")) if (!c.expected.ok) c.expected.errors.forEach((e: { code: string }) => used.add(e.code));
  const documented = new Set<string>([
    ...ERROR_CODES,
    "no_ops", "malformed_op", "section_not_found", "page_not_found", "after_section_not_found",
    "immutable_field", "invalid_section", "last_section", "self_move", "home_page_protected", "dangling_anchor",
  ]);
  for (const u of used) assert.ok(documented.has(u), `undocumented code ${u}`);
});

for (const c of load("valid")) {
  test(`valid/${c.name}: accepted by zod, by the exported JSON Schema, and by migrateToLatest unchanged`, () => {
    const r = validateSiteSpec(c.spec);
    assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
    assert.ok(validateJsonSchema(c.spec), JSON.stringify(validateJsonSchema.errors?.slice(0, 3)));
    const p = parseSiteSpec(c.spec);
    assert.ok(p.ok && p.migratedFrom === undefined);
  });
}

for (const c of load("invalid")) {
  test(`invalid/${c.name}`, () => {
    const r = validateSiteSpec(c.spec);
    assert.equal(r.ok, false, "must be rejected");
    if (r.ok) return;
    assert.deepEqual(new Set(r.errors.map(key)), new Set(c.expectedErrors.map(key)), "error codes and paths");
    // JSON Schema parity: structural faults must fail the exported schema, cross-rule faults must pass it.
    const crossOnly = c.expectedErrors.every((e: { code: string }) => CROSS.has(e.code));
    assert.equal(validateJsonSchema(c.spec), crossOnly, crossOnly ? "cross-rule faults are invisible to JSON Schema" : "exported JSON Schema must reject this too");
  });
}

for (const c of load("ops")) {
  test(`ops/${c.name}`, () => {
    const before = structuredClone(c.before);
    const r = applyEditOps(c.before, c.ops);
    assert.deepEqual(c.before, before, "input must never be mutated");
    if (c.expected.ok) {
      assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
      if (!r.ok) return;
      assert.deepEqual(r.spec, c.expected.after);
      const sv = evaluateEditSafety(c.before, r.spec);
      assert.equal(sv.verdict === "ok" ? "ok" : `${sv.verdict}:${(sv as { code: string }).code}`, c.expected.safety);
    } else {
      assert.equal(r.ok, false);
      if (r.ok) return;
      const norm = (e: { code: string; opIndex: number | null; path?: string }) => `${e.code}|${e.opIndex}|${e.path ?? ""}`;
      assert.deepEqual(new Set(r.errors.map(norm)), new Set(c.expected.errors.map(norm)));
    }
  });
}

test("migrations: v0 fixtures upgrade to the pinned latest form", () => {
  for (const name of ["v0-minimal", "v0-adebayo-fashion"]) {
    const input = JSON.parse(readFileSync(path.join(ROOT, "migrate", `${name}.json`), "utf8"));
    const want = JSON.parse(readFileSync(path.join(ROOT, "migrate", `${name}.expected.json`), "utf8"));
    const m = migrateToLatest(input);
    assert.ok(m.ok);
    if (!m.ok) return;
    assert.equal(m.from, 0);
    assert.equal(m.to, LATEST_SCHEMA_VERSION);
    assert.equal(want.from, 0);
    const v = validateSiteSpec(m.doc);
    assert.ok(v.ok);
    if (v.ok) assert.deepEqual(v.spec, want.spec);
    assert.ok(!("version" in m.doc), "legacy field removed");
    assert.equal(m.doc.schema_version, 1);
    assert.ok(parseSiteSpec(input).ok, "parseSiteSpec = migrate + validate");
  }
});

test("migrations: input is never mutated and a latest document passes through unchanged", () => {
  const input = JSON.parse(readFileSync(path.join(ROOT, "migrate", "v0-minimal.json"), "utf8"));
  const copy = structuredClone(input);
  migrateToLatest(input);
  assert.deepEqual(input, copy);
  const latest = load("valid")[0].spec;
  const m = migrateToLatest(latest);
  assert.ok(m.ok && m.from === m.to);
  if (m.ok) assert.deepEqual(m.doc, latest);
});

test("migrations: unsupported documents are refused with a stable code", () => {
  const cases = JSON.parse(readFileSync(path.join(ROOT, "migrate", "errors.json"), "utf8"));
  assert.ok(cases.length >= 5);
  for (const c of cases) {
    const m = migrateToLatest(c.input);
    assert.equal(m.ok, false, c.description);
    if (!m.ok) assert.equal(m.error.code, c.expectedCode, c.description);
  }
});

test("the committed schema/*.json files match the zod contract (run `npx tsx scripts/gen-schemas.ts`)", () => {
  for (const [name, js] of Object.entries(buildSchemas())) {
    const committed = JSON.parse(readFileSync(`schema/${name}.schema.json`, "utf8"));
    assert.deepEqual(committed, JSON.parse(JSON.stringify(js)), `schema/${name}.schema.json is stale`);
  }
});

test("exported schema carries the URL rules as patterns and closes every object", () => {
  const href = exported.properties.headerCta.properties.action.oneOf[0].properties.href;
  assert.ok(typeof href.pattern === "string" && href.pattern.includes("[Hh][Tt][Tt][Pp][Ss]"));
  assert.equal(exported.additionalProperties, false);
  assert.equal(exported.properties.meta.additionalProperties, false);
  assert.equal(exported.properties.schema_version.const, 1);
  // No leftover refinement: every string with "url"/"src" semantics has a pattern.
  const text = JSON.stringify(exported);
  assert.ok(!text.includes('"format":"uri"'));
});

test("python `re` agrees with the exported URL patterns (skipped when python3 is missing)", (t) => {
  const probe = spawnSync("python3", ["--version"]);
  if (probe.status !== 0) return t.skip("python3 not available");
  const out = execFileSync("python3", ["scripts/py-url-parity.py"], { encoding: "utf8" });
  assert.match(out, /agrees/);
});
