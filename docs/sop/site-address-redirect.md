# Old site addresses redirect (renderer side of the address rename)

**What shipped.** The renderer's `308` to a site's primary host is now answered with `Cache-Control: public, max-age=60` (it had no cache header). Branch `feature/site-address-redirect`. Backend counterpart: `feature/site-address-rename` in luranai-api, SOP `docs/sop/site-builder-address-rename.md` there.

**Why.** An owner can now rename a published site's address at any time. The backend keeps the old address as an alias for a while: `GET /public/sites/by-host?host=<old>` answers with the site's own body, `host` = the old address, `primaryHost` = the current one. The renderer already redirects whenever `primaryHost` differs from `host` (the custom-domain case), so no new routing was needed. The one gap: a bare `308` is remembered by browsers for good. If the owner renames an address back (old -> new, then new -> old), a visitor whose browser remembered "old -> new" would loop between the two. One minute of caching keeps shared links cheap and a rename reversible.

**How.** `src/proxy.ts` sets the header on the redirect; nothing else changed in routing. The redirect keeps the path and the query, and `308` keeps the method (a form post to the old address is forwarded as a post). Previews (`?preview=1`) are still served in place, never redirected. Only `state: "published"` redirects; an unpublished or suspended site shows its normal page on the old address.

**Files.** `src/proxy.ts` (the redirect), `src/proxy-primary.test.ts` (header and method tests), `docs/public-api.md` (section 1 `primaryHost`, `hosts`). No schema or corpus change (nothing to regenerate).

**Verification.** `npx tsx --test src/proxy-primary.test.ts src/proxy.test.ts src/proxy-bundle.test.ts src/proxy-checkout.test.ts` (43 pass), `npm run lint`, `npm run typecheck`. Live against the backend branch (local run, main renderer build without this header): old address -> `308` with the same path and query; new address `200`; a released or unknown address `404`; after a rename the new host answered a cached `404` until the purge `POST /api/revalidate` with `host:<old>`, `host:<new>`, `site:<id>`, after which the new host served and the old one redirected. Captures: backend `docs/fe-integration-captures/site-address-rename/renderer-redirect-and-purge.json`. The new header itself is covered by the unit test only (it was not in the build used for the live run).

**Operate / roll back.** Deploy the renderer image after merge: `bash scripts/deploy_renderer_staging.sh ghcr.io/innocent98/luran-sites:sha-<7 chars of main after merge>`. Revert the one-line header to roll back; the backend works with or without it.

**Follow-ups.** None blocking. A redirect for an unpublished-after-published site's old address (it shows "not live" today, same as its new address).
