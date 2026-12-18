# Luran Sites: master build checklist

Snapshot 2026-12-18 (spike day). Legend: `[x]` done and verified, `[ ]` not done. Stream C (edit loop) is filled in below; other streams add their own sections (keep one file).

## Module: Contract v1 and renderer production (stream RENDER)
SOP: `docs/sop/site-contract-v1.md`. API: `docs/public-api.md`. Plan: Phases 0 and 2 of the site-builder plan (gates G0, G2).

M1 contract freeze (branch `feature/site-contract-v1`, 2026-12-18):
- [x] `schema_version` + migrators + `parseSiteSpec` (v0 fixtures tested)
- [x] URL rules as portable regex patterns; closed objects; cross rules; stable error codes; safety verdict module
- [x] Shared corpus: valid / invalid / ops / migrate, generated and checked by the TS engine
- [x] ajv JSON Schema parity + Python `re` parity for URL rules
- [x] CI workflow (lint, typecheck, tests, generator drift, parity, build)
- [x] `docs/public-api.md` (draft contract for BE)
- [ ] Tag `contract-v1` (lead, on merge); CI green on a runner (Actions may be billing-blocked)

M2 renderer production (PR #4 `feature/site-renderer-production` QA fixes; PR #5 `feature/site-host-routing`, 2026-12-18):
- [x] Host routing against the public API mock; ISR + tag revalidation; 404 / suspended / unpublished pages (`docs/sop/renderer-hosting-isr-binding.md`, 29/29 live checks)
- [x] Data-bound blocks (offerings, reviews, hours, contact) + live reviews on testimonials
- [x] 20 self-hosted font pairings (`docs/sop/renderer-fonts.md`; `next/font` measured and rejected)
- [x] Variants (11 new) + new blocks `team`, `process_steps`, `logo_strip`, `location`; services list with per-item booking (`docs/sop/renderer-blocks-variants-pulse.md`)
- [x] Pulse showcase (Danfo Strength Club); Bloom stat baseline; Slate illustration contrast
- [x] SEO: metadata, canonical, OG + generated OG image, sitemap, robots, JSON-LD LocalBusiness / Product with live price (`docs/sop/renderer-seo-csp.md`)
- [x] Signed preview token + `frame-ancestors` trust model; tenant CSP (production); no console violations in 33 pages x 3 widths
- [x] Accessibility pass: axe 0 violations (99 runs), keyboard, focus, reduced motion (`docs/sop/renderer-g2-evidence.md`)
- [x] G2 evidence committed under `docs/evidence/g2/`: screenshots (4 families x 3 widths), Lighthouse mobile, safety grep
- [ ] Lighthouse performance >= 90 is stable on the 4 showcases (92-96); the generated blueprint site with remote stock images is borderline (78-90 across runs), see `docs/evidence/g2/lighthouse.md`
- [ ] CSP `script-src` without `'unsafe-inline'` (blocked by ISR; see SOP)
- [ ] Form submission route `/_luran/forms/{key}` (contract revision 2)
- [ ] Shared ISR cache handler before running more than one instance; pin GitHub Actions SHAs
- [ ] Real photography for the showcases (all art is generated)

## Module: Edit loop (stream C): spike DONE, productisation open
Report: `docs/spike/c-report.md`. SOP: `docs/sop/edit-loop.md`. FE guide: `docs/fe-integration-guide-edit-api.md`.

- [x] Contract: additive `update_site` op (contact / nav / footer / chat), schema regenerated (`ca8b7e5`)
- [x] Engine `applyEditOps`: pure, atomic, strict about unknown fields, whole-spec revalidation, anchor check (`src/edit/apply.ts`)
- [x] Undo/redo history, cap 50 (`src/edit/history.ts`)
- [x] 35 unit tests (engine, history, model pipeline with a fake client): `npx tsx --test src/edit/*.test.ts`
- [x] Prompt + compact context + one repair attempt (`src/edit/prompt.ts`, `propose.ts`)
- [x] Backstops: markup/`javascript:` filter, bulk link-rewrite guard, mass-delete question, loopback/origin/token guard
- [x] API routes `/api/edit`, `/api/edit/spec`, `/api/edit/save` (dev-only by default)
- [x] Editor harness `/__editor/<slug>`: iframe preview, chat, selection chip, undo/redo, ops view, save, direct move/delete
- [x] Eval: 28 + 12 held-out instructions × 3 models, report, per-case tables
- [x] Visual proof: select → edit → undo → refusal → direct move (`docs/spike/screenshots/c-*.png`)
- [ ] Item-level array ops + stable item ids in the contract (biggest weakness found)
- [ ] Summary derived from the applied diff instead of model text
- [ ] Per-section spacing/size levers in the contract; raise `ops.max(12)`
- [ ] Strict `json_schema` output (needs per-type partial schemas instead of `props: record`)
- [ ] Tenant auth, rate limit, per-tenant spend cap in front of `/api/edit`
- [ ] Prompt caching measured; streaming / optimistic UI for p95 latency
- [ ] Image replacement (needs asset pipeline); server-side persisted edit history
- [ ] Re-run the eval on generated (stream B) sites and on a real tenant catalogue (with consent)
