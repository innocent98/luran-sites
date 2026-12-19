# SOP: visitor forms and "Report this site"

**What shipped (2026-12-19, branch `feature/renderer-forms-report`):** a `form` section that renders an owner-defined Luran form from `bound.collections`, the submission path `POST /_luran/forms/{key}` (renderer handler, proxy rewrite) to the public API's collection-entries endpoint, and a footer "Report this site" link. Contract text: `docs/public-api.md` section 4 ("Renderer side", "Report this site"). Backend counterpart: luranai-api PR #285.

## Why
Owners need enquiry, quote, booking and order forms on their sites, and the visitor's words must reach their inbox without exposing the API key, trusting a browser-supplied IP, or storing a duplicate when a phone retries. Every public site also needs an abuse path for visitors.

## How (decisions)
| Decision | Why |
|---|---|
| New additive section type `form` naming a form by `collection` key; fields come live from `bound` | Editing a form (a field, the button text) needs no publish and no AI edit. Unknown or archived key renders nothing, so a deleted form cannot leave a broken block. Needs a contract re-sync on the BE side before the generator may emit it (the BE validator is strict) |
| Submission handler is the trust boundary (`src/app/f/[host]/[key]/route.ts`) | The browser never sees the renderer key; the IP is read only from the single header named by `RENDERER_CLIENT_IP_HEADER` and must be one valid IP; only the five documented keys are forwarded; upstream answers are mapped to documented shapes (`mapUpstream`), anything else becomes a generic 502 |
| Same-origin check (`Sec-Fetch-Site` / `Origin`), JSON only, 16 KiB cap before the API is called | A cross-site page cannot submit as a visitor; junk never costs an API call |
| `Idempotency-Key` is made in the browser at mount; `startedAt` is **signed by the renderer** and fetched at mount (changed 2026-12-19, `renderer-signed-started-at.md`) | Pages are ISR (built once), so the server cannot know when a visitor saw the form. The key is per view and renewed after a successful send, so a retry of one attempt is one entry and a deliberate second message is a new one |
| Submit button disabled until hydration (`useSyncExternalStore`) | Found by the evidence run: a click before the script ran did a native GET submit (visitor's text in the URL). Disabled also blocks Enter. The form also has `method="post"` as a second line of defence |
| Honeypot `website` input off-screen, `aria-hidden`, `tabindex=-1` | Bots fill it; people and keyboards never reach it (verified) |
| 4xx are never hidden: 422 field codes on fields, 429 shows minutes from `Retry-After`, everything else keeps the typed values | Per the contract; only honeypot and too-fast look accepted |
| Report link target from `LURAN_REPORT_URL`, https only, no credentials/query/fragment, else default | A typo in an env must not put a broken or unsafe link on every tenant site |
| Rejected: a no-JS fallback (form-encoded POST) | The API contract is JSON; a no-JS visitor still has WhatsApp and the contact section. Revisit if analytics show it matters |

## What's involved
`src/spec/schema.ts` (`FormSection`), `src/api/schema.ts` (`BoundCollection`), `src/api/forms.ts` (`clientIp`, `sameOrigin`, `idempotencyKey`, `mapUpstream`), `src/app/f/[host]/[key]/route.ts`, `src/proxy.ts` (rewrite, `/f` blocked from outside), `src/blocks/sections/form.tsx`, `src/blocks/client/lead-form.tsx`, `src/blocks/lib/forms.ts` (`collectionFor`, `reportUrl`), `src/blocks/site-chrome.tsx` (footer link), `src/theme/blocks.css`, `src/api/mock-server.ts` (now enforces the real endpoint's header, host, validation, 5/min limit and idempotency rules), `src/edit/prompt.ts`, `scripts/gen-contract-corpus.ts` (+ regenerated corpus and schemas: 3 invalid cases, forms in `all-blocks-and-variants`), showcases `glow-salon` / `adebayo-fashion` / `mama-nkechi-kitchen` (a form section each) with matching `fixtures/bound/*.json` forms, `scripts/forms-evidence.ts`.

## Verification
- Unit and handler tests (all bounded, no full suite): `npx tsx --test src/api/forms.test.ts src/blocks/lib/forms.test.ts src/proxy.test.ts src/spec/contract.test.ts` (`forms.test.ts` runs the real route against the mock API: real IP and host forwarded and client-supplied ones ignored, dedupe, spam, 422 codes, 429 with Retry-After, 403/413/415/422/404/503 before or without reaching the API).
- Live, production build, 3 sites, Chrome (`npx tsx scripts/forms-evidence.ts`, results in `docs/evidence/forms/results.json`, requests and responses verbatim in `captures/`, screenshots in `screens/`): axe 0 violations in empty, error and sent states at 375/768/1280; keyboard walk (every stop has a focus ring, honeypot never reached, first invalid field focused); exactly one stored entry per sent form, retry with the same key stores none; sixth submission in a minute is 429 with Retry-After and the typed values stay; no console errors; report link `https://luranai.com/report-site?site=<host>` is 44 px tall; boundary checks 403/405/415/413/404/503. Two consecutive full runs passed after the hydration fix.

## Client IP: the edge contract (operators read this)
| Rule | Behaviour |
|---|---|
| Source | ONLY the header named by `RENDERER_CLIENT_IP_HEADER` (case-insensitive name). Never `x-forwarded-for`, `forwarded`, `x-luran-client-ip` or the socket address unless the operator names that header |
| Examples | `cf-connecting-ip` behind Cloudflare. `x-real-ip` behind our own nginx or Caddy (nginx: `proxy_set_header X-Real-IP $remote_addr;`; Caddy: `header_up X-Real-IP {remote_host}`) |
| Production, env unset | the form route refuses to run: `503 form_unavailable`, `Retry-After: 60`, log line "RENDERER_CLIENT_IP_HEADER is not set". No guessing, no fallback |
| Env set, header missing, a list, a port, or anything but one IPv4/IPv6 | `400 invalid_request`, API not called, log line names the header (never the value) |
| Dev / test, env unset | fallback `127.0.0.1` (route handlers cannot see the socket; the local dev server has no edge). Once the env is set, dev is as strict as production |
| **The edge MUST overwrite or strip any inbound copy of that header.** | If it only appends or passes it through, a visitor can send their own `x-real-ip` and pick their rate-limit bucket. Cloudflare overwrites `cf-connecting-ip`; for nginx use `proxy_set_header` (it replaces, never appends), for Caddy `header_up` |
| Check after deploying | `curl -H 'X-Real-IP: 198.51.100.9' https://<site>/_luran/forms/<key> ...` must still store the edge's view of your own IP, not `198.51.100.9`. `scripts/forms-evidence.ts` proves the renderer side (forged `x-forwarded-for`, `x-luran-client-ip`, `forwarded` are ignored; the stored IP is the one the edge set) |

## Honest limits
- Run against the **mock** API (which mirrors luranai-api's endpoint as documented and as read from PR #285), not the real API: re-run `scripts/forms-evidence.ts` against a staging API once PR #285 is deployed. Cross-site and missing-Origin cases are exercised with node `fetch` setting the headers a browser would, not from a second real origin.
- Not built: Turnstile widget (the token is forwarded if a client sends one); the editor preview shows the form but disables submit (not exercised live).
- The element screenshots show the sticky header over the form (an artefact of element capture).
- No edge is chosen yet (renderer hosting is not built): the edge contract above is a requirement for whoever builds it, not something this PR can verify.
- The request body is read with a hard 16 KiB cap (declared length refused unread, streams cancelled at the cap), not read whole and measured afterwards.

## Operate / roll back
Env: `RENDERER_CLIENT_IP_HEADER` (required in production, no default), `LURAN_REPORT_URL`. Rollback: revert the PR; a `form` section already in a published spec would then fail the (older) renderer's validation, so coordinate with BE before the generator emits `form`.

## Follow-ups
Turnstile; BE contract re-sync for the `form` section; staging evidence against the real API; no-JS fallback if wanted.
