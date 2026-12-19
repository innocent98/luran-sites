# SOP: Gate G2 evidence (accessibility, screenshots, Lighthouse, safety grep)

**What shipped (2026-12-18, branch `feature/site-host-routing`, PR innocent98/luran-sites#5):** a repeatable evidence runner and the committed output for gate G2.

## Why
G2 asks for proof, not claims: axe on every showcase, keyboard walk, reduced motion verified live, screenshots of every family at three widths, Lighthouse mobile against 90 / 95 / 95, and a grep showing no raw-HTML sink and no unguarded URL.

## How to re-run
```bash
npm run build && LURAN_LOCAL_VERIFY=1 SITES_DOMAIN=localhost SITES_INSECURE_ORIGIN=1 npx next start -p 3120   # disk mode
npx tsx scripts/g2-evidence.ts --port 3120 --sites danfo-strength,adebayo-fashion,mama-nkechi-kitchen,glow-salon --out docs/evidence/g2 --shots
bash scripts/safety-proof.sh > docs/evidence/g2/safety-grep.txt
npx lighthouse@12 http://<site>.localhost:3120/ --form-factor=mobile --only-categories=performance,accessibility,seo   # not a repo dependency
```
`scripts/g2-evidence.ts` uses `playwright-core` + `axe-core` (devDependencies) and the system Chrome. For every page at 375 / 768 / 1280 it walks the page so lazy images load, waits for entrance animations to finish (mid-animation colours gave false contrast failures), then runs axe (tags wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa, best-practice), checks horizontal overflow, records console errors / warnings, and optionally takes a full-page JPEG. Per site it tabs through the page (every stop must show a focus ring; the skip link must be first) and renders under `prefers-reduced-motion` listing elements that still animate.

## Evidence (all in `docs/evidence/g2/`)
| File | Content |
|---|---|
| `a11y-showcases.json` | axe results, keyboard walk, reduced-motion, overflow, console, for 12 sites (4 showcases, 4 blueprint-generated sites, 4 variant matrices): 99 page x width runs |
| `screens/` | full-page JPEGs (1000 px wide, quality 58) of the four showcases and four generated sites at 375 / 768 / 1280; variant matrices are covered by axe only |
| `lighthouse.md` | Lighthouse 12 mobile scores and metrics, one run per site |
| `safety-grep.txt` | output of `scripts/safety-proof.sh` |
| `routing-verification.txt` | 29 live checks of host routing, status pages, ISR and the preview-token matrix |

## Results (honest)
- axe: **0 violations** in the final run across 99 page x width runs; keyboard: 0 stops without a focus ring, skip link first on all sites; reduced motion: 0 offenders; no horizontal overflow; 0 console errors.
- Real findings fixed on the way (not just measured): muted text on recoloured cards (51 cells), duplicate "Group" landmarks, pages without an `<h1>`, smooth scroll under reduced motion, Slate header at 82% opacity over a tinted section (3.9:1, now 96%), redundant alt text on gallery items, a preload that fetched an unused image.
- One **intermittent** `target-size` finding appeared twice on a generated site whose images are remote stock photos (layout still shifting when axe ran); it did not reproduce in isolation, and the runner now waits 600 ms after lazy images finish. Treated as a measurement artefact, not proven.
- Lighthouse: see `lighthouse.md`. Final run: performance 90-96 on all five sites measured, accessibility 100, SEO 100, best practices 100. The generated blueprint site uses remote picsum.photos images and varied 78-90 across six runs, so it is borderline; the four showcases use local assets and were stable.

## Follow-ups
- Lighthouse in CI against the showcase hosts (needs a built renderer in the workflow).
- Real photography would change the picture (LCP is the hero image on every site).
