# SOP: the `<luran-nav>` part, mobile-menu and section-count QA checks, sample-content marker (stream Q3)

**What shipped (2026-12-24, branch `feature/site-nav-part`):** a `<luran-nav>` part (a row of links on wide screens, a 44 px hamburger button that opens a drawer below a breakpoint), two new QA codes (`QA_MOBILE_NAV_MISSING`, `QA_SECTIONS_FEW`), a "Sample" tag shown in the editor preview on any element marked `data-luran-sample`, and one extra home section in each of the four corpus sites so they keep the clean QA bar. New parts runtime hash `7824a1f6a908`; the older hashes stay (published versions pin theirs).

## Why
Adebayo's feedback on the chat-built sites: no proper mobile header (links wrapped or overflowed), 3-section pages. A model that writes its own hamburger needs script, and the tenant script subset is strict (no `aria-label` writes, no cart/storage, no `dispatchEvent`), so many sites shipped without one. The renderer now owns the behaviour; the model only writes links.

## How (decisions and what was rejected)
| Decision | Why | Rejected |
|---|---|---|
| A custom element, not a CSS-only pattern | focus return, Escape, `aria-expanded`, a breakpoint the owner can name, one tested implementation for every site | `<details>` hack (no Escape, no focus return, cannot be a full-height drawer); model-written script |
| The mobile menu is a native `<dialog>` (`showModal()`), like the cart drawer | top layer escapes the tenant's `overflow`/`transform`/z-index; focus trap and Escape come from the browser | a fixed `div` we position ourselves |
| The tenant's `<a>` elements stay the desktop row; the drawer holds clones | the row comes back unchanged when the screen grows; tenant classes and attributes are kept | moving the same nodes back and forth |
| Internal wrappers are `div role="navigation"`, not `<nav>` | tenant CSS such as `.head nav{display:flex}` would otherwise restyle the drawer's inner list | `<nav>` |
| Defaults are in `:where()` (zero specificity); the drawer's colours come from `--lp-nav-bg` / `--lp-nav-fg` (default Canvas / CanvasText) | tenant CSS always wins; a dark site sets two variables | hard-coded colours |
| `breakpoint` is clamped to 600..1200 px (default 860); `label` is plain text, at most 30 characters (default "Menu") | the mode is chosen by `matchMedia`, so the attribute is honoured exactly | reading the breakpoint from CSS |
| `QA_MOBILE_NAV_MISSING` is an error only when a phone-width header shows **six or more** internal links in the open with no toggle (a `luran-nav`, `<details>`, a button with `aria-expanded`/`aria-controls`, or a checkbox/label) | a logo plus three links fits a phone; five or more is where headers break | flagging every header without a toggle (it would fail sites that are fine) |
| `QA_SECTIONS_FEW` is a **warning** (home page, fewer than five `data-luran-section` elements, judged once at laptop width) | a deliberate one-pager may still publish; the engine enforces six at build time | an error (it would block a legitimate short site) |
| Sample marker: `[data-luran-sample]` gets a dashed outline and a "Sample: replace before publishing" tag, **only in a signed preview** (`inPreview()`) | the backend refuses to publish a site that still has one; the tag is for the editor | showing it on published pages |

## What's involved
| Path | Change |
|---|---|
| `src/parts/nav.ts`, `nav-logic.ts` (new) | the element and its pure rules (`navBreakpoint`, `navLabel`, `navMode`, `isCurrentPage`) |
| `src/parts/sample.ts` (new), `runtime.ts`, `style.ts` | registration, the sample tag, the nav styles |
| `src/qa/{codes,analyze,collect-script,types}.ts` | the two codes; the collector now reads the header region (`chrome`: visible internal links, has a toggle) |
| `scripts/bundle-sites/{law,portfolio,restaurant,store}.ts`, `fixtures/bundles/valid/*.json` | one more home section each (a CTA, a process, a CTA, an ordering FAQ); regenerated with `npm run gen:bundles` |
| `public/parts/parts.7824a1f6a908.js`, `manifest.json` | the new runtime; four older hashes stay |

