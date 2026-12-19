# SOP: renderer-signed `startedAt` for form posts

**What shipped (2026-12-19, branch `feature/form-signed-started-at`):** the form's start time is now fetched from the renderer, which signs it (HMAC), and forwarded unchanged to the API, which checks it. API half: `innocent98/luranai-api`, branch `feature/form-signed-started-at` (SOP `docs/sop/site_builder_form_signed_started_at.md` there).

## What it is, and what it is not
A signed `startedAt` proves "this form was shown at least N seconds ago, on this site, not more than 2 hours ago". **It is not one-use and not tied to a visitor:** any client can call `/start` once and reuse the value for every submit until it expires (2 h). So it is a speed bump for bots that never load the page or that post at once, not replay protection. The real defence against volume stays the API's rate limits (5 a minute and 30 a day per visitor, 200 a day per form, the per-visitor share of a form's day). Binding the value to the visitor's address was considered and **not done**: the address seen at `/start` and at submit can legitimately differ (a phone moving from Wi-Fi to mobile data, a dual-stack browser choosing IPv4 for one request and IPv6 for the next), which would silently drop real messages.

## Why
`startedAt` used to be an ISO time the browser made up at mount, so a bot could omit it or backdate it and the API's "too fast" rule never fired. Pages are ISR (built once), so the server cannot sign a per-visitor time into the HTML.

## How
| Part | What it does |
|---|---|
| `GET /_luran/forms/<key>/start` (`src/app/f/[host]/[key]/start/route.ts`) | Same-origin only (`403` otherwise); `503` with `Retry-After: 60` if there is no renderer key or the renderer is in disk mode; `404` unless the site is published; answers `{ "startedAt": "<epoch>.<22 chars>" }` with `cache-control: no-store` |
| `src/api/started-at.ts` `signStartedAt` | HMAC-SHA256 of `siteId\nformKey\nepoch`, 128 bits, base64url. Key = `HMAC(RENDERER_KEY, "luran-form-started-at-v1")`. No new secret |
| `src/proxy.ts` | Routes `/_luran/forms/<key>/start` (GET only: `405` otherwise, `404` for an unpublished host) next to the existing submit route |
| `src/blocks/client/lead-form.tsx` + `src/blocks/lib/started.ts` | The form fetches the time on mount (not in the editor preview), waits until at least 3 s have passed since it was fetched (the API needs 2 s, and both ends count whole seconds, so 3 s keeps a full second of margin), refreshes it after 1 h (the API refuses a value older than 2 h), and re-mints after a successful send. If the fetch fails it shows a generic error and **never sends an unsigned submit** |
| `src/api/mock-server.ts` | Mirrors the API's verdict rules (`MOCK_STARTED_AT=enforce`) so tests and the smoke run can exercise both modes |
| `deploy/smoke-staging.sh` | New section C2 (start route 200, signed shape, `no-store`, cross-site 403, a signed post after a 3 s wait is accepted) |

The Python and JavaScript signers share a pinned known-answer vector (`1766142000.qtktMoqTr1D4lgbBTdy-Ly`), tested on both sides.

## Fix found on the way: the smoke script's `$?` bug
Checks in 19 places were written as `check "…(got $(code x))" $?`. The command substitution runs first, so `$?` was always 0 and those checks could never fail. They now capture `rc=$?` before the `check` call. **Consequence:** a staging run may now report failures that were previously hidden; read them, do not assume the script is wrong.

## Verification
* `tsx --test` on `proxy.test.ts`, `started.test.ts`, `forms.test.ts`, `started-at.test.ts`: pass. eslint and tsc clean.
* Smoke script against a local production build, the mock API (enforce mode) and a fake edge: 19 passed, 0 failed, 1 skipped (the edge-IP check, which needs the VPS).
* Live against the real API (both modes) and the real renderer build: the renderer's own signed time was accepted by the API after 3 s and dropped when sent at once. Captures are in the API repo, `docs/fe-integration-captures/site-builder-form-started-at/`.
* **Not run:** a real browser running the form (no published site had a `form` section); staging; the 1 h refresh live.
* **Smoke limits:** the API answers `202` for a dropped entry too, so the smoke script cannot prove an entry was stored. Storage was proved by reading the owner's inbox in the API-side captures.

## Operate / roll back
**Before the API flips to `enforce`:** someone must watch the API log for `form startedAt invalid` warnings in `monitor` mode. A renderer and API holding different keys, or a site still on an old renderer image, produce `invalid` or `unsigned` values, and in `enforce` those entries are silently dropped with a normal 202. Flip only when the warnings have stayed at zero for real submissions. The default stays `monitor`.

Deploy order: **API first** (default `monitor`), then this renderer image, then the API's `SITE_FORM_STARTED_AT_MODE=enforce`. An old renderer image keeps working against the new API in `monitor`; the new image against an old API also works (the old API ignores the signed value). Roll back by reverting the image tag; nothing else changes. The renderer needs `RENDERER_KEY` set to the same value as one of the API's `SITE_RENDERER_KEYS`, as it already does for submits.

## Follow-ups
* Run a published form in a real browser on staging once a site has a `form` section.
* Send the visitor a visible message if `/start` is unreachable for long (today a generic error).
