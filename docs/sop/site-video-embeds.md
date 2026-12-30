# SOP: video embeds on bundle sites (renderer half)

**Date:** 2026-12-30 · **Branch:** `feature/site-video` → `main` · **Main SOP** (what the builder writes, decisions, the owner's rules): `docs/sop/site-video-embeds.md` in `luranai-api` · **Dashboard:** `feature/site-video` → `staging`

## What shipped
The published and preview page policy now allows the Vimeo player: `frame-src` gains `https://player.vimeo.com/video/` (`src/api/security-headers.ts`, `tenantCsp`). YouTube (`www.youtube-nocookie.com`) and Google Maps were already there. Nothing else changed: no video is hosted, uploaded or played directly (`media` still has no `default-src` allowance).

## Decisions
- Vimeo is allowed by path (`/video/`), not the whole host.
- The preview keeps `Referrer-Policy: no-referrer` (the preview address carries a token). The player iframe sets its own `referrerpolicy="strict-origin-when-cross-origin"`, written by the API, so only the site's origin is sent to the player. Without it YouTube shows "Error 153" in the preview.

## Verification
- `src/api/security-headers.test.ts` (failed first, then 10/10), lint, type-check.
- A local run with the real policy headers and real players (2026-12-30): YouTube and Vimeo played on the published page; in a copy of the dashboard's frame YouTube played, and Vimeo played once that frame passed `encrypted-media` (the dashboard PR). No `frame-src` violation.
- The publish check (`runQa`) on a page with three players and one "Watch video" button: not blocked. Warnings: `QA_PERF_TRANSFER` (1.7 MB against a 1.5 MB budget) and `QA_REQUEST_FAILED` (a Vimeo anti-bot request).

## Deploy and roll back
Merge, then deploy the renderer image by hand. Safe to deploy before the API: nothing writes a Vimeo frame until the API change. To roll back, redeploy the previous image; YouTube keeps working, Vimeo players would be blank.

## Follow-ups
The publish check counts what a video player downloads against the page, so a site with videos gets the two warnings above.
