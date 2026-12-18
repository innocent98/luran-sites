# SOP: renderer fixes from the QA harness (first M2 slice)

**What shipped (2026-12-18):** five renderer defects found by stream QA's harness (PR innocent98/luran-sites#3) fixed on `feature/site-renderer-production` (stacked on `feature/site-contract-v1`). Verified with `scripts/qa.ts` against a production build: all 3 showcase sites and the 4 generated sites went from 0 errors / 6-12 warnings each to **0 errors / 0 warnings** (generated sites: only network-bound LCP warnings from picsum remained in two runs, not renderer defects).

| Finding | Root cause | Fix |
|---|---|---|
| `QA_EDGE_GUTTER`: 8px white strip both sides | `layout.tsx` never imports `globals.css`, so no reset applied and the browser default body margin showed | `body { margin: 0 }` in `src/theme/base.css` (the CSS that is actually loaded) |
| `QA_TAP_TARGET_SMALL` (buttons 35px, text links 16-29px) | per-family `.btn` / `.hdr__cta` overrides set 36-40px or 0; links had no target size | touch-target floor appended LAST in `families.css` (44px buttons; at <=1024px brand, nav, contact and footer links are 44x44 inline-flex) |
| axe `scrollable-region-focusable` | gallery `strip` scrolls sideways | the list gets `tabIndex=0`, an `aria-label` and a focus ring (`gallery.tsx`, `blocks.css`) |
| `QA_IMG_OVERSIZED` (1200px thumbnails) | plain `<img>` with no `srcset` | `src/blocks/lib/image-srcset.ts`: srcset for picsum, Cloudinary, Unsplash (URL-based resizing, no proxy, no `remotePatterns`, unknown hosts get none); `sizes` set per block; logo `96px` |
| `QA_CONTRAST_AA` (footer credit 3.5, CTA labels 3.9-4.4) | translucent tints toward the text colour behind text (bloom footer pill, secondary buttons, stat tiles, slate CTA box) lowered contrast | tints now darken or become outlines; accent/muted tokens ensure 5.2:1 (headroom) instead of 4.5 (`tokens.ts`) |

Decisions: srcset only for CDNs that resize on the URL, because Next's image optimizer would need an allow-list of every tenant host (cost and SSRF surface). Real tenant images will be Cloudinary URLs (rewriter included, untested live).

Tests: `src/blocks/lib/image-srcset.test.ts` (4). Roll back: revert the commit; CSS and tokens only.
Follow-ups: the rest of M2 (see checklist); `QA_PERF_LCP` on gen sites is picsum latency, re-measure with local assets; a QA run is not yet in CI (needs the QA PR merged).
