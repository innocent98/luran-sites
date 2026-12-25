# No photo credit shown to site visitors

**What shipped.** The renderer shows no stock photo credit anywhere: the page-wide "Photos: A on Unsplash, B on Unsplash" footer line is gone and nothing replaces it (no label on the picture, nothing on hover). Renderer PR [#36](https://github.com/innocent98/luran-sites/pull/36), branch `fix/photo-credit-on-image`. Backend counterpart (luranai-api #338): Pixabay becomes the first stock source and Unsplash is switched off by default.

**Why.** The owner saw the footer line on a staging homepage and does not want photo credits shown to visitors. Pixabay's licence needs no attribution for a photo we host ourselves; Unsplash's API terms require a visible photographer and Unsplash credit, so Unsplash may not be used uncredited and is off.

**History inside the PR.** The first commit (`a8c5cac`) moved the credit onto the picture as a hover/focus label (CSS anchor positioning, out of the layout, Unsplash only). The owner then decided against any visitor-facing credit, and the second commit removed it. The label code is recoverable from `a8c5cac` if Unsplash is ever switched on: that flag REQUIRES a visible credit again.

**How.** `creditLine` and its call in `bodyOf` are removed (`src/bundle/assemble.ts`). `parsePhotoCredits` and `AssembleCtx.photoCredits` stay as an accepted, validated, ignored input, so an API that still sends `photoCredits` (the backend does, `public.photo_credits`) and old bundles that carry it render normally and never crash. The by-host schema (`schema/public-api-by-host.schema.json`) and the bundle corpus are unchanged, so nothing to re-sync into the backend. The dashboard preview renders through the same `assembleDocument`, so it matches.

**Files.** `src/bundle/assemble.ts`, `src/bundle/assemble.test.ts`, `src/bundle/no-photo-credit.test.ts` (Chromium), `docs/public-api.md`, `docs/evidence/photo-credit/`.

**Verification.** `npx tsx --test src/bundle/assemble.test.ts src/bundle/serve.test.ts src/api/api.test.ts src/bundle/csp.test.ts src/bundle/no-photo-credit.test.ts` pass; `npm run lint`, `npm run typecheck`. Unit: a page rendered with Unsplash, Pixabay, both or no credits is byte for byte the same and has no credit text or links. Chromium under the pinned CSP: served HTML identical with and without credits, no credit text, no unsplash/pixabay link, nothing on hover, no CSP violation. Real render evidence in `docs/evidence/photo-credit/` (`home.html`, hovered hero, footer).

**Operate / roll back.** Deploy the renderer image after merge (`bash scripts/deploy_renderer_staging.sh ghcr.io/innocent98/luran-sites:sha-<7 chars of main after merge>` from the API repo). Pages are ISR-cached: purge or wait for revalidation to see it on an existing site. Revert the PR to bring the footer line back.

**Follow-ups.** Sites already hotlinking Unsplash photos now show them uncredited (see the backend SOP's decision item). Backend must have `PIXABAY_API_KEY` set for any new stock photo.
