# Stock photo credit on the picture, not in the footer

**What shipped.** The renderer no longer prints the page-wide credit line ("Photos: A on Unsplash, B on Unsplash, ...") after `</main>`. Each Unsplash picture now carries its own small "Photo by <photographer> on Unsplash" label on the picture. Branch `fix/photo-credit-on-image` (renderer PR to `main`). Backend counterpart: docs-only (`docs/photo-credit-on-image`), no data change.

**Why.** The owner did not want the photographer list in the footer of the homepage. Unsplash's API terms still require the photographer and Unsplash, each linked (with `utm_source` and `utm_medium=referral`), somewhere tied to the photo, so the credit moved onto the photo.

**How.**
| Decision | Detail |
|---|---|
| Data | Unchanged. The by-host `photoCredits` already lists the slots of each photographer, so the renderer looks a slot up in the Unsplash entries. No schema, corpus or API change; an old bundle with only site-level `photoCredits` works. |
| Where | `fillSlots` (`src/bundle/assemble.ts`) writes `<span data-luran-credit>` right after each `<img data-slot>` whose slot has an Unsplash credit **and** whose `src` is an `images.unsplash.com` address. Uploads, AI pictures, Pixabay and fallback art get nothing. |
| No layout impact | The label is `position:absolute` and pinned to the picture's bottom-right corner with CSS anchor positioning (the image gets `anchor-name:--lp-<section>-<n>`, the label `position-anchor`). Absolute children take no room in block, flex or grid layouts. Rejected: a wrapper element (changes `object-fit`/percentage heights and flex/grid items), a script that measures images (needs JS for a legal credit), a caption under the picture (layout change). |
| Show and hide | `opacity:0`, not `display:none`, so keyboards and screen readers still reach the links. Visible when the label's parent is hovered (also covers a picture under an overlay; touch keeps `:hover` after a tap), when a link inside has focus, or when the label is hovered. Reduced motion drops the fade. |
| Nesting | If the picture is inside `<a>`, `<button>` or `<picture>` the label goes after the closing tag (a link in a link is invalid HTML). |
| Several uses | One label per `<img>`; nothing aggregated. |
| CSS | `CREDIT_CSS`, a `<style data-luran-credit-css>` in the head only on a page that has a label. The bundle CSP already allows inline styles (`style-src 'unsafe-inline'`). |
| Preview | The dashboard iframe renders through the same `assembleDocument`, so it shows the same label. |

**Known limits.** A browser without CSS anchor positioning (Chrome before 125; Safari and Firefox added it later, check caniuse before relying on a given version) ignores the corner pinning: the label stays out of the layout and hover-only but sits where it falls in the flow. The label is parked on the picture's corner, so on a picture taller than the screen it is seen after scrolling to the bottom. It can sit over a button in that corner while shown.

**Files.** `src/bundle/assemble.ts` (`unsplashCredits`, `creditLabel`, `CREDIT_CSS`, `fillSlots`; `creditLine` and its call removed), `src/bundle/assemble.test.ts`, `src/bundle/credit-label.test.ts` (Chromium), `docs/public-api.md`, `docs/evidence/photo-credit/`.

**Verification.** `npx tsx --test src/bundle/assemble.test.ts src/bundle/serve.test.ts src/api/api.test.ts` and `npx tsx --test src/bundle/credit-label.test.ts` pass; `npm run lint`, `npm run typecheck`. Real render of the store-fashion corpus site with an Unsplash picture (`docs/evidence/photo-credit/`): `home.html` has no `Photos:` and no `data-luran-photo-credits`, one label after the hero image; screenshots at rest and hovered; Chromium test proves hidden at rest, shown on hover and focus, inside the picture's box, bottom-right, utm links, zero layout change and no CSP violation. Not run on a real Unsplash image or a phone.

**Operate / roll back.** Deploy the renderer image after merge (`bash scripts/deploy_renderer_staging.sh ghcr.io/innocent98/luran-sites:sha-<7 chars of main after merge>` from the API repo). Pages are ISR-cached: purge or wait for revalidation to see it on an existing site. Revert the PR to bring the footer line back.

**Follow-ups.** A dashboard/builder surface for the credit is separate (the dashboard shows its own credit next to a stock photo).
