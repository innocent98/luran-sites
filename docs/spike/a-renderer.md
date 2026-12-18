# Stream A: renderer, blocks, widget (spike notes)

## Run it
```bash
npm run dev            # next dev -p 3100
```
Open `http://adebayo-fashion.localhost:3100`, `http://mama-nkechi-kitchen.localhost:3100`, `http://glow-salon.localhost:3100` (any `*.localhost` resolves to loopback in Chrome/Firefox; Safari may need /etc/hosts). `http://localhost:3100` lists the sites on disk. Specs live in `sites/<slug>.json`, are zod-validated on every load (1 s mtime cache). Unknown host: real 404 page. Unknown page: real 404. Invalid spec: friendly 200 "needs a quick fix" page with plain-language issues, no stack trace.

Unit tests (URL guard + action resolver only): `npx tsx --test src/blocks/lib/*.test.ts` (16 pass).

## Architecture
- `src/app/[[...path]]/page.tsx` reads the Host header, `slugFromHost()` (env `SITES_DOMAIN`, default `localhost`), loads the spec, renders `SiteRenderer`. `SiteRenderer` is a pure component with no hooks (the server page and the client `PreviewBridge` share it). Client leaves: `ChatButton`, `LuranWidget`, `PreviewBridge`.
- `src/theme/tokens.ts` turns `spec.theme` into CSS variables (`--c-*`, `--font-*`, `--r-*`, per-tone `--t-<tone>-*`) with AA-aware colour maths (muted text, accent text and buttons are pushed to >= 4.5:1 against the tone's background). `data-style/motion/density/buttons/radius` on `.lsite` drive `base.css` (knobs, header, footer), `blocks.css` (neutral structure) and `families.css` (four art directions). All CSS is scoped under `.lsite`.
- Family selectors out-rank the neutral rules, so every family's mobile reset must come after its own desktop rules (see the three "last in file" blocks at the end of `families.css`). This bit us once: hero stayed two-column at 360 px.
- Six font pairings via `next/font/google`; lucide icons plus own social glyphs; CSS-only motion (`prefers-reduced-motion` and `theme.motion` respected); CSS-only mobile menu; FAQ is `<details name>`.
- Safety: no `dangerouslySetInnerHTML`; every href/src re-checked by `url-guard.ts` with the schema's allowlist plus control-char/backslash rejection; external https links get `target=_blank rel="noopener noreferrer"`; unhonourable actions render nothing (no dead buttons).

## Style families (honest assessment)
- **atelier**: editorial. Instrument Serif at huge size, italic sentence-case eyebrows with a hairline, hairline rules, brass offset frame on the hero image, unframed tall crops. Quietest and the most "studio-made"; works best with generous images.
- **pulse**: poster. Archivo 900 uppercase at 116 % width, 3 px ink borders, hard shadows, sticker eyebrows, "slam" hero. Loudest; has NO showcase site (only seen in the comparison render and the 1280 comparison screenshot). Long headings in narrow columns needed a size cap (fixed for `feature_list` list); other split blocks (about, contact) have not been checked with very long words.
- **bloom**: soft. Fredoka, 26 px+ radii, blob-masked hero image, pill header, springy hovers. Friendliest; the stat tiles in `about` have uneven baselines (cosmetic, not fixed).
- **slate**: precise. Mono labels, hairlines, blueprint-grid hero, specimen-mounted images, dark-capable. Strongest on dark palettes; the lash illustration is faint.

## Showcases (all content fictional: fake phones `23481000000xx`, `.example` emails, invented stats and reviews)
| Site | Family | Pages | Notes |
|---|---|---|---|
| adebayo-fashion | atelier | `/`, `/shop`, `/bespoke` | Strongest. Garment flats drawn as SVG; hero is a cloth stack with a tape. |
| mama-nkechi-kitchen | bloom | `/`, `/menu` | Charming flat-illustration food art; the illustrations are stylised, not photos. |
| glow-salon | slate (dark) | `/`, `/services` | Moody and cohesive; abstract art (braids, flow orb) rather than faces. |

**Deviation from the brief:** the plan suggested picsum.photos placeholders. I rendered a contact sheet and picsum returned random landscapes and desks (no clothes, food or beauty), which made the sites look broken. Replaced with deterministic generated SVG art in `public/assets/<slug>/` (generators: `scripts/gen-showcase-art-*.py`). Real photography would beat this; the generator (stream B) should use real or stock imagery.

## Luran widget
- `LuranWidget` injects the script (`https://cdn.luranai.com/widget/v1/widget.js` by default, HTTP 200 when checked; `NEXT_PUBLIC_LURAN_WIDGET_SRC=/luran-widget.js` uses the local build copied from `luran-widget/dist`) and calls `Luran.init({ tenantId, apiKey })` from `spec.chat`, with env fallback `NEXT_PUBLIC_LURAN_DEMO_TENANT_ID` / `..._DEMO_PUBLIC_KEY`. Optional `NEXT_PUBLIC_LURAN_ENV`, `..._API_BASE`, `..._CHAT_APP_URL`. Never injected in preview mode or when `chat.enabled` is false.
- **What was proven (against a local mock of `GET /api/v1/widget/public/config/<tenantId>`, throwaway script, not committed):** script loaded, `Luran.init` ran, config request carried `X-API-Key: pk_live_...`, the launcher button and greeting bubble rendered, a `chat` action button opened the widget (`Luran.isOpen() === true`) and the iframe pointed at `chat.luranai.com/widget?...`.
- **What was NOT proven:** an actual answer. The chat iframe showed "Unable to Load Chat / Failed to load chat configuration", because the mock tenant does not exist on the real Luran chat app. Answering needs a real tenant UUID plus a `pk_live_` public key against a running Luran backend (and `chat.enabled` on the spec).
- Failure path proven: with the config API unreachable, no launcher appears and the `chat` button falls back to `window.open(https://wa.me/<number>)`.
- **Limitation:** the widget exposes `init/open/close/toggle/destroy/isOpen/isInitialized`, no way to seed a first message. The `chat` action's `prompt` is passed to our wrapper but is NOT delivered by the current widget build. Needs a widget change (not made; luran-widget untouched).

## Preview bridge (`?preview=1`, protocol documented at the top of `src/app/preview-bridge.tsx`)
Proven live from a cross-origin parent page (127.0.0.1 -> glow-salon.localhost): `luran:ready` (with section list) on load and after in-iframe navigation; hover outline with `type · id` label; click posts `luran:select {sectionId, sectionType, pageSlug}` and the click is swallowed; `luran:spec` valid -> applied (`luran:spec-applied` with `rev` echoed); invalid -> `luran:spec-error` with `[{path: "theme.palette.primary", message}]` and the old spec stays; `luran:highlight` scrolls/flashes; unknown section ids are ignored. Note: in dev, `luran:ready` arrives twice per load (React strict-mode double effect); editors should treat it idempotently.
Trust model: accepts only `event.source === window.parent`; optional `NEXT_PUBLIC_PREVIEW_PARENT_ORIGIN` pins the origin; replies target the ancestor/referrer origin. Before production: signed preview token for `?preview=1` and `Content-Security-Policy: frame-ancestors <editor-origin>` on preview responses and `'none'` elsewhere.

## Verification evidence
- 360 px and 1280 px viewed for all three sites (in-app browser plus headless Chrome renders in `docs/spike/screenshots/a-*`). Mobile PNGs are an iframe rendered at a true 360 px width.
- Overflow check at 360: `scrollWidth == 360` on all three (only the intentional horizontal gallery strip scrolls inside its container).
- Contrast audit (script over every text element, effective background resolved through ancestors): 0 failures in ~660 text elements across 7 pages after raising accent text to 4.5:1. Rough check only (no images/gradient backgrounds resolved; hero text over the full-bleed variant was not exercised).
- Not verified: hero `fullbleed`, `gallery grid`, `product_grid compact`, `testimonials wall` under every family, and reduced-motion in a live browser (CSS reviewed, not toggled).

## Gotchas for the team
- Next 16: `headers()`/`params` are Promises; middleware is `proxy.ts` (unused). Folders starting with `_` are private, so the editor lives at `src/app/%5F%5Feditor`.
- `cacheComponents`/`partialPrefetching` were removed from `next.config.ts`: they forced Suspense around `headers()` and broke real 404 status codes.
- `eslint` ignores `public/**` (minified widget). A lint error in `.ed-run/next.config.ts` belongs to stream C's scratch copy.
- The Next dev indicator ("N") appears in dev screenshots only.

## Follow-ups
Pulse showcase; real photography; widget first-prompt API; signed preview tokens + frame-ancestors; fix bloom `about` stat baselines; reduced-motion and remaining variant sweep.
