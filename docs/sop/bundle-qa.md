# SOP: the QA worker on bundle sites (stream S7, T1 and T3)

**What shipped (2026-12-21, branch `feature/bundle-qa`):** the QA worker now checks the chat-first builder's bundle sites, published or draft, at 360/768/1280 plus a 390px overflow pass, with two new finding codes (`QA_CSP_VIOLATION`, `QA_UNFILLED_IMAGE_SLOT`), and four fixes to what the old checks saw on bundle markup (one of them hid every sideways overflow on a phone). Request and response shapes are unchanged. PR: see the pull request for `feature/bundle-qa`. The backend mapping of the new codes is S7 T2, not part of this change. **The QA gate stays OFF on staging until the QA VM exists** (Adebayo's item).

## Why
The AI writes pages that look right at 1280px and overflow a phone: model tests showed 16 to 31 px of sideways scroll at 390px. The worker built for SiteSpec sites already rendered, measured and screenshotted pages, but on bundle sites it (1) never saw the bundle's sections (`data-luran-section`, not `data-section-id`), (2) would have rejected every bundle draft (it looked for `data-preview="1"`, which a bundle draft does not carry), (3) did not check the two things bundle sites add: images the renderer fills from slots, and a CSP the tenant's own css/js can trip. Writing the seeded overflow fixture then showed a fourth problem, worse than the first three: the existing overflow check could not see overflow on a phone at all.

## How (decisions and what was rejected)
| Decision | Why |
|---|---|
| Keep the worker's contract: same `renderUrl`, same `QaReport`, same finding fields; add codes only | The backend QA client is built to it (`docs/fe-integration-guide-qa-api.md`). A bundle site is just another render origin |
| Draft goes through the existing Node-side token exchange and cookie; only the "is this really the draft" test changed: a bundle draft is the one that loads `/_luran/preview-bridge.js` | The renderer serves that script only to a cookie-gated preview (`src/bundle/parts-serve.ts`, tested), so it is a marker a published page cannot carry. Rejected: adding a `data-preview` attribute to the bundle document (a renderer change, outside this task) |
| **Overflow is measured against `documentElement.clientWidth`, not `window.innerWidth`** | On an emulated phone (`isMobile`) Chrome grows `innerWidth` to the widest content (a 438px page on a 360px phone reports 438), so `scrollWidth > innerWidth` was never true and the check reported nothing; the page showed up only as a weaker `QA_EDGE_GUTTER` warning. `clientWidth` stays 360. Applies to spec sites too |
| A 390px overflow-only pass, run only for bundle sites (detected from `data-luran-section`) | 390 is the phone width the AI pages overflowed at. It loads each page once more and runs only the overflow rules; no screenshot, axe or links, so it costs about one page load per page. It is not listed in `viewports[]` (that list stays the three widths fully measured), only in a finding's `viewports`. Rejected: adding 390 to `DEFAULT_VIEWPORTS` (a fourth full pass and screenshot per page, and a changed response for the spec path) |
| `QA_OVERFLOW_X` names the widest element (`selector`, `sectionId`), also when every candidate was filtered out | The finding must be actionable: the AI edits "this element". A fallback picks the widest element when the usual filters (clipping ancestor, scroller) leave none |
| `QA_CSP_VIOLATION` (error): a `securitypolicyviolation` listener registered by an init script before any page script, read after the page settles and before the worker touches the page; console CSP lines merged in (one per blocked target) | The event is the browser's own record, including `directive`, `blocked`, source file and line. The console line is a fallback for what the listener missed (a violation before the document existed). The worker's own actions (axe, the contrast style tag) run after the snapshot, so they can never be blamed on the site. CSP console lines are removed from `QA_CONSOLE_ERROR`, so a block is reported once |
| `QA_UNFILLED_IMAGE_SLOT` (warning): an `<img data-slot>` whose `src` is missing or a `data:` image | The renderer always writes a `src` on a slot (`src/bundle/assemble.ts`): the Cloudinary URL, or its neutral `data:image/svg+xml` placeholder. No import from `src/bundle` (the image carries only `src/qa`). A warning: a site with an empty picture spot is poor, not unsafe, and the owner may add photos after publish |
| Fix found on the way: two CSP findings on one page were merged into one by `mergeFindings` (no selector); the merge key now includes `detail.blocked` | Found by the seeded CSP fixture: only the first violation per page survived |
| Fix found on the way: a parent's text box was reported as overlapping its own inline child (`<h1>I build <span>fast</span> software</h1>`, `<span>&copy; <span data-year>2026</span> Tobi</span>`) as an **error** | Common AI markup; it blocked a good site. The collector now numbers elements and their ancestors (`eid`, `anc`); a parent is not compared with its descendant |
| The test sites are served by the renderer's own `Response` builders (`documentResponse`, `assetResponse`, `dataResponse`, parts and bridge files) in `src/qa/seed/bundle-site.ts`, not by a Next server | Headers (the real CSP), hashes and markup are the renderer's; tests need no dev server. Fonts, maps and Cloudinary are answered locally so results do not depend on the network. The draft stand-in follows the renderer's cookie rules |
| Spec-era code that is not part of the gate stays (`spec` body, `critique/`, `seed/`) | Removing it is stream S8; nothing in `analyze.ts`, `collect-script.ts` or `runner.ts` was keyed on SiteSpec blocks, so no check was dropped |

