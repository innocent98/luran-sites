# SOP: Luran Sites QA loop (deterministic checks, seeded benchmark, visual critique, publish smoke)

**What shipped (2026-12-18, draft PR `innocent98/luran-sites#3`, branch `feature/site-qa-harness`):** a Playwright-based QA worker that renders a site at 360/768/1280 px and reports stable-coded findings (error blocks publish, warning shows to the owner); a seeded-defect benchmark that measures it; a vision-model critique loop that turns findings and screenshots into validated `EditOps`; a tested publish smoke-check module; and a resource measurement with a deployment recommendation.

## Why
Generated sites can be broken in ways a schema cannot see (overflowing headings, unreadable contrast, missing or filename alt text, broken links and images, console errors). The design asks for "the AI looks at what it built" before an owner sees it, and for a smoke check before a version goes live. None of it is useful unless its hit rate, false-positive rate, cost and resource footprint are measured, so those are part of the deliverable.

## How (decisions and rejected alternatives)
| Piece | Decision | Rejected alternative |
|---|---|---|
| Checks | Read the LIVE DOM and pixels (`src/qa/collect-script.ts`, `analyze.ts`), merged across viewports; pure analysis functions are unit-tested | Linting the spec (cannot see wrapping, clipping, contrast over rendered colour) |
| Contrast | Sample the screenshot with all glyphs made transparent, 10th-percentile-worst of a pixel grid per text box; photos/gradients reported `QA_CONTRAST_UNVERIFIABLE` (info), never as a pass | Trusting CSS colours (miss overlays, gradients) |
| Severity | error = blocks publish (contrast < 3:1, overflow, broken link/image, crashes, tiny tap targets without WCAG 2.5.8 spacing); warning = shown to the owner | One level (would block on cosmetic issues) |
| Worker | small Node service (`src/qa/server.ts`: `POST /qa`, bearer token, host allow-list, FIFO queue, 429 when full, browser recycle) plus CLI `scripts/qa.ts` | Python-side Playwright (second runtime, and the renderer is Node) |
| SSRF | `src/qa/net-policy.ts`: browser context route, DNS-pinned prober, IPv6 embedded-IPv4 decoding, renderer port pinning. Residual: browser DNS rebinding, so the network must also deny private ranges (see `docs/qa/resource-report.md`) | Allow-list only (tenant pages load third-party images) |
| Benchmark | Defects are spec-level (a real generator/editor mistake) or SYNTHETIC DOM; an in-browser `oracle` proves a defect reached the DOM, otherwise `not-manifest`, not counted either way | Counting every injection (would credit the checker for things the renderer already prevents, or blame it for things that never happened) |
| Critique | Same `proposeEdit` pipeline as the chat editor (all safety filters), 2 rounds max, revert guard on any new error, every round recorded; OpenAI and Claude (`claude-sonnet-5-5`, sampled on 5 cases) wired marked untested | Free-form model output applied directly |
| Critique scope | Model sees only spec-fixable findings; may not remove sections or clear working images (v1 did exactly that) | Showing it every finding |
| Publish smoke | `src/qa/smoke.ts` with injected network deps; unwired checks report `skipped / NOT verified`, never pass | Hard-coding backend calls that do not exist yet |

## What's involved
- `src/qa/**` (checks, runner, server, net-policy, smoke, `seed/` defects and scoring, `critique/` loop, tiling, judge, providers); `src/edit/propose.ts` gained optional `images`, `extraSystem`, `fullContext` (no behaviour change when unset).
- `scripts/qa.ts` (CLI, exit 1 if blocked), `qa-server.ts`, `qa-bench.ts` (resumable benchmark), `qa-critique-eval.ts`, `qa-vision-probe.ts`, `qa-resource.ts` + `qa-resource-child.ts`.
- Evidence: `docs/qa/seeded-defect-report.md` (+ `bench/`), `docs/qa/critique-report.md` (+ `critique/`, `critique/v1/`), `docs/qa/resource-report.md` (+ `resource/`), `docs/qa/vision-probe.json`. FE/backend contract: `docs/fe-integration-guide-qa-api.md`.
- Dependencies: `playwright-core`, `axe-core`, `pngjs`. The cached Chromium is build 1248 while Playwright wants 1260: `src/qa/browser.ts` scans the cache (`QA_CHROMIUM_PATH` overrides).
- Env: `QA_TOKEN`, `QA_PORT` (3120), `QA_RENDER_PORT`, `QA_ALLOWED_LOCAL_PORTS`, `QA_ALLOWED_HOSTS`, `QA_CONCURRENCY` (1), `QA_JOB_TIMEOUT_MS` (120000), `QA_MAX_QUEUE` (10), `QA_RECYCLE_AFTER_JOBS` (50), `QA_NO_SANDBOX`, `QA_HOST_RULES`, `QA_LOOPBACK_HOST`.

