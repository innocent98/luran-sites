# SOP: renderer host routing, ISR, status pages, data binding, preview trust

**What shipped (2026-12-18, M2 slice 2):** the renderer now resolves tenants from the Luran public API (`docs/public-api.md`) instead of disk, caches pages with ISR, purges on demand, answers unpublished/suspended/unknown hosts with real status codes, binds live tenant data into blocks, and only honours `?preview=1` with a signed token. Disk mode (`sites/*.json`) remains for the editor harness and the QA CLI. Branch `feature/site-host-routing`.

## Why
Production tenants live in the backend, on arbitrary hosts (subdomains and custom domains); the spike read files by subdomain. Prices, availability, reviews and hours change without a republish, so pages must be cached but purgeable, and a suspension must take effect at once. Unsigned `?preview=1` was an open dynamic route that bypassed the cache and could be framed by anyone (found by the security review).

## How
| Piece | Decision | Rejected |
|---|---|---|
| Front door | `src/proxy.ts`: renderer hosts pass through; tenant hosts get a gate then a rewrite to `/t/<host>/...` (ISR) or `/p/<host>/...` (preview). Internal prefixes are unreachable from outside | route reading `headers()` (forces dynamic rendering, no ISR) |
| Status pages | the proxy answers 404 / 410 / 503 itself with self-contained HTML (`src/api/status-html.ts`) | rendering them from the page: an ISR page cannot set 410/503 |
| Gate cache | in-memory per host, 15 s TTL, last good copy kept 24 h when the API fails; shared via `globalThis` so `/api/revalidate` clears it | calling the API on every request |
| ISR | `/t/[host]/[[...path]]` has `revalidate = 60`; the by-host fetch is tagged `host:<host>`; `POST /api/revalidate` (Bearer secret, constant-time) resolves `site:`/`bound:` tags to hosts through the API and calls `revalidateTag(host:h, {expire:0})` so a suspension never serves stale HTML | `cacheComponents` (broke real 404s in the spike) |
| Source switch | `SITES_SOURCE` (`api`\|`disk`; default `api` when `LURAN_API_BASE` is set). The mock API (`src/api/mock-server.ts`) serves the doc exactly | code branches per environment |
| Binding | `src/blocks/lib/bound.ts`: contact/hours merged over the spec with the same validation as the spec (bad values ignored), `product_grid` items with `offeringId` take live name/price/image/availability (unavailable = "Sold out", never dropped), `testimonials.liveReviews` shows approved reviews newest first with the aggregate, "Open now" computed in the browser in the business timezone (cached HTML cannot know the time) | binding in the page layer (blocks would not see it) |
| Preview | EdDSA JWT (`src/api/preview-token.ts`), public key only in the renderer, kid rotation; valid `pt` becomes an httpOnly Secure SameSite=None Partitioned cookie and a 303 to the clean URL; preview responses are `private, no-store`, `noindex`, `frame-ancestors <PREVIEW_FRAME_ANCESTORS>` (unset in production = `'none'`); tenant responses are `frame-ancestors 'none'`; suspended sites never preview; invalid tokens are ignored, not errors | accepting unsigned `?preview=1`; tokens in the URL after first use |

## What's involved
- `src/proxy.ts`, `src/api/{schema,client,config,host,status-html,security-headers,preview-token,mock-server}.ts`
- `src/app/t/[host]/[[...path]]/page.tsx` (ISR), `src/app/p/[host]/[[...path]]/page.tsx` (preview), `src/app/api/revalidate/route.ts`, `src/app/tenant.tsx`; `src/app/[[...path]]/page.tsx` is now the renderer-host landing only
- `src/blocks/lib/bound.ts`, `src/blocks/client/open-now.tsx`, product-grid/testimonials/contact/footer, `SiteRenderer` takes `bound`
- Contract (additive, `schema_version` stays 1): `testimonials.liveReviews?: boolean`; `ProductItem.offeringId` already existed. Schemas regenerated, plus `schema/public-api-*.schema.json`
- Env: `LURAN_API_BASE`, `RENDERER_KEY`, `REVALIDATE_SECRET`, `SITES_DOMAIN`, `RENDERER_HOSTS`, `PREVIEW_PUBLIC_KEY(S)`, `PREVIEW_FRAME_ANCESTORS`, `SITES_SOURCE`, `LURAN_ALLOW_DEMO_WIDGET`. Production no longer falls back to the demo widget credentials.
- Fixtures: `fixtures/bound/*.json` (live data for three showcases), `fixtures/mock-sites/*` (scenario sites)

## Verification
`docs/evidence/g2/routing-verification.txt`: 29 live checks against a production build (`scripts/verify-routing.ts`): ISR MISS then HIT with `s-maxage=60`, real 404/410/503, 308 to primary host, purge by tag makes a suspension visible on the next request, API outage keeps serving the last good copy, preview token matrix (expired, other site, garbage, forged header, valid, unpublished draft, suspended). Unit tests: `src/api/*.test.ts`, `src/blocks/lib/bound.test.ts`. Bound rendering checked in the built page (mama-nkechi: live price 4,800 instead of 4,500, suya "Sold out", live reviews).

## Operate / roll back
Start: `npx tsx scripts/mock-api.ts` then the renderer with the env above. Roll back by reverting the branch; disk mode is unchanged.

## Follow-ups
- Multiple renderer instances: the gate cache and Next's data cache are per instance. Needs a shared cache handler (Redis) before scaling out; `/api/revalidate` must be called on every instance (or use a shared handler).
- Forms (`/_luran/forms/[key]`) and the form block: contract revision 2.
- CSP beyond `frame-ancestors` (script/style/img sources) and nonces: next slice.
