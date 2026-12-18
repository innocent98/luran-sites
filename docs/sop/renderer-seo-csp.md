# SOP: SEO suite, tenant CSP, performance

**What shipped (2026-12-18, M2 slice 4, branch `feature/site-host-routing`, PR innocent98/luran-sites#5):** canonical + Open Graph + Twitter metadata, a generated OG image, `sitemap.xml`, `robots.txt`, JSON-LD (LocalBusiness and Product), a strict Content-Security-Policy on tenant pages, and the performance fixes behind Lighthouse mobile 92-95 on four of five showcases.

## Why
Tenant sites must be findable and shareable out of the box, and a multi-tenant renderer that serves attacker-influenced specs needs a CSP as a second wall behind the spec validator.

## How
| Piece | Where | Behaviour |
|---|---|---|
| Metadata | `pageMetadata` in `src/app/tenant.tsx`, `generateViewport` in the `/t` page | `metadataBase` = tenant primary host (https in production); canonical per page; OG `website` with locale from `meta.locale`; Twitter `summary_large_image`; `themeColor` = palette background; `robots: index, follow` |
| OG image | `src/app/t/[host]/og.png/route.tsx` | 1200x630 `ImageResponse` from the site's palette, name, tagline, host. Inter Bold (326 KB TTF beside the route; Yoruba ọ ẹ ṣ tone marks and ₦ verified in a rendered card). No remote fetches, so no SSRF and no cost per request. Statically cached, `revalidate` 3600 |
| Sitemap / robots | `sitemap.xml/route.ts`, `robots.txt/route.ts` | all pages at their canonical URL, `lastmod` = `publishedAt` (new field in `Resolved`); robots allows all and points at the sitemap. Same ISR lifetime and tag as the pages, so a publish purges them. Unpublished / suspended hosts never reach these (the proxy answers first) |
| JSON-LD | `src/app/seo.ts`, `src/app/json-ld.tsx` | `LocalBusiness` on every page (address, phone, email, `sameAs` https socials, `openingHoursSpecification` only from structured bound hours); `Product` + `Offer` per priced `product_grid` item using the **live** price and availability. `safeJson` writes every `<` as `\u003c`, and the script body is a text child (no `dangerouslySetInnerHTML`) |
| CSP | `tenantCsp()` in `src/api/security-headers.ts` | production only; `default-src 'self'`, scripts/connect/frames limited to the Luran widget origins (`LURAN_WIDGET_ORIGINS`, https only, default cdn/api/chat.luranai.com), `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`, `upgrade-insecure-requests` |
| Performance | `font-assets.tsx`, `page.tsx`, `ui.tsx` | font `@font-face` CSS (under 2 KB per family) inlined instead of a render-blocking request; hero image preloaded with the exact srcset/sizes the `<img>` uses; `fetchpriority="high"` on eager images |

## Decisions and honest limits
- **`script-src` keeps `'unsafe-inline'`.** Next streams its flight data as inline scripts and ISR pages are built once, so a per-request nonce is impossible; nonce-only CSP would mean dynamic rendering and giving up ISR (the whole cost model). Compensating controls: no raw-HTML sink anywhere in `src` (grep proof in `docs/evidence/g2/safety-grep.txt`), every URL passes `url-guard.ts`, every spec is validated, JSON-LD is escaped. Revisit with Next's experimental SRI if it matures.
- `img-src` allows any https image because tenants link their own image hosts; everything else is first-party or the widget.
- **Preload mismatch.** An early version preloaded the hero with `sizes=50vw` while the `<img>` used 100vw: Chrome fetched an image it never used. The preload now mirrors the `<img>` exactly.
- Rejected: `next/font` (see `renderer-fonts.md`), an image proxy (SSRF surface), a map embed (third-party frame).

## Verification
- `npx tsx --test src/app/seo.test.ts src/api/security-headers.test.ts`: 8 pass (escaping, live price/availability, hours only when structured, hostile image URLs rejected, widget origin parsing is https-only).
- Live on a production build: `/sitemap.xml`, `/robots.txt`, `/og.png` (200, `image/png`, 36 KB, palette and name correct), CSP header present, **0 console errors or warnings across 33 pages x 3 widths** (g2 runner records them; network failures to external stock-photo hosts are excluded and listed separately).
- Lighthouse numbers: `docs/evidence/g2/lighthouse.md`.

## Operate
Env: `LURAN_WIDGET_ORIGINS` (space-separated https origins), `SITES_INSECURE_ORIGIN=1` (local http runs: drops `upgrade-insecure-requests`). To loosen the CSP for a new third party, add the origin to the env, not to the code.

## Follow-ups
- A shared cache handler before running more than one instance (ISR lives on local disk).
- Report-only CSP endpoint to catch violations from real tenants before tightening.
