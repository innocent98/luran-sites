# Runbook: the QA worker on bundle sites

Audience: whoever runs or debugs the QA worker (`src/qa`, image `deploy/qa/Dockerfile`). Contract, hardening and the draft mechanism: `docs/qa/service.md`. What shipped and why: `docs/sop/bundle-qa.md`.

> **The QA gate is OFF on staging and stays off until the QA VM exists** (an item for Adebayo: the worker needs its own host with the network rules in `docs/qa/service.md`, "Network rules"). Until then nothing on staging calls `POST /qa`, no site is blocked by a finding, and this runbook is for local runs and for the day the VM is up. Do not enable the gate, the backend job or any flag for it from this repository.

## What the worker does for a bundle site
A bundle site (`docs/sop/bundle-contract.md`) is pages of HTML sections plus one css and one js, served by the renderer under a strict CSP with the parts runtime. The worker is given a `renderUrl`, nothing else:

| Case | `renderUrl` the backend sends | What the worker does |
|---|---|---|
| Published site | `https://<slug>.<sites domain>/` | loads the home page, follows its internal links (up to `maxPages`, default 6), at 360, 768 and 1280 px |
| Draft | `https://<slug>.<sites domain>/?preview=1&pt=<signed token>` | exchanges the token once in Node, then loads every page with `?preview=1` and the preview cookie; refuses (502 `preview_unavailable`) when the renderer did not show the draft. A bundle draft is recognised by its preview bridge script (`/_luran/preview-bridge.js`, loaded only by a draft); a spec draft by `data-preview="1"` |
| Bundle site, either way | (detected from the page: sections carry `data-luran-section`) | one extra, lightweight pass at **390 px**: sideways overflow only, no screenshots, no axe, no link probes |