## What's involved
| Path | Change |
|---|---|
| `src/qa/collect-script.ts` | layout viewport width; sections by `data-luran-section` too; `slot` and raw `src` on images; widest-element fallback for overflow; element/ancestor numbers on text |
| `src/qa/analyze.ts` | `isPlaceholderSrc`, `QA_UNFILLED_IMAGE_SLOT` in `imageFindings`; `cspFindings`, `cspFromConsole`, `mergeCsp`, `isCspConsoleText`; CSP console lines excluded from `runtimeFindings`; overflow message names the element; parent/child skip in `overlapFindings`; `csp` in `PageInput` |
| `src/qa/codes.ts` | `QA_CSP_VIOLATION`, `QA_UNFILLED_IMAGE_SLOT` |
| `src/qa/runner.ts` | CSP listener in the init script; snapshot before the worker acts; bundle draft marker; 390px overflow-only pass (`overflowWidths` option); probe widths not listed in `viewports[]` |
| `src/qa/report.ts` | merge key includes `detail.blocked` |
| `src/qa/types.ts` | `RawImage.slot/srcAttr`, `RawText.eid/anc`, `CspRecord` |
| `src/qa/seed/bundle-site.ts` (new, not in the image) | the renderer-faithful bundle server, draft cookie gate, form `/start` endpoint, local answers for fonts/maps/Cloudinary |
| `fixtures/qa/bundles/seeded-{overflow,unfilled-slot,csp}.json`, `scripts/gen-qa-bundle-fixtures.ts` | the three seeded defects (valid bundles; the restaurant corpus site plus one section each) |
| `src/qa/bundle-qa.test.ts` (new), `scripts/bundle-qa-evidence.ts` (new) | tests and the evidence run |
| `docs/runbook/qa-service.md` (new), `docs/qa/service.md`, `docs/checklist/luran-sites.md` | docs |

No change to `deploy/`, env files, the backend or the dashboard.

## Finding codes the backend gate must map (S7 T2)
| Code | Severity as sent | Gate | Owner-facing meaning |
|---|---|---|---|
| `QA_CSP_VIOLATION` (new) | error | **block publish** (it is an `error`, so `blocked: true`) | "Something on the page (a script, style or picture from another website) was blocked for your visitors' safety." `detail.blocked` is the URL or `inline`/`eval`: for logs and for the AI's repair prompt, not for the owner |
| `QA_UNFILLED_IMAGE_SLOT` (new) | warning | **do not block**; show, and offer "add a photo" | "A picture spot on your site has no photo yet." `detail.slot` is the slot name |
| `QA_OVERFLOW_X` (existing) | error | block | now reliably fires on phones; `viewports` may include `390`; `selector`/`sectionId` name the element: feed them to the repair prompt |
Any other code needs no mapping: keep keying on `severity`. A backend that has a table of codes for owner copy needs entries for the two new codes; unknown codes must degrade to the finding's own `message`.

