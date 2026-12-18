# Luran Sites: master build checklist

Snapshot 2026-12-18 (spike day). Legend: `[x]` done and verified, `[ ]` not done. Stream C (edit loop) is filled in below; other streams add their own sections (keep one file).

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