Scripts run in every load (the parts runtime and the site's own js), so a script that breaks, or a file the CSP blocks, is seen.

## Finding codes for bundle sites
Codes are a public contract: add, never rename. Severity decides the gate: **any `error` sets `blocked: true`**. New in this release are the two marked **new**; the others existed and now work on bundle markup too.

| Code | Severity | Means | Evidence in the finding |
|---|---|---|---|
| `QA_OVERFLOW_X` | error | the page scrolls sideways at 360 or 390 px (any width measured) | `selector` + `sectionId` of the widest element, `message` names it and the overshoot, `detail.culprits` (up to 3), `viewports` lists the widths (e.g. `[360, 390]`) |
| `QA_TEXT_OFFSCREEN` | error | text runs past the screen edge even when an ancestor hides the overflow | `sectionId`, `detail.example`, `detail.rightEdge` |
| `QA_CSP_VIOLATION` **new** | error | the browser blocked something the page tried to load or run (script, style, image, font, fetch, frame, inline code) under the site's Content-Security-Policy | `detail.directive` (e.g. `img-src`, `connect-src`), `detail.blocked` (the URL, or `inline` / `eval`), `detail.file` + `detail.line` (the site file it came from, when the browser says), `page` |
| `QA_UNFILLED_IMAGE_SLOT` **new** | warning | an `<img data-slot>` shows the renderer's grey placeholder: its asset is `source.kind = "none"` (or its URL is not one the renderer will serve) | `detail.slot`, `selector`, `sectionId` |
| `QA_CONTRAST_LOW` / `QA_CONTRAST_AA` | error / warning | text colour too close to its background | `sectionId`, `detail.worstRatio`, `detail.required` |
| `QA_TEXT_OVERLAP`, `QA_TEXT_CLIPPED`, `QA_EDGE_GUTTER` | error or warning | layout defects | as before |
| `QA_TAP_TARGET_TINY` / `_SMALL` | error / warning | targets under 24 / 44 px | as before |
| `QA_IMG_*`, `QA_LINK_*` | mixed | broken images and links, missing alt text | as before |
| `QA_CONSOLE_ERROR`, `QA_PAGE_ERROR`, `QA_REQUEST_FAILED` | warning, error, warning | a script logged an error, crashed, or a file failed. A console line that is a CSP block is **not** repeated here: it is `QA_CSP_VIOLATION` | as before |
| `QA_CLS_HIGH`, `QA_PERF_*` | warning (CLS error above 0.25) | layout shift and weight budgets | as before |
| `QA_A11Y_*` | info / warning / error from axe impact | axe-core rules | as before |
| `QA_PAGE_LOAD_FAILED` | error | a page did not load or answered 4xx/5xx | `page`, `detail.status` |

Dropped: nothing in the analyser was keyed on SiteSpec blocks, so no check was removed. The spec-era pieces that are not part of the gate stay for now and go with stream S8: the `spec` request body (off in the image), `src/qa/critique/`, `src/qa/seed/`.

## Run it locally (no network needed)
Needs a Chromium (`npx playwright-core install chromium-headless-shell`, or `QA_CHROMIUM_PATH`). The sites are served the way the renderer serves them, from the renderer's own response builders, and Google Fonts, Google Maps and Cloudinary are answered locally.

```bash
# the 4 corpus sites, the same 4 with every image slot bound, 3 seeded defects, 1 draft -> docs/evidence/bundle-qa/*.json
npx tsx scripts/bundle-qa-evidence.ts
# only some of them
ONLY='seeded|draft' npx tsx scripts/bundle-qa-evidence.ts
# the tests of this area (needs a Chromium; skipped without one)
npx tsx --test src/qa/bundle-qa.test.ts
```
Against a real renderer (dev server + mock API, `docs/sop/bundle-renderer.md`), the existing CLI works unchanged: `npx tsx scripts/qa.ts --url http://restaurant.localhost:3100 --out qa-out/restaurant`.

## Reading a result
1. `blocked` false: no error-level finding. It does **not** mean the site is good: read `notVerified` and the warnings.
2. `QA_OVERFLOW_X`: open the `selector`; the usual causes are a fixed `width`/`min-width` over 100%, a grid with a fixed column, an image without `max-width:100%`, long unbreakable text. Fix in the css; the finding repeats until the page no longer scrolls sideways at 360 and 390.
3. `QA_CSP_VIOLATION`: `detail.blocked` is what the site tried to load. The fix is never to loosen the CSP: remove the external reference (use a bound image slot, a system or Google Fonts font, same-origin fetches).
4. `QA_UNFILLED_IMAGE_SLOT`: bind a photo to the slot (`assets[].source`) or remove the `<img data-slot>`. A warning, never a block.
5. 502 `preview_unavailable`: the draft could not be shown (expired, used or wrong token; renderer unreachable). Treat as "QA unavailable", never as a pass.

## Troubleshooting
| Symptom | Cause / action |
|---|---|
| `blocked: true` on a good-looking site with `QA_CONTRAST_LOW` in a footer | the css targets a class the renderer does not put on the footer wrapper (`<footer id data-luran-section>` has no class): the site must wrap its footer html in its own `<div class="foot"><div class="wrap">`, or style `#site-footer`. A bare `a{color}` rule also recolours part links (`luran-whatsapp a`), so give footer links their own colour. This is a real defect; the corpus fixes are in `docs/sop/bundle-corpus-fixes.md` |
| `QA_CLS_HIGH` on a page with `luran-hours`, `luran-map`, `luran-form`, `luran-products` or `luran-reviews` | the parts are inline and empty until the runtime has run, so they hold no height and the footer jumps when they fill in. The site css gives each `display:block` plus a `min-height` (and `aspect-ratio` for the map). Find the mover with the layout-shift `sources` rather than guessing |
| Overflow appears only on a phone | expected: the worker measures the layout viewport (`documentElement.clientWidth`), not `innerWidth` (which an emulated phone grows to the width of the content and so hides the overflow) |
| `QA_CLS_HIGH` on a page with the map or live data | likely the parts inserting their content after load (not isolated); reserving the container's height would remove it. Real for visitors, not a worker artefact |
| Job hangs until `504` | a page request that the worker answered with an error status while the page was waiting on it; check the renderer's logs for the path. Seen once with a stand-in that 404'd the form's `/start` call (cause not isolated); the real renderer answers 200 |
| `Chromium not found` | `QA_CHROMIUM_PATH`, or `npx playwright-core install chromium-headless-shell` |

## Operate / roll back
No new environment variable, port or secret. Roll back by reverting the PR (the old worker simply reports no `QA_CSP_VIOLATION` / `QA_UNFILLED_IMAGE_SLOT` and no 390 pass). The image `deploy/qa/Dockerfile` needed no change: `src/qa/seed/` (which holds the bundle harness) is already removed from it, and nothing under `src/qa` imports from `src/bundle`.
