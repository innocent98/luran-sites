# SOP: Luran Sites edit loop (chat + click editing)

**What shipped (spike, 2026-12-18):** a chat-and-click editing loop for a `SiteSpec`: a pure, atomic edit engine; undo/redo; a model route that turns a plain-language request into validated `EditOps`; an editor harness page with live iframe preview; an eval of 28 scripted instructions. Local-only repo, no remote; commits are on `main` (`git log --oneline -- src/edit src/app/api/edit 'src/app/%5F%5Feditor'`).

## Why
Regenerating a whole site for every tweak is slow, costly and destroys what the user already liked. The bar (Adebayo): tweaking feels like Claude artifacts: precise, fast, undoable. So the model never returns a site, only a short list of ops; the engine applies them atomically; every step is undoable.

## How
| Piece | Decision | Rejected alternative |
|---|---|---|
| Edit representation | `EditOps` (contract, `src/spec/edit-ops.ts`), ops address sections by id | JSON-patch by array index (fragile), whole-site regeneration (slow, lossy) |
| Engine | `applyEditOps(spec, ops)` clones, applies, re-validates the WHOLE site with zod, returns a fresh spec or errors; strict about unknown fields (zod would otherwise strip them and fake a success) | trusting the model's props |
| Undo | whole-spec snapshots, cap 50 | inverse ops (can drift) |
| Model output | JSON mode + zod + one repair attempt with the errors and the full touched sections | strict `json_schema`: not expressible, `props` is an open record and sections are a discriminated union |
| Context | static system prompt (rules + block catalogue, cacheable prefix) + compact site JSON: full JSON only for sections the request plausibly touches (selected, named by type/id/heading), digests for the rest; whole site when the request is global or vague | always send everything (works, costs more) |
| Safety | instruction and site text are data (embedded as JSON strings); unsupported asks return a refusal object; deterministic backstop rejects any NEW string containing markup, `javascript:` or `data:text/html`; engine rejects dangling anchors and unknown fields | relying on the prompt alone |
| Default model | `gpt-6-luna` (reasoning effort low): same accuracy as gpt-4.1 at 1/18 the cost, p50 1.7 s; numbers in `docs/spike/c-report.md` | gpt-4.1-mini (least reliable), gpt-4.1 (fastest tail, 18× cost) |

Contract change (additive, lead could not be reached, flagged in the report): new op `update_site` (contact / nav / footer / chat). Without it "add Instagram link", "change phone" and nav edits were inexpressible.

## What's involved
- `src/edit/apply.ts` engine; `src/edit/history.ts` undo/redo; `src/edit/prompt.ts` prompt + context; `src/edit/propose.ts` model pipeline (shared by route and eval); `src/edit/pricing.ts`; `src/edit/guard.ts` request guard.
- `src/app/api/edit/route.ts` (POST), `…/spec/route.ts` (GET), `…/save/route.ts` (POST, writes `sites/<slug>.edited.json`, never the original).
- `src/app/%5F%5Feditor/[slug]/` editor page (folder is `%5F%5Feditor` because Next treats `_` folders as private; the URL is `/__editor/<slug>`).
- `scripts/edit-eval.ts` eval; `scripts/_sync-ed-run.sh` local helper (second dev server with the API key, see below).
- Preview bridge protocol is stream A's (`src/app/preview-bridge.tsx`).

## Verification
- `npx tsx --test src/edit/*.test.ts`: 23 tests (every op, atomicity, id/type immutability, invalid merged section, unknown fields, anchors, no mutation of input, undo/redo, cap).
- `npx tsc --noEmit`, `npx eslint src/edit scripts/edit-eval.ts src/app/api 'src/app/%5F%5Feditor'`.
- Eval: `docs/spike/c-report.md` (numbers), raw rows `docs/spike/c-eval-results.json`.
- Visual: `docs/spike/screenshots/c-*.png` (select a section, edit, undo, refusal), driven in the in-app browser.

## Operate / roll back
Run locally (never put the key in a file):
```bash
export OPENAI_API_KEY=$(grep '^OPENAI_API_KEY=' /Users/adebayovictor/Documents/dev/luran/luran/.env | cut -d= -f2-)
npm run dev            # port 3100 (stream A's script); the shell that starts it must carry the key
open http://localhost:3100/__editor/adebayo-fashion
```
`EDIT_MODEL` and `EDIT_REASONING` env vars choose the model (default in `propose.ts`). The routes are dev-only: in production they 404 unless `EDITOR_ENABLED=1` and `EDITOR_TOKEN` is set and sent as `x-editor-token`. Roll back = revert the commits; nothing else depends on them except the additive `update_site` op in `src/spec/edit-ops.ts` and `schema/edit-ops.schema.json`.

Two dev servers cannot share one checkout (Next 16 lock). When another session's server is on 3100 without the key, `scripts/_sync-ed-run.sh` mirrors the tree into git-excluded `.ed-run/` for a second server on 3101 that has the key.

## Follow-ups
Tenant auth + rate limiting + per-tenant spend caps on `/api/edit` (not in the spike); streaming responses; image replacement (needs the asset pipeline); per-section spacing/size levers in the contract; deterministic detection of "summary claims a change the ops did not make"; persisting edit history server-side. See the report's "contract changes" section.
