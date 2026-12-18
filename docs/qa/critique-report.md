# Visual critique loop ("the AI looks at what it built"): measured (Q3)

**Short version.** On sites with seeded defects the loop fixes about 9 in 10 of the defects it can see, for under a fifth of a cent per loop on `gpt-6-luna`. On real generated sites it does almost nothing useful: those sites start with no error-level findings, and the one time the loop "improved" them (v1) it did so by deleting images and a gallery. I would ship it as a **fix-up for error-level findings, not as a general design polisher.**

## What it does
`src/qa/critique/loop.ts` (`runCritiqueLoop`): render -> deterministic QA (Q1) -> tile the 360px and 1280px home-page screenshots (`images.ts`, labelled with page range and section ids) -> one vision call carrying the findings, the screenshots and the rubric (`rubric.ts`, condensed from `docs/rubric.md` v1 on `feature/site-benchmark`) -> the reply goes through the SAME `proposeEdit` pipeline as the chat editor (`src/edit/propose.ts`, now accepting `images`, `extraSystem`, `fullContext`): zod validation, `applyEditOps`, markup/`javascript:` filter, bulk-link-rewrite guard, mass-delete question -> re-render. **At most 2 rounds**; round 2 runs only if actionable findings remain. A round that introduces a NEW error-level finding is **reverted and the loop stops** (regression guard). Every round (ops, summary, usage, new errors, findings after) is recorded in the result. The model sees only findings a spec edit can fix (`ACTIONABLE`): not the 8px body margin, tap sizes, axe, perf or oversized thumbnails.
Provider interface: `provider.ts` (`CritiqueProvider`). OpenAI is wired and tested. **Claude is wired through `anthropic.ts` and was run on a 5-case subset only (see "Claude addendum" at the end)**. The lead says the env var will be `ANTHROPIC_API_KEY`; wiring is described in the stub (reuse the validate/apply tail of `proposeEdit`, add image blocks, add a price).

## Which models accept images (probed, not assumed)
`scripts/qa-vision-probe.ts`, results in `docs/qa/vision-probe.json`: **all 11 probed models accepted an image and answered a simple colour question correctly** (gpt-4o-mini, gpt-4o, gpt-4.1-mini, gpt-4.1, gpt-5.4-nano, gpt-5.4-mini, gpt-5.5, gpt-6-luna, gpt-6.1-terra, gpt-6.2-sol, gpt-6.3-astra); latency 1.2 to 3.9 s on a tiny image. Accepting an image says nothing about quality, so two were compared on real work.

## The comparison
Critics: **gpt-6-luna** (reasoning effort low; price $0.10/$0.50 per 1M tokens, the real figure from the backend config) and **gpt-4.1** (price $2/$8 per 1M is **my assumption**, marked `estimate` in `src/edit/pricing.ts`). Judge: **gpt-5.5**, a different model from both critics, shown "before" and "after" in random order (`judge.ts`), scoring the 6 rubric dimensions 1 to 5. Judge cost is evaluation overhead and is not in the per-loop cost. 34 cases x 2 models = 68 loops per run, data in `docs/qa/critique/` (v2, final) and `docs/qa/critique/v1/` (first run).
Cases: **24 seeded** (3 showcase sites x 8 spec-level defects: hero heading overflow, long product name, surface-tone contrast, filename alt, whitespace alt, 404 link, broken image, huge image; 3 of the 24 are `contrast-body-text` which the renderer neutralises, so they are **no-defect controls**) and **10 real generated sites** (gen-* runs of the 4 stream-B briefs; **only 4 distinct briefs exist locally, so this is 10 outputs of 4 briefs, not 10 businesses**; the 20 frozen benchmark briefs have no generated sites yet).

| | gpt-6-luna | gpt-4.1 |
|---|---|---|
| Seeded defects that were detectable and are gone after the loop | **19/21 (90.5%)** | 18/21 (85.7%) |
| Error-level findings, all 34 loops, before -> after | 28 -> **2** | 28 -> 9 |
| New error-level findings introduced by an edit (caught and reverted by the guard) | 3 | 0 |
| New errors left in the final result | 0 | 0 |
| Controls (no defect present) that the model still edited | 2 of 3 | 2 of 3 |
| Rubric delta, judge-scored, all changed loops (n = 26 / 27) | +0.48 | +0.39 |
| ...seeded only / real only | +0.57 / 0.00 | +0.46 / 0.00 |
| Judge preferred after / before / tie | 13 / 2 / 11 | 14 / 5 / 8 |
| Rounds per loop (mean) | 1.35 | 1.44 |
| LLM latency per round, median / max | 7.6 s / 23 s | 7.3 s / 20 s |
| Input tokens per round (mean) | 11.3k | 11.9k |
| **LLM cost per loop (mean)** | **$0.0017** (real price) | $0.035 (assumed price) |
| Wall time per loop | about 25 to 45 s (two renders of about 8 s each plus the LLM rounds) | similar |

