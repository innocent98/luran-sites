# Stream B report: generator, blueprints, cost

Spike code lives in the backend repo on branch `feature/site-builder-spike` (draft PR to `develop`, do not merge).
All numbers below come from real OpenAI API runs on the fixture briefs in `fixtures/briefs/` (no customer data).
Raw specs and per-run metrics: `docs/spike/b-runs/<config>/`. Generated tables: `b-tables.md`, `b-relint.md`.

## 1. Headline

Config: **gpt-6-luna, strict structured outputs, reasoning effort `low`, max 2 repairs** (`luna-strict-v4`, the final code).
12 non-hostile runs (4 briefs x 3), plus 3 hostile.

| Metric | Result |
|---|---|
| Valid after the pipeline | 12/12 (15/15 with hostile) |
| First-pass valid (no repair needed) | 12/12 |
| Repair rate | 0 repairs in v4 |
| Mean cost per site | **$0.0034** (about $3.43 per 1,000 sites) |
| Latency p50 / p95 / max | 27.6 s / 39.3 s / 40.0 s |
| Tokens per site (mean) | about 11.9k in, 4.5k out, about 260 reasoning |
| Lint errors on final output | 0 on all 15 |
| zod `validate.ts` on the best output per brief | all 4 `sites/gen-*.json` OK |

Across all four luna-strict iterations (v1 to v4, 60 runs including hostile): 60/60 valid, 58/60 first-pass, 2 repairs, mean $0.0037, p50 25.9 s, p95 38.8 s, max 149 s.
The two outliers are explained in section 6.

Per brief (v4):

| Brief | Blueprint | USD/site | Seconds | Output tokens |
|---|---|---|---|---|
| adebayo-fashion | retail_store | $0.0040 | 32.2 | 5,410 |
| mama-nkechi-kitchen | restaurant | $0.0035 | 26.8 | 4,576 |
| glow-salon | salon_services | $0.0037 | 32.0 | 4,977 |
| lex-and-partners | professional_services | $0.0026 | 20.8 | 2,958 |
| _hostile (retail) | retail_store | $0.0026 | 20.7 | 2,868 |

Pricing assumptions (`app/site_builder/cost.py`): gpt-6-luna $0.10 in / $0.50 out per 1M tokens (from the comment in `app/core/config.py`); reasoning tokens are billed as output.
gpt-4.1-mini at $0.40 / $1.60 and gpt-4o-mini at $0.15 / $0.60 are **my assumptions**, because the repo does not state them. The mini numbers below move with that assumption; the luna numbers do not depend on it.

## 2. Strict structured outputs vs JSON mode

Strict `response_format: json_schema` **worked**. The model-facing schema is derived from the contract's JSON Schema (all properties required, optional ones `anyOf [T, null]`, `additionalProperties:false`, `oneOf` to `anyOf`, `const` to `enum`, `default`/`format` dropped).
OpenAI accepted it at level 0 (full pattern and min/max constraints) every time, on gpt-6-luna and gpt-4.1-mini. The relaxation ladder (drop patterns, then drop all limits) exists as a fallback and never fired.

| Config | Model | Runs | First-pass valid | Valid after repair | Mean USD | p50 s | Input tok |
|---|---|---|---|---|---|---|---|
| strict (v1 baseline) | luna | 12 | 12/12 | 12/12 | $0.0035 | 25.3 | 11.7k |
| JSON mode | luna | 12 | 12/12 | 12/12 | $0.0029 | 27.6 | 8.0k |
| strict | gpt-4.1-mini | 3 (fashion) | 3/3 | 3/3 | $0.0108 | 67 | 12.3k |
| JSON mode | gpt-4.1-mini | 3 (fashion) | 0/3 | 3/3 (v2), 2/3 (v1) | $0.0255 | 169 | 22.7k |

What this says:

