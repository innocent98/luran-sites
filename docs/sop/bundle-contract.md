# SOP: Bundle v1 contract and corpus (S2 T1)

**What shipped (2026-12-20, branch `feature/bundle-contract`):** the zod `BundleSchema` for an AI-written site, its JSON Schema export, and a shared corpus of 4 valid sites and 50 single-fault invalid bundles. The backend vendors the schema and the corpus (`app/site_builder/contract/`) and must agree with them.

## Why
The chat-first builder stores every site version as a **bundle** (pages of sections, one css, one js, image slots) instead of the old `SiteSpec`. Two languages (this repo in TypeScript, the backend in Python) validate the same document, so the rules must be written down once, exported, and proved with a corpus, as the SiteSpec contract was.

## How
| Decision | Why | Rejected |
|---|---|---|
| zod `strictObject` everywhere, cross rules in `crossRuleIssues()` | unknown keys are errors (a section is only `{id, html}`); cross rules only run on a valid structure, like SiteSpec | one big `superRefine` (error order depends on zod internals) |
| Stable `{code, path}` errors from `validateBundle()` | zod messages are not portable; the corpus pins `(code, path)` | comparing messages |
| Text limits count **code points**; html, css, js and the total count **UTF-8 bytes** (KB = 1024) of the compact JSON | JSON Schema `maxLength` and Python `len` count code points; UTF-16 units would disagree on emoji | zod `.max()` (UTF-16) |
| Patterns end `(?![\s\S])`, never `$` | Python `$` matches before a trailing newline (corpus case `page-path-trailing-newline`) | `$` |
| `html_forbidden_tag` is a cross rule with explicit case classes and no ignore-case flag | the contract says section html never holds `<html> <head> <body> <script> <style>`; Python `re.I` folds U+017F to `s`, JS does not | `/i` flag |
| JSON Schema export carries structure plus a sound `maxLength` for the byte limits | a code-point count never exceeds the byte count, so it only rejects what is certainly too big | omitting the limits |
| Valid corpus is 4 real sites with different looks and parts | they also drive the renderer screenshots and the S1 scan "clean twin" tests | toy fixtures |

Interpretations of the pinned plan: `layout.header` and `layout.footer` are required keys that may be `null`; `meta.lang` defaults to `"en"`; a slot name uses the section id pattern; `source.ref` is 1 to 200 characters; slot names are unique (`duplicate_slot`); `html` must be non-empty.

## What's involved
`src/bundle/schema.ts` (schema, limits, error codes, `validateBundle`, `bundleByteSize`), `src/bundle/json-schema.ts`, `src/bundle/schema.test.ts` (84 tests), `scripts/gen-bundle-corpus.ts`, `scripts/bundle-sites/*.ts` (the 4 sites), `schema/bundle-v1.schema.json`, `fixtures/bundles/{valid,invalid}/*.json` and its README, `.github/workflows/ci.yml` (regenerates and diffs the bundle artefacts), `package.json` (`gen:bundles`, `test:bundle`).

## Verification
`npm run test:bundle`: every valid file parses with zod and with the exported JSON Schema (ajv); every invalid file is rejected with exactly its `(code, path)` and a `reason`; inline cases for the duplicate id across layout and page, a 601 KB bundle, `"/Admin"`, a trailing newline, code-point limits, case-mixed `<ScRiPt>`. The generator itself aborts if a case disagrees with the schema.

## Operate / roll back
Change a rule: edit `src/bundle/schema.ts`, run `npm run gen:bundles`, commit the regenerated files, tell the backend session to re-vendor. Rolling back is a revert; nothing in the running renderer uses the schema until T2.

## Follow-ups
Backend vendors `schema/bundle-v1.schema.json` and `fixtures/bundles/`, and adds the safety scan (hostile content is deliberately not a schema concern). Renderer T2 to T8 follow in `feature/bundle-renderer`.