What the numbers mean:
- **It fixes visible, mechanical defects well**: filename/blank alt, a broken or huge image, a 404 link, an overflowing heading, an overlong product name. These went from judge scores of 2.5 to 3.8 up to 4.0 to 4.8 when the defect was blatant (hero overflow: 2.5 -> 4.5).
- **It is weak at contrast defects caused by a surface tone** (4 of the 6 surface-tone cases were not fixed): the models adjust palette text or the accent instead of the section's tone. `gpt-4.1` also "fixed" things by darkening the surface palette until the page looked different.
- **Equal on fix rate, 20x apart on cost**: `gpt-6-luna` matches or beats `gpt-4.1` here at $0.0017 against an assumed $0.035. If the $2/$8 assumption is wrong the gap changes, the ranking on fix rate does not.
- **The guard earns its keep**: it reverted 3 `gpt-6-luna` rounds in which a palette change created a new contrast error (`reviews`, `visit`, `kind-words` sections). Without it those would have shipped.

## The honest problems
1. **v1 harm (fixed in v2, kept for the record).** In the first run the loop was told about `QA_IMG_OVERSIZED` and allowed to clear images. On real generated sites it **cleared hero, about and product images and deleted a gallery section** to silence a warning that the renderer (no responsive `srcset`) causes, and the judge still scored it +0.29 on real sites. A positive rubric delta can hide destruction. v2 removed oversized from what the model sees and added "never remove a section, never clear a working image". v1 data: `docs/qa/critique/v1/`.
2. **On real sites v2 does nothing measurable** (judge delta 0.00; most loops end "nothing to fix" or tie). That is the correct behaviour for sites with no error-level findings, but it means **I have no evidence the loop improves a good generated site**, only that it repairs broken ones.
3. **The rubric score is one LLM judge.** No human rater, no variance estimate, one run per case, a model from the same vendor as the critics. Treat deltas under about 0.3 as noise. The rubric itself (`docs/rubric.md`) is meant for two human raters; this is a proxy, not that.
4. **No-defect controls were still edited (2 of 3 for both models)**, with no measurable harm but no benefit. A production gate should skip the loop entirely when QA finds no error-level finding.
5. **Fix rate counts "the expected code is gone", not "the result is good".** Spot checks of the ops looked sensible (alt text describing the image, link retargeted or button removed, heading shortened), but I did not review every op by eye, and a fix can change copy (a shortened product name).
6. **Claude is only sampled**: 5 cases, one model, one run each (addendum below). It says almost nothing about Claude's real fix rate.
7. **Cost excludes the second render and the QA run** (compute, see `resource-report.md`), and excludes retries on network errors (the OpenAI endpoint dropped connections several times; the eval retries up to 4 times).

## Recommendation
Run the loop **only when the deterministic QA reports at least one error-level finding that a spec edit can fix**, with `gpt-6-luna`, max 2 rounds, the revert guard on, and show the owner what changed (the round records give a summary and ops). Do not run it as a polish pass. Re-measure on the 20 benchmark briefs once their sites exist, with two human raters on a sample.

## Reproduce
```bash
export OPENAI_API_KEY=...   # from the backend .env, never printed
QA_RENDER_PORT=3117 npx tsx scripts/qa-critique-eval.ts --models gpt-6-luna   # resumable; --report only summarises. Judge defaults to gpt-6-luna; another judge needs --judge, and any run estimated above $0.50 needs --approve-usd <n> (see src/qa/critique/spend-guard.ts)
```

## Claude addendum (5 cases, one model)
Run 2026-12-18 under a hard cap of $1 (spend guard `--max-usd`, estimated spend about $0.52 including the judge at the corrected gpt-5.5 rate, see `spend.md`). Model **`claude-sonnet-5-5`**: the id comes from `GET /v1/models` on our key (the list also had Opus 5.5, Haiku 5.5, Fable 5.2 and older ones), the price from the Anthropic pricing page on the same day: **$2 in / $10 out per 1M tokens (real, not an estimate)**. One model only, because a second would not fit the cap in a way that means anything on five cases. Same pipeline, same prompt (v2), same blind `gpt-5.5` judge, same 2-round limit and revert guard; images go in as base64. The five cases are the ones where both OpenAI models had a clear before/after: three seeded defects the loops fix (`overflow-hero-heading`, `image-broken`, `link-404`), the hard surface-tone contrast case, and one real generated site. `gpt-6-luna` was re-run on the same five for a like-for-like comparison. Raw: `docs/qa/critique/addendum/`.

| | claude-sonnet-5-5 | gpt-6-luna (same 5 cases) |
|---|---|---|
| Defect fixed (QA error gone) | 4 of 4 seeded | 4 of 4 seeded |
| Surface-tone contrast case | fixed in 1 round, by recolouring the **theme surface** to a light warm grey | fixed in 2 rounds, by switching the section tone to inverted |
| Judge delta (mean of 5) | +0.73 | +0.50 |
| Real site (`glow-salon.run1`) | one edit (darker brand colour), judge 3.5 to 3.5 | one edit (section tone), judge 3.5 to 3.5 |
| Cost for the 5 loops | **$0.219 (about $0.044 per loop)** | $0.008 ($0.0016 per loop) |
| LLM time, 5 loops | 34 s | 61 s |
| Input tokens per round | about 19k | about 12k |

What it shows and what it does not: on these five Claude Sonnet fixed everything luna fixed, faster per call, and in one round where luna needed two on the hardest case, but it changed the theme surface colour of a whole dark site to light grey to do it, which fixes the contrast finding and also changes the look of every dark section (the judge scored +0.17 for it; a human might not like it). It costs about **28x** more per loop than `gpt-6-luna` at these prices. Five cases are far too few to rank models: the two are not distinguishable here on quality, and the cost difference is what separates them. The recommendation stays `gpt-6-luna`, with Claude as the fallback if luna's reverted-round rate turns out to matter in production.