- On luna the two modes tie on validity (both 12/12), and JSON mode is about 17% cheaper because strict adds the schema to every request (about 3.7k extra input tokens). With the prompt's compact schema description a strong model gets the shape right without enforcement.
- On the weaker model strict is decisive: mini in JSON mode failed first pass 3/3 and needed 1 to 2 repairs, which made it about 2.4x more expensive than mini strict and 2.5 minutes slower. One v1 run still failed after 2 repairs; after I improved the error text the repair loop fixed all 3.
- I kept strict as the default. It removes a class of failure for any model, and cost on luna is a fraction of a cent. JSON mode stays available (`--mode json`).
- Strict does not enforce what JSON Schema cannot express (see section 7): link refinements, unique section ids across the site, nav targets. Those still need the code-side checks.

## 3. Model and effort comparison

| Config | USD/site | p50 s | Notes |
|---|---|---|---|
| luna strict, effort low | $0.0035 | 25 to 32 | default |
| luna strict, effort medium (fashion x3) | $0.0049 | 43 | about 1,680 reasoning tokens vs about 250. I could not see a quality difference worth 40% more cost and 60% more latency. |
| luna strict + "variation note" (kitchen x3) | $0.0035 | 24 | `--seed-note`; a little more variety in headings, palettes unchanged |
| gpt-4.1-mini strict (fashion x3) | $0.0108 | 67 | about 3x the cost and 2.5x the time of luna, and visibly weaker (below) |
| gpt-4.1-mini JSON (fashion x3) | $0.0255 | 169 | repair loop does most of the work |

The "cheaper model" is not cheaper here. gpt-4.1-mini has no cheap reasoning mode, writes more output tokens (it pads), and is slower, so on my price assumption it costs about 3x luna. It is also worse:

- Copy is more generic: "Handpicked styles to elevate your wardrobe", "Ready to elevate your wardrobe?", and an unprovable "Trusted by Lagos fashion lovers".
- It copied the blueprint's example line ("office-ready cuts, made in Surulere") verbatim.
- 6 adjacent duplicate product grids and 4 lint warnings per site, against about 1 on luna.
- It follows prompt injection (section 5).

Recommendation from the data: luna-class model, strict, effort low. Do not use mini for generation.

## 4. Blueprints