## Verification
* `npx tsx --test src/qa/bundle-qa.test.ts` (real Chromium; 4 unit tests need none): the 4 corpus sites have no overflow at 360 or 390, no CSP violation, no broken page or script, unfilled slots exactly the corpus' `source: none` slots, and no other error or warning; bound slots leave none; seeded overflow is an error with the element's selector at 360 and 390, and is still found at 390 when no phone viewport is requested (overshoot exactly 24px); seeded unfilled slot is one warning naming `chef-portrait`; seeded CSP gives `img-src` and `connect-src` errors naming `evil.test`, every attempt died as `csp` before any network use; a draft with a token is judged instead of the published site, the token appears on one request and nowhere in the report, a wrong token is `PreviewError`; the report keeps its exact top-level and finding fields. Also passing: `analyze`, `report`, `preview-draft`, `server` tests (39).
* Evidence, `docs/evidence/bundle-qa/*.json` (written by `scripts/bundle-qa-evidence.ts`; the worker's own reports, with axe and pixel contrast on): see "Evidence".
* Lint, type-check: the commands in `.github/workflows/ci.yml`.

## Evidence
Produced by `npx tsx scripts/bundle-qa-evidence.ts` on 2026-12-21: the worker's own `runQa` (all checks on, axe and pixel contrast included, 360/768/1280 + the 390 pass) over sites served by the renderer's own response builders, external hosts answered locally. Reports are committed in `docs/evidence/bundle-qa/`; no secrets (the draft token is a placeholder string, and the reports hold no token).

| Report (`<name>.json`) | blocked | errors | warnings | error codes | warning codes |
|---|---|---|---|---|---|
| store-fashion | true | 4 | 13 | QA_CONTRAST_LOW | QA_CLS_HIGH, QA_CONTRAST_AA, QA_TAP_TARGET_SMALL, QA_UNFILLED_IMAGE_SLOT |
| portfolio-developer | false | 0 | 13 | none | QA_CLS_HIGH, QA_TAP_TARGET_SMALL, QA_UNFILLED_IMAGE_SLOT |
| law-firm | true | 8 | 12 | QA_CONTRAST_LOW | QA_CLS_HIGH, QA_CONTRAST_AA, QA_TAP_TARGET_SMALL |
| restaurant | true | 4 | 6 | QA_CLS_HIGH, QA_CONTRAST_LOW | QA_CLS_HIGH, QA_TAP_TARGET_SMALL, QA_UNFILLED_IMAGE_SLOT |
| store-fashion-slots-bound | true | 4 | 11 | QA_CONTRAST_LOW | QA_CLS_HIGH, QA_CONTRAST_AA, QA_TAP_TARGET_SMALL |
| portfolio-developer-slots-bound | false | 0 | 6 | none | QA_CLS_HIGH, QA_TAP_TARGET_SMALL |
| law-firm-slots-bound | true | 8 | 12 | QA_CONTRAST_LOW | QA_CLS_HIGH, QA_CONTRAST_AA, QA_TAP_TARGET_SMALL |
| restaurant-slots-bound | true | 4 | 5 | QA_CLS_HIGH, QA_CONTRAST_LOW | QA_CLS_HIGH, QA_TAP_TARGET_SMALL |
| seeded-overflow | true | 6 | 5 | QA_CLS_HIGH, QA_CONTRAST_LOW, QA_OVERFLOW_X, QA_TEXT_OFFSCREEN | QA_CLS_HIGH, QA_TAP_TARGET_SMALL |
| seeded-unfilled-slot | true | 4 | 6 | QA_CLS_HIGH, QA_CONTRAST_LOW | QA_CLS_HIGH, QA_TAP_TARGET_SMALL, QA_UNFILLED_IMAGE_SLOT |
| seeded-csp | true | 8 | 5 | QA_CLS_HIGH, QA_CONTRAST_LOW, QA_CSP_VIOLATION | QA_CLS_HIGH, QA_TAP_TARGET_SMALL |
| draft-overflow | true | 6 | 5 | QA_CLS_HIGH, QA_CONTRAST_LOW, QA_OVERFLOW_X, QA_TEXT_OFFSCREEN | QA_CLS_HIGH, QA_TAP_TARGET_SMALL |

What they prove: the seeded overflow gives `QA_OVERFLOW_X` (error, `viewports` `[360, 390]`, selector `section#promo > div.wrap > div.promo-banner`); the seeded unfilled slot gives one `QA_UNFILLED_IMAGE_SLOT` (warning) and its bound twin none; the seeded CSP site gives `QA_CSP_VIOLATION` for `img-src` (css background) and `connect-src` (js fetch), both `https://evil.test/...`; the draft run reports the overflow that exists only in the draft; **none of the four corpus sites has an overflow, CSP violation, script error, failed request, broken image or broken link** (the parts runtime, the site js and the real CSP all ran).

**Live, real renderer (published):** `next dev` (the real proxy and route handlers) + the mock API serving the corpus and the seeded fixtures, and the worker's own HTTP server (`POST /qa` with `renderUrl`, viewports `[360]`): `seeded-overflow` answers 200 with `QA_OVERFLOW_X` (error, viewports `[360, 390]`, selector `section#promo > div.wrap > div.promo-banner`) and `QA_TEXT_OFFSCREEN`; `seeded-csp` answers 200 with `QA_CSP_VIOLATION`; `restaurant` answers 200 with none of the bundle-specific errors. This live capture predates `docs/sop/bundle-corpus-fixes.md`: its `restaurant` entry shows the corpus as it was (contrast and layout-shift findings that are now fixed), so read it for the mechanism, and `restaurant.json` / `summary.json` for the current corpus. Reports: `docs/evidence/bundle-qa/live-http-published.json`. The `QA_IMG_BROKEN` errors in the two seeded reports are an artefact of that run: the seeded fixtures bind slots to a fake Cloudinary URL, which the worker really fetched (404); the in-process evidence answers it locally. Not run live: the draft route (needs real preview keys).

## What the corpus showed (read before trusting "passes clean")
The first run of the worker found real defects in all four corpus sites (footer contrast 1.0 to 1.7:1 because the renderer's footer wrapper has no class; eyebrow contrast; small tap targets; layout shift, worst `restaurant` `/visit` at 0.63). They were fixed in the corpus, not by loosening a check: see `docs/sop/bundle-corpus-fixes.md`. The corpus tests now pin the bar: **no error and no warning except `QA_UNFILLED_IMAGE_SLOT`** on each site as shipped, and **no error and no warning at all** with every slot bound.
For the S3 prompt work: tell the model the footer and header wrappers have no class (it must write its own wrapper div inside the html), that `main>[data-luran-section]` is where a section's padding goes, and that the parts elements need `display:block` and a reserved height.

## Operate / roll back
Nothing to deploy beyond the normal worker image; no env var, port or secret. Revert the PR to roll back (the worker then reports neither new code and no 390 pass). The `clientWidth` fix also applies to spec sites; if a spec benchmark moves, that is the reason (it can only add overflow findings that were hidden). Runbook: `docs/runbook/qa-service.md`.

## Follow-ups
* **Backend S7 T2:** map the two new codes (table above); treat unknown codes by `severity`.
* **S3 prompt:** carry the corpus rules (generator comment in `scripts/gen-bundle-corpus.ts`) into the model's instructions. Optionally have the parts runtime ship `display:block` and a default `min-height` itself, so a site that forgets still does not shift.
* The worker fetches Google Maps and fonts for real in production (`safeFetch`); the evidence run answers them locally. A real-network run on the QA VM is still to do.
* A non-2xx answer to the form's `/_luran/forms/<key>/start` call made a run hang until the timeout once, with the harness answering 404 (cause not isolated; a 200 and an unrelated 404 behave). Not reproducible on the real renderer, which answers 200 for a published site. Worth a hardening test when the QA VM is up.
* Live run of the DRAFT route against `next dev` plus the mock API with real preview keys (`scripts/qa-draft-live.ts` is the template). The tests use a stand-in that follows the renderer's cookie rules; the real proxy's preview rules are covered by `src/proxy-bundle.test.ts`.
* S8: remove the `spec` body, `src/qa/critique/` and `src/qa/seed/` defect benchmark with SiteSpec.

**Update 2026-12-23 (checkout part):** `request.sizes()` is now bounded at 1.5 s in `src/qa/runner.ts`. A request the worker fulfils itself with `Cache-Control: no-store` is never reported as finished by Chromium, and the unbounded call hung a whole run (it stalled the CI step on PR #25). The seeded renderer (`src/qa/seed/bundle-site.ts`) also serves `/_luran/checkout/config`, as the real renderer does. See `docs/sop/site-checkout-part.md`.