## Contract for the backend (done in the backend PR `feature/site-design-quality`)
`luran-nav` is allowed with attributes `label` and `breakpoint` only, containing `<a>` links. `data-luran-sample` needs no allowance (all `data-*` are allowed); the publish gate there refuses a site that still carries one.

## Verification
* Unit: `src/parts/nav-logic.test.ts`, `src/qa/analyze.test.ts` (two new tests).
* Real browser (Chromium, the exact bundle CSP, no CSP violation): `src/parts/parts.browser.test.ts` nav tests: desktop row and no button; at 360 px a 44 px button, drawer opens, Escape closes, a link closes, no sideways scroll; growing the window closes an open drawer.
* QA corpus: `npx tsx --test --test-name-pattern="corpus" src/qa/bundle-qa.test.ts` passes (five tests) with the new home sections.
* `npm run lint`, `npm run typecheck`, `npm run check:parts` clean.
* NOT verified live: the QA worker's two new codes against a model-built site on staging (needs the renderer image deployed and the QA gate on).

## Operate / roll back
Deploy the image, then `bash scripts/deploy_renderer_staging.sh ghcr.io/innocent98/luran-sites:sha-<7 chars of main>`; the backend reads the new hash from the renderer (`SITE_PARTS_HASH` is resolved from the renderer's manifest). Roll back by deploying the previous image: sites that already use `<luran-nav>` would then show a plain row of links (an unknown `luran-*` tag is inert), which still works.

## Follow-ups
* Re-vendor the corpus into the backend (`scripts/sync_site_contract.py`) after this merges.
* A footer pattern is CSS in the backend's design guide, not a part; add one if footers keep varying in quality.

## Addendum 2026-12-24: motion QA checks (stream Q3, motion system)
The backend's design guide now teaches the model a motion vocabulary (see `docs/sop/site-builder-design-quality.md` in luranai-api). The worker checks the result in a real browser. **No runtime, parts or hash change** (`7824a1f6a908` stays).

| Item | Decision |
|---|---|
| Where | `collect-script.ts` adds `motion` to `RawPage` (`types.ts`); `analyze.ts::motionFindings` judges it; codes in `codes.ts` |
| Why no new browser pass | every QA context already runs with `reducedMotion: "reduce"`, so a well-behaved page is still and fully visible; anything else is a finding |
| `QA_MOTION_IGNORES_REDUCED` (**warning**) | `document.getAnimations()` still has a running animation or transition; the renderer's `lsite-*` keyframes, its `luran-*` parts and the preview chrome are skipped. `detail`: `{count, names}` |
| `QA_MOTION_HIDES_CONTENT` (**warning** for 1 to 2 blocks, **error** from 3) | visible-layout text (8+ characters, 40x12 px+) whose own or inherited opacity is below 0.05 after the page settled, outside `[hidden]`, `aria-hidden`, closed `details`, dialogs, `luran-nav`, `inert`, fixed elements. One finding per page and viewport with the first example. `detail`: `{count, samples}` |
| Layout shift from reveals | already covered by `QA_CLS_HIGH` |
| Not here | "content hidden when JS fails" and "animates a layout property" are static CSS judgements and live in the backend (`engine/motion_checks.py`); a no-JS browser pass was rejected (double the QA time for what the stylesheet already shows) |
| Tests | `analyze.test.ts` (three unit tests), `bundle-qa.test.ts` (seeded browser test on `fixtures/qa/bundles/seeded-motion.json`, generated by `scripts/gen-qa-bundle-fixtures.ts`); the four corpus sites stay clean; evidence `docs/evidence/bundle-qa/seeded-motion.json` is the worker's own report |
| Not verified | a model-built site on staging; a page whose animation is driven by a script rather than CSS (it is still seen by `getAnimations()` only when it uses the Web Animations API or CSS) |