## Verification
- Unit tests on the pure logic and the contracts: `npx tsx --test src/qa/*.test.ts src/qa/seed/*.test.ts src/qa/critique/*.test.ts` (color, analyze, report, sample, link-rules, server, net-policy, score, smoke, critique); `npx tsc --noEmit`; `npx eslint src/qa scripts`.
- Seeded benchmark: **123/123 manifest defects detected, 75/75 blocking ones blocked, 0 errors on 7 clean sites** (it moved from 76% after two checker/benchmark corrections; read the caveats in the report: author-written, tuned on the same sites).
- Critique: 90.5% of detectable seeded defects fixed by `gpt-6-luna` at $0.0017 per loop; no measurable gain on real generated sites.
- Resources, measured in Docker (`--memory=1536m --cpus=2`, Playwright noble image): one generate-QA is about 17 CPU-s, 20 s, 1.1 GB peak (fits); two at once hit the 1.5 GB limit; a publish check is about 4 CPU-s, 5 s, 0.8 GB. Recommendation: separate 2 vCPU / 4 GB VM, concurrency 1, 2 GB limit.
- Real renderer defects found on the way, fixed on `feature/site-renderer-production` (`bc0be97`): body margin, sub-44px tap targets, unfocusable gallery strip.

## Operate / roll back
- Run: `npm run build && LURAN_LOCAL_VERIFY=1 SITES_DOMAIN=localhost npx next start -p 3110`, then `npx tsx scripts/qa.ts sites/<x>.json` or `QA_TOKEN=... npx tsx scripts/qa-server.ts`. Never commit temp specs (`sites/qa-*.json` is git-ignored).
- Roll back: the worker is additive and nothing imports it from the renderer; remove the branch's `src/qa`, `scripts/qa*` and the three dependencies. `proposeEdit`'s new options are optional.
- Do NOT deploy without the network egress deny rule in the resource report.

## Follow-ups
- Re-measure detection on the 20 benchmark briefs (unseen sites) and critique with two human raters.
- Contrast over photos and gradients is unverifiable today; add a hero-overlay check in the renderer or sample background images.
- Wire `widget_config` and `form_submit` smoke checks when the backend collections exist; run the smoke check against a real public URL.
- Per-section localisation of contrast findings is weak (2 of 7 on the surface-tone defect).

## Packaging (2026-12-18)
The worker ships as `deploy/qa/Dockerfile` (3.7 GB, Playwright v1.66.1 noble base, only the four runtime deps and tsx at lockfile versions, non-root `pwuser`). Contract, env table, hardened `docker run`, egress rules and the Python arq call pattern are in `docs/qa/service.md`; real responses are in `docs/qa/captures/service-*`. New worker settings: `QA_HOST` (listen address; a token is mandatory off loopback) and `QA_ALLOW_SPEC` (off in the image). Roll back by running the previous image tag; the worker keeps no state.

## Security fix: redirects and DNS rebinding (2026-12-19)
An automated review found that the image cache used Playwright's `route.fetch()`, which follows redirects in Node, so a public tenant-influenced URL could 30x the worker to an internal address (metadata, 10/8, 127/8, ...) after the egress policy had checked only the first URL. Fixed in `src/qa/safe-fetch.ts` (manual redirects, policy re-run on every hop, 5-hop cap, public-only connect-time lookup) and `src/qa/runner.ts` (all cross-origin GET/HEAD requests now go through it, so Chromium never connects to them), plus `NetPolicy` now refuses credentials and trailing-dot names. Details, tests and what remains open: `docs/qa/service.md`, "Network rules". Roll back by reverting the PR; the network-level egress deny stays required either way.