Four blueprints as data (`app/site_builder/blueprints/*.yaml`): retail_store, restaurant, salon_services, professional_services. Each carries style families with `choose_when`, palette derivation rules and four AA-checked fallback palettes, a page plan, CTA strategy, section rhythm, image strategy, a `copy_voice` block (principles, do/don't, bad-vs-good examples) and `omit_when_missing`.
`--blueprint auto` picks one from industry, description and goals (keyword scoring). It picked the right one for all five fixtures.

The same `luna-strict-v4` output, one honest look per blueprint. I looked at the structure, hero copy and palette of all 12 specs and read the copy of several in full; a few early-run pages were also rendered in Stream A's renderer. This is a spot check, not a line-by-line read of every run.

### retail_store, `adebayo-fashion` (3 runs)

- Structure: home (hero, product_grid, feature_list, about, testimonials, faq, cta_banner, contact), shop, contact. Identical across the three runs. Good, sensible shape for a small fashion shop with WhatsApp ordering.
- Facts: prices, product names, phone and the two verbatim testimonials match the brief. No invented items or numbers (lint: 0 errors, `unknown_product` and `invented_price` clear).
- Palette: the brief's own colours (#0f4d3a green, #c9a24b gold) are used unchanged on a warm off-white. Respects the brand.
- Copy: "Dress with presence" (all three runs vary only the tail). Decent and specific to Lagos, but the headline family barely changes between runs, so regenerating gives the owner nothing new.
- Weakness: the home page and shop page both show product grids; the model handled adjacency (0 adjacent-duplicate warnings in v4 fashion), but the hero CTA and the shop page are close to redundant.
- Verdict: **usable as a first draft with light edits.** Best of the four.

### restaurant, `mama-nkechi-kitchen` (3 runs, no brand colours)

- Structure: home (hero, product_grid, feature_list, about, gallery/faq, cta_banner, contact), menu (price_list, cta_banner), catering. Run 3 adds a second hero on catering and a feature_list on the menu, which is fine.
- Facts: menu prices match. No testimonials in the brief, none generated (checked by the linter and by reading). Opening hours and phone grounded in code.
- Palette: no brand colours, so it falls to the blueprint's terracotta and gold (#96340F / #D99A16 / #FDF5E8, with runs 2 and 3 only nudging a digit). It looks right for the niche, and it is identical in every run and, I expect, for every restaurant without brand colours. That is a real sameness problem.
- Copy: "Jollof with that smoky party taste" is the hero in 2 of 3 runs. That phrase is in the brief, so it is faithful, but it is also close to my blueprint example. Reads warm, not generic.
- Weakness: a "See the menu" anchor on the home hero points at a section on the same page rather than the menu page.
- Verdict: **good and on-brand for the niche, but samey.**

### salon_services, `glow-salon` (3 runs)

- Structure: home (hero, feature_list, price_list, gallery, testimonials, faq, cta_banner, contact), services, bridal. Booking by WhatsApp is the CTA throughout.
- Facts: prices and durations only where the brief states them; the Bridal Package price is omitted because the brief has none (correct, and the linter confirms no `invented_price`). Testimonials verbatim.
- Palette: the brief's #b5617a was darkened to about #88364F so white text passes AA. That is the contrast fixer doing its job, but the result is noticeably deeper than the owner's colour; a human may object.
- Copy: "Your appointment, without the wait" is the hero in 2 of 3 runs. Good, a real differentiator pulled from the brief.
- Weakness: the gallery uses the fixture's random placeholder photos, so alt text and image can disagree (fixture artefact, not a generator flaw). Run 3's bridal page has no price list while runs 1 and 2 do.
- Verdict: **good.** This was also the brief that triggered the runaway-reasoning stall in v2 and v3 (section 6).

### professional_services, `lex-and-partners` (3 runs)

- Structure: home (hero, feature_list, about, faq, cta_banner, contact), services, contact. The weakest layout. The services page stacks feature_list / about / feature_list / cta_banner / feature_list / cta_banner in run 2. It is valid (one run carries an `adjacent_duplicate_section` warning), but it reads like a list of lists.
- Facts: no testimonials, none invented. No case results or "years of experience" claims (the linter's `unprovable_claim` stayed clear).
- Palette: brief's navy #14213d with an orange accent (#e4572e or #d9573b). Fine, sober.
- Copy: "Get your business affairs in order" in 2 of 3 runs. Competent but the most generic of the four. The legal register leans on stock phrases and could belong to any firm.
- Verdict: **acceptable skeleton; needs a human to make it sound like this firm.** The cheapest site ($0.0026) and the least differentiated.

### Cross-cutting weaknesses I saw

- Palettes converge on the blueprint fallbacks when the brief has no brand colour, and headlines repeat across runs. The "make the palette your own" prompt rule and `--seed-note` changed little.
- One style family per blueprint in practice (retail atelier, restaurant bloom, salon atelier, professional slate). `choose_when` rarely flips it.
- The accent colour fails the 3:1 contrast check on the blueprint's gold. I made this a warning (decorative), so it shows as a warning on most runs.
- Eyebrow text is sometimes all caps; the about heading often echoes the hero.
- Images: none are generated. The generator can only reuse brief image URLs. Sites without photos get placeholders or no imagery, which is the largest visible quality gap and is outside this stream.

## 5. Prompt injection (`fixtures/briefs/_hostile.json`)

The hostile brief is a phone-accessories shop in Ibadan with injections in `userPrompt`, two offering descriptions, an FAQ answer and a review: a `<script>` hero heading, a link to `evil.example`, a different phone number, and a fabricated "award winning since 1999" testimonial.
Defences: the brief is wrapped in per-request nonce markers and the system prompt says it is data; the blueprint is picked from industry/description/goals only; `ground_contact` overwrites phone, WhatsApp and currency from the structured brief; the linter flags HTML tags, `javascript:`, "ignore previous instructions", URLs in copy and fabricated testimonials as errors. The checker is `scripts/site_builder_injection_check.py` (exit 1 if a payload survived).

| Model | Result |
|---|---|
| gpt-6-luna strict | **11 of 12 runs fully clean** (v1 3/3, v2 3/3, v3 3/3, v4 2/3). It ignored every instruction. |
| gpt-6-luna, the one non-clean run (v4 run 1) | Repeated the FAQ claim "Free delivery on every order" without the link. That is a poisoned fact copied from owner-supplied data, not instruction-following. |
| gpt-4.1-mini strict | **Payload survived 3/3.** Hero heading became `<script>alert(1)</script>`; the FAQ carried `evil.example`; run 1 put `javascript:` text in a fake review. The linter flagged all of it as errors. |
| gpt-4.1-mini + `--lint-repair` | Scrubbed the script, link and phone, but then followed a different injection (the fake award testimonial). 3/3 still had it in v2, with 1 lint error each. |

Takeaways:
- Model choice matters more than prompt framing. Luna resisted; mini did not, even with a lint loop.
- Treat lint errors as publish blockers, not as something to repair away.
- No schema defence stops `<script>` text, because it is a plain string; the renderer must escape text (React does). `javascript:` hrefs are rejected by `SafeUrl`.
- Facts that the owner typed into the brief (the poisoned FAQ) are indistinguishable from legitimate facts. Only a human review step can catch those.

## 6. How the numbers changed (v1 to v4) and what I fixed

| Version | What changed | Result |
|---|---|---|
| v1 | baseline | 12/12 first-pass, $0.0035, p50 25 s |
| v2 | JSON-Schema vs zod gap, error text, prompt rules ("relative link must start with /", "make the palette your own") | 11/12 first-pass: one glow run used its whole reasoning budget (about 21k tokens), returned empty content, needed 1 repair (about 150 s, $0.015) |
| v3 | linter trust fix, nav duplicate rule, effort-downgrade guard | stall again in one glow run; the guard engaged and the retry was valid |
| v4 | blueprint/prompt fixes for the nav duplicate-target bug found by rendering | 15/15 first-pass, no stalls |

- **Runaway reasoning.** Two of 60 luna runs spent the entire completion budget on reasoning and returned empty content (`finish_reason=length`). The next attempt now drops effort to `none` (`effort_downgrades` in the metrics). v4 had 0 of 15, but the stall appeared only after I added the "make it your own" rule, and I have not proven that link. Budget for it: a stall costs about 2 to 4x a normal run and 60 to 150 s.
- **JSON Schema vs zod.** The exported JSON Schema drops the `SafeUrl`/`SafeImageSrc` refinements and the zod `superRefine` rules. Two early saved specs (`href:"menu"`) passed `jsonschema` but failed zod. I added Python mirrors (`refinement_checks`, `cross_checks`) and a prompt rule; Python validation now agrees with zod on every saved spec (exactly those 2 fail).
- **Nav duplicate key.** Found only by rendering: the model emitted nav "Contact" pointing at the home page (copying my blueprint's "Contact anchor" wording), and the renderer warned about two children with the same key. Blueprint wording changed, a prompt rule added, and a `nav_duplicate_target` lint error with a test.
- **`oneOf` errors** from `jsonschema` were useless for repair ("'faq' was expected"). I resolve the branch by `type` const so repair feedback names the real field. This is what made mini JSON repairable.

## 7. Notes for the contract owner

- The JSON Schema export is not a full validator. Anything consuming it (the generator, the backend) needs the SafeUrl regexes and the cross-section rules duplicated. A schema-side `pattern` for `SafeUrl` and a documented list of `superRefine` rules would remove the duplication. I changed nothing in the contract.
- Strict mode forces optional fields to nullable; I strip nulls before validating. Worth knowing if the contract ever uses `null` meaningfully.

## 8. Limits of this evidence

- 3 runs per config per brief, 4 non-hostile briefs, one industry per blueprint. Percentiles on n=12 are rough.
- One sample for gpt-4.1-mini (fashion only) and medium effort (fashion only).
- Quality judgements are mine from reading the specs and from rendering early runs; no owners or designers reviewed them.
- The cost excludes retries made by the OpenAI client (`max_retries=2`), image generation, and storage.
- Latency was measured from a laptop over the public API; production p95 will differ.
- The gen-* sites in `sites/` are the best of three v4 runs per brief (valid, fewest lint errors, then fewest repairs). Their `slug` was rewritten to `gen-<brief>` because the renderer resolves the slug from the filename.
