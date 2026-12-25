# Public API: what the renderer consumes from the Luran backend

Status: **contract draft v1 (2026-12-18), owned by stream RENDER; the backend (stream BE) implements exactly this.**
Shapes below are the contract, not captures: the endpoints do not exist yet. When BE ships (gate G1) each
example is replaced by a live capture and this banner changes to "verified". Machine-readable versions of the by-host body, `bound` and the revalidate body are in `schema/public-api-*.schema.json` (generated from `src/api/schema.ts`); this document is authoritative where they differ. Anything not written here is not part of the contract.

Related: the site contract itself (`SiteSpec`, EditOps, error codes) is frozen as **contract v1**:
`schema/site-spec.schema.json`, `src/spec/**`, corpus in `fixtures/contract/` (see its README).

## 0. Conventions

| Item | Rule |
|---|---|
| Base | `https://api.luranai.com/api/v1` (staging: `https://staging-api.luranai.com/api/v1`) |
| Callers | the renderer's **server** (never a browser), plus the end visitor's browser for nothing: forms go through the renderer (section 4) |
| Auth (renderer to API) | header `X-Renderer-Key: <secret>`. Missing or wrong: `401` `unauthorized`. The key is per environment, rotated by overlap (API accepts two keys) |
| Auth (API to renderer) | `Authorization: Bearer <REVALIDATE_SECRET>` on `POST /api/revalidate` (section 3) |
| Format | JSON, UTF-8, `Content-Type: application/json`. Timestamps ISO-8601 UTC with `Z`. Money is a number in **major units** (`4500` = NGN 4,500; at most 2 decimals) next to an ISO-4217 `currency`, same as `SiteSpec` |
| Error envelope | every non-2xx: `{ "error": { "code": "<stable_snake_case>", "message": "<human, English>", "details": { ... }? } }`. Clients switch on `code`, never on `message` |
| `null` vs absent | in responses every documented key is ALWAYS present; "no value" is `null` or `[]`, never a missing key |
| Unknown fields | clients ignore unknown response fields (additive evolution); the API ignores nothing in requests: unknown request fields are `422` |
| Host | lowercase, no port, no trailing dot, IDN as punycode. The renderer normalises before calling; the API normalises again and rejects garbage |

## 1. Resolve a host to a published site

`GET /public/sites/by-host?host=<host>`

Headers in: `X-Renderer-Key`, optional `If-None-Match: "<etag>"`.

`200` (a site exists for the host; `state` says what to show):

```json
{
  "state": "published",
  "siteId": "3f1c6c0e-5b0e-4c7a-9a52-0d8b1e2a7c11",
  "versionId": "a7d2b8c4-0d34-4f5e-8f6e-6c1c2f0b9e55",
  "etag": "\"v-a7d2b8c4-b8f1\"",
  "schemaVersion": 1,
  "host": "demo-shop.example-sites.com",
  "primaryHost": "demo-shop.example-sites.com",
  "publishedAt": "2026-12-18T10:15:00Z",
  "suspended": false,
  "suspension": null,
  "plan": { "poweredByRequired": false },
  "spec": { "schema_version": 1, "slug": "demo-shop", "...": "a complete SiteSpec, already validated by the API" },
  "bound": {
    "offerings": [
      { "id": "off_01", "name": "Party jollof with chicken", "description": "Serves 6", "price": { "amount": 4500, "currency": "NGN" },
        "imageUrl": "https://res.cloudinary.com/demo/image/upload/v1/jollof.jpg", "category": "Mains", "available": true, "updatedAt": "2026-12-18T09:00:00Z" }
    ],
    "reviews": {
      "summary": { "count": 24, "average": 4.8 },
      "items": [ { "id": "rev_01", "author": "Adaeze U.", "text": "Booked at 9, seated at 9.", "rating": 5, "date": "2026-12-01T00:00:00Z", "source": "luran" } ]
    },
    "hours": {
      "timezone": "Africa/Lagos",
      "weekly": [ { "day": "mon", "opens": "09:00", "closes": "18:00" }, { "day": "sun", "opens": null, "closes": null } ],
      "display": [ { "days": "Mon to Sat", "hours": "9am to 6pm" }, { "days": "Sunday", "hours": "Closed" } ]
    },
    "contact": {
      "whatsapp": "2348100000001", "phone": "+234 810 000 0001", "email": "hello@demo.example",
      "address": "1 Demo Street, Lagos", "geo": { "lat": 6.4281, "lng": 3.4219 },
      "social": [ { "network": "instagram", "url": "https://instagram.com/demo" } ]
    },
    "collections": []
  }
}
```

Field rules:

| Field | Meaning |
|---|---|
| `state` | `"published"` \| `"unpublished"` (site exists, never published, or unpublished by the owner) \| `"suspended"` (takedown or billing) |
| `spec` | the SiteSpec of the **published** version, `schema_version` as stored (the renderer runs `parseSiteSpec`, so older versions are fine). **`null` unless `state` is `published`.** A suspended site's spec is never sent |
| `bound` | live tenant data, `null` unless published. See 1.1. Every key present |
| `primaryHost` | the canonical host (a custom domain once verified, else the sites subdomain). If it differs from `host`, the renderer answers `308` to the same path (and query) on `primaryHost`, with `Cache-Control: public, max-age=60` (never a permanent redirect: an owner may rename an address back). A renamed site's OLD subdomain is the other case: the API still answers it with the site's own body, `host` = the old address, `primaryHost` = the current one, and for `state: "published"` the renderer redirects. After the old address expires the API answers `404 site_not_found` for it |
| `suspension` | `null` unless suspended: `{ "reason": "abuse" \| "plan_lapsed" \| "owner_paused", "since": "<iso>" }`. Only these three reasons are ever sent |
| `plan.poweredByRequired` | always `false`; kept for contract compatibility. The renderer draws no "Powered by Luran" mark for any site and ignores this flag and `spec.footer.showPoweredBy` |
| `etag` | strong tag of `(versionId, bound data hash)`; changes when ANY of spec or bound changes |
| `suspended` | convenience: `state === "suspended"` |

Other responses:

| Status | When | Body |
|---|---|---|
| `304` | `If-None-Match` equals the current `etag` | empty, `ETag` header repeated |
| `400` | `host` missing or not a valid hostname | `invalid_host` |
| `401` | missing/wrong `X-Renderer-Key` | `unauthorized` |
| `404` | **no site is mapped to this host** (never existed, or domain removed) | `site_not_found` |
| `429` | renderer exceeded its quota (default 600 requests/min per key) | `rate_limited`, `Retry-After` header |
| `5xx` | API failure | `internal_error`; the renderer keeps serving its cached copy (section 2) |

Response headers: `ETag: <etag>`, `Cache-Control: no-cache` (the renderer is the cache; the API always revalidates), `Vary: X-Renderer-Key`.
An unpublished host returns **200** with `state: "unpublished"` and `spec: null` on purpose, so "this address is reserved" and "nothing here" look different to a visitor.

### 1.1 `bound`: what is live data

The spec holds copy and structure; `bound` holds what changes without a republish. Binding rules (the renderer implements them):

| Block | Binding |
|---|---|
| `product_grid` items with `offeringId` (spec field `items[].offeringId`) | name, description, price, image, availability and badge-less "sold out" state come from the matching `bound.offerings[id]`; the spec values are only the fallback when the id is not found. An offering that is `available: false` renders as unavailable, never silently removed. (A "show offerings of category X" binding is added in contract revision 2.) |
| `testimonials` sections with `liveReviews: true` (spec field, optional boolean; absent or false keeps the curated `items`) | `bound.reviews.items` (moderated and approved only), newest first, at most 50; `summary` feeds the aggregate rating |
| `contact`, footer, header call/WhatsApp, JSON-LD | `bound.contact` field by field: a non-null bound value wins over `spec.contact`, `null` falls back to the spec |
| hours (contact block, footer, "open now", JSON-LD) | `bound.hours.weekly` (24h `HH:MM` in `timezone`, both `null` = closed) for logic; `display` for text. `weekly` is empty when the tenant has no structured hours; then `spec.contact.hours` is used |

Limits: `offerings` at most 200 (published, non-archived, ordered by tenant sort order), `reviews.items` at most 50.
`collections` is `[]` until Phase 5 (section 4): each entry is a form definition
`{ "key": "enquiry", "title": "Send an enquiry", "submitLabel": "Send", "successMessage": "Thanks, we will reply soon.",
"fields": [ { "name": "name", "type": "text", "label": "Your name", "required": true, "maxLength": 80 }, ... ] }` with field types
`text | textarea | email | phone | select | checkbox | number | date` (`select` has `choices: string[]`).

## 2. What the renderer does with it

| Situation | Renderer response |
|---|---|
| `published` | renders the site, `200`, `Cache-Control: public, s-maxage=60, stale-while-revalidate=86400`, `ETag` = API etag |
| `unpublished` | branded "this site is not live yet" page, **404**, `noindex` |
| `suspended`, reason `abuse` | neutral takedown page, **410**, `noindex`, no tenant content, no cached copy served |
| `suspended`, other reasons | "this site is temporarily unavailable" page, **503** with `Retry-After: 3600`, `noindex` |
| `404 site_not_found` | "there is no site at this address" page, **404**, `noindex` |
| API unreachable or `5xx` | serves the last good copy (stale) for up to 24 h, then a generic "temporarily unavailable" page, **503**; never renders partial data |
| spec fails `parseSiteSpec` | "this site needs attention" page, **503** (never cached), logged with `siteId` and the contract error codes; the API guarantees published specs validate, so this is an incident |
| `host` is the bare sites domain or an unknown label of it | landing page (no API call for the bare domain) |

How it is built (renderer side): a proxy (`src/proxy.ts`) asks `by-host` for the host's state (in-memory, 15 s TTL, last good copy kept for 24 h when the API fails) and answers 404/410/503 itself with the real status, because an ISR page cannot set them; published hosts are rewritten to an ISR route that fetches `by-host` through the Next data cache, tagged `host:<host>`, 60 s TTL. A purge (section 3) clears both layers at once.

Freshness: each `by-host` result is cached per host for at most **60 s** (safety net), and purged immediately by section 3. A price or review change reaches visitors in about a minute without a republish; a publish or suspension is immediate after the API calls the revalidate endpoint.

## 3. Purging the renderer's cache

Staging and production reach it over the compose network (`http://renderer:3000/api/revalidate`, `Host: renderer`, listed in the renderer's `RENDERER_HOSTS`); the public edge answers 404 for every `/api/*` path. `GET /api/health` (liveness, `{"ok":true}`) is for the container healthcheck only and is not public either. Deploy and config contract: `docs/runbook/renderer-staging.md`.

`POST https://<renderer-origin>/api/revalidate` (the renderer's own origin; one per environment)

Headers: `Authorization: Bearer <REVALIDATE_SECRET>` (constant-time compare), `Content-Type: application/json`.

```json
{ "tags": ["site:3f1c6c0e-5b0e-4c7a-9a52-0d8b1e2a7c11", "bound:3f1c6c0e-5b0e-4c7a-9a52-0d8b1e2a7c11", "host:old-name.example-sites.com"] }
```

| Tag | Send it when | Effect |
|---|---|---|
| `site:<siteId>` | publish, unpublish, rollback, suspend, unsuspend, slug or domain change, theme/spec change | purges every host of that site (spec, bound, sitemap, OG images, robots) |
| `bound:<siteId>` | an offering, review, hours or contact value changed | same purge (one cached payload today); sent separately so the renderer can split the cache later without an API change |
| `host:<host>` | a host stopped or started pointing at a site (domain added, removed, slug renamed): send the OLD and the NEW host | purges that host's resolution |

`200` `{ "revalidated": ["site:3f1c...", "bound:3f1c..."], "at": "2026-12-18T10:15:03Z" }`.
`400` `invalid_body` (not 1..50 strings of the allowed forms). `401` `unauthorized`. The call is idempotent; unknown tags are accepted and do nothing.
The renderer resolves `site:`/`bound:` tags to hosts with `GET /public/sites/{siteId}/hosts` (below), so the API never needs to list hosts in its purge call.
Delivery: the API retries with backoff for 5 minutes on non-2xx and logs a failure metric; a missed purge self-heals within 60 s because of the TTL.

`GET /public/sites/{siteId}/hosts` (auth `X-Renderer-Key`) returns `200 { "siteId": "...", "hosts": ["demo-shop.example-sites.com", "www.demo.ng"], "primaryHost": "www.demo.ng" }`, `404 site_not_found`. `hosts` also lists, after the serving hosts, the site's redirecting old subdomains (so a purge of `site:<id>` reaches them).

## 4. Form submissions (collections)

Specified now so Phase 5 (BE2) and the renderer build to one shape. **Implementation status: the backend endpoint is built (luranai-api PR #285, `feature/site-builder-collections`, real captures in its FE guide section 4); the renderer's form submission follows in its own slice.**

Browser to renderer (same origin, no CORS): `POST /_luran/forms/{key}` with the body below. The renderer then calls the API with these headers, **all required**:

| Header | Rule |
|---|---|
| `X-Renderer-Key` | the renderer's key; bad or missing is `401 unauthorized` |
| `X-Luran-Client-Ip` | the **real end-user IP**, which the renderer MUST take from its own trusted proxy header (the one header its edge overwrites; see `RENDERER_CLIENT_IP_HEADER`) and validate as an IPv4/IPv6 address. It is never copied from anything the browser sent. The API trusts it only together with a valid renderer key, groups visitors by IPv4 address or IPv6 /64, hashes it and never stores it raw. Missing or not an IP: `400 invalid_request` |
| `X-Luran-Host` | the request host the visitor used (normalised, no port). Missing or not a hostname: `400 invalid_request`; a host that is not one of the site's hosts: `404 site_not_found` |
| `Idempotency-Key` | optional but **preferred**: a per-form-view random token (max 120 chars) created when the form is rendered and reused for retries of that submission. See dedupe below |

Then:

`POST /public/sites/{siteId}/collections/{key}/entries`

```json
{ "fields": { "name": "Ada", "email": "ada@example.com", "message": "Do you do weddings?" },
  "hp": "",
  "startedAt": "2026-12-18T10:14:12Z",
  "page": "/contact" }
```

| Field | Rule |
|---|---|
| `fields` | exactly the names of the collection definition (`bound.collections[].fields`); unknown names are `422 unknown_field` |
| `hp` | honeypot (rendered as a visually hidden, `tabindex=-1`, `autocomplete=off` input). Non-empty: the API answers the normal `202` and **drops the entry silently** (the bot learns nothing) |
| `startedAt` | a **signed** time minted by the renderer (`<epoch>.<22 chars>`, see "Signed startedAt" below). Submitted less than 2 s after it, or with a missing, forged, wrong-form or expired value (in the API's `enforce` mode): the normal `202`, nothing stored, like `hp`. An old ISO time is still read while the API is in `monitor` mode |
| `page` | path the visitor was on (max 200 chars), for the inbox |
| `turnstileToken` | optional; required only when the collection has Turnstile enabled |

Responses (all with `Cache-Control: no-store`):

| Status | Body | Notes |
|---|---|---|
| `202` | `{ "status": "received", "message": "Thanks, we got your message." }` | the ONLY success shape; identical for accepted, honeypot-dropped and too-fast (spam) entries, which store nothing so a bot learns nothing. `message` is the collection's `successMessage` |
| `422` | `{ "error": { "code": "validation_failed", "message": "Please check the highlighted fields.", "details": { "fields": { "email": "invalid_email", "name": "required" } } } }` | field codes: `required`, `too_long`, `too_short`, `invalid_email`, `invalid_phone`, `invalid_choice`, `invalid_number`, `invalid_date`, `unknown_field`, `captcha_failed` |
| `404` | `collection_not_found` or `site_not_found` | also for suspended/unpublished sites (no information leak) |
| `413` | `payload_too_large` | body limit 16 KiB |
| `415` | `unsupported_media_type` | |
| `429` | `{ "error": { "code": "rate_limited", "message": "Too many submissions. Try again in a few minutes.", "details": { "retryAfterSeconds": 300 } } }` + `Retry-After` | limits: 5/min and 30/day per hashed IP per site, 200/day per collection (defaults, per-plan configurable) |
| `400` | `invalid_request` | `X-Luran-Client-Ip` or `X-Luran-Host` missing or malformed (a renderer bug, never shown to a visitor as a field error) |
| `401` | `unauthorized` | bad renderer key |

**Rate limits are not hidden.** When a visitor or the form is over its limit the API answers `429 rate_limited` with a `Retry-After` header (seconds, same value as `details.retryAfterSeconds`); only spam signals (honeypot, too fast) look accepted. A limiter outage also answers `429` (retry 60 s) rather than lifting the cap.

**Dedupe.** A retried submission must not become two entries. Without an `Idempotency-Key` the API dedupes on the content plus `startedAt` plus a 5-minute time bucket (a retry that straddles a bucket edge is stored twice: a duplicate, never a loss). With a per-view `Idempotency-Key` the dedupe is exact; the renderer should send one.

The renderer shows `message` on `202`, maps `details.fields` onto inputs on `422`, and shows the rate-limit text on `429`. Its own `/_luran/forms/{key}` replies with the same status and body.
Notifications, inbox and retention are the backend's concern and are not visible here.

### Signed startedAt (renderer to browser to API)

`GET /_luran/forms/{key}/start` on the tenant's own host, same origin only (`403` otherwise), `GET` only (`405`), `404` for an unpublished host, `503` + `Retry-After: 60` when the renderer has no key or runs in disk mode. Answer `200`, `cache-control: no-store`:

```json
{ "startedAt": "1797687312.k35KQEmFcfMqyppPnKpqSE" }
```

The value is `<epoch seconds>.<22 chars base64url>`: an HMAC-SHA256 over `siteId \n formKey \n epoch`, cut to 128 bits, with the key `HMAC(RENDERER_KEY, "luran-form-started-at-v1")`. The API tries each key in `SITE_RENDERER_KEYS`, so rotation by overlap works. The browser sends it back unchanged. Known-answer vector (pinned in both repos): key `test-renderer-key-0123456789abcdef-vector`, site `0b6f6a1e-8a0e-4c5b-9a43-5d7f3a1c2e90`, form `enquiry`, epoch `1766142000` gives `1766142000.qtktMoqTr1D4lgbBTdy-Ly`. The API checks: not under 2 s old (the form waits 3 s, because both ends count whole seconds), not over 2 h old (`SITE_FORM_STARTED_AT_MAX_AGE_S`; the form refreshes its value after 1 h), not more than 30 s in the future, mac valid for this site and this form. It is not one-use and not tied to a visitor: it is a speed bump for bots, and the API's rate limits remain the defence against volume. Rollout: the API's `SITE_FORM_STARTED_AT_MODE` is `monitor` (log only) until the renderer is deployed, then `enforce`.

### Renderer side (implemented: `src/app/f/[host]/[key]/route.ts`, `src/api/forms.ts`)

- **Spec.** A page shows a form with the section `{ "type": "form", "variant": "card" | "split", "heading", "body"?, "collection": "<form key>" }` (additive section type, contract v1 shape rules; the key matches `^[a-z][a-z0-9-]{0,39}$`). Fields, labels, button text and the success message come live from `bound.collections` (section 1.1), so editing a form needs no publish. If the key is not an active, valid form of the site, the section renders **nothing** (archived, deleted or malformed forms disappear; one malformed form never hides the others).
- **Browser to renderer.** `POST /_luran/forms/{key}` on the tenant's own host, `Content-Type: application/json`, at most 16 KiB, same origin only (`Sec-Fetch-Site: same-origin` or a matching `Origin`; anything else is `403 forbidden`). The browser sends `{ fields, hp, startedAt, page }` and an `Idempotency-Key` header (a `crypto.randomUUID()` made when the form is shown and renewed after a successful send). `startedAt` is the signed value the browser fetched from `GET /_luran/forms/{key}/start` (below); the form waits at least 2.5 s after fetching it before sending.
- **Renderer to API.** The renderer forwards only `fields`, `hp`, `startedAt`, `page`, `turnstileToken`, with `X-Renderer-Key`, `X-Luran-Host` (the tenant host), `Idempotency-Key` (only if it matches `^[A-Za-z0-9_-]{8,120}$`) and `X-Luran-Client-Ip`. The client IP comes **only** from the single header named by `RENDERER_CLIENT_IP_HEADER`, and only if its whole value is one valid IPv4 or IPv6 address (no list, no port):
  - `RENDERER_CLIENT_IP_HEADER` examples: `cf-connecting-ip` behind Cloudflare; `x-real-ip` behind our own nginx or Caddy (`proxy_set_header X-Real-IP $remote_addr;`). Use `x-forwarded-for` only if you have decided to, and then only if the edge makes it a single address; a chain is refused.
  - **Production, env unset: the route refuses to run** (`503 form_unavailable`, `Retry-After: 60`, a log line naming the missing setting). It never falls back to another header or to the socket address, which behind a proxy is the proxy's.
  - **Env set, header missing or not a single IP: `400 invalid_request`**, logged (the header name, never the value), and the API is not called.
  - Development and test (`NODE_ENV` not `production`) with the env unset: the documented fallback is `127.0.0.1` (a route handler cannot see the socket; the local dev server has no edge). Once the env is set, dev is as strict as production.
  - **The edge MUST overwrite or strip any inbound copy of that header** before the request reaches the renderer, otherwise a visitor can forge it and dodge the per-IP limits.
- **What the browser gets back** (always `Cache-Control: no-store`): the API's `202`, `422` (field codes only, sanitised), `429` (with `Retry-After`) and `404`/`413` as documented above, plus renderer-own errors in the same envelope: `403 forbidden` (cross-site), `405 method_not_allowed` (proxy), `415`, `422 validation_failed` (not JSON or no `fields`), `404 form_not_found` (unknown host, unpublished or suspended site, bad key), `400 invalid_request` (the trusted client-IP header is missing or not a single IP), `503 form_unavailable` (API unreachable, `RENDERER_CLIENT_IP_HEADER` unset in production, disk mode; with `Retry-After`) and `502 form_unavailable` for any upstream answer that is not a documented shape (a stack trace or another tenant's data can never reach a visitor).
- **UX.** Field errors appear on their field (`aria-invalid`, `aria-describedby`, first invalid field focused); a rate limit says how many minutes to wait; every other failure keeps what the visitor typed and offers a retry. The submit button is disabled until the page's script has run (so a tap on a slow connection can never fall back to a native submit that would put the visitor's words in the URL). In the editor preview the button is disabled ("Submissions are switched off in the preview"). A hidden honeypot input (`hp`) is not reachable by keyboard or screen reader.
- **Env.** `RENDERER_CLIENT_IP_HEADER` (required in production, above).

### "Report this site"

Every published tenant page has a footer link **Report this site** (never in the editor preview) to a Luran-hosted form: `LURAN_REPORT_URL` (default `https://luranai.com/report-site`) with `?site=<primary host>` appended, opened in a new tab with `rel="noopener noreferrer nofollow"`. `LURAN_REPORT_URL` must be an https URL without credentials, query or fragment, else the default is used. The page behind it posts to the backend's `POST /public/site-reports` (uniform `202`); that is not the renderer's concern and no request is made by the renderer itself.

## 5. Chat widget

No endpoint. The publish step writes the widget credentials into the published spec: `spec.chat = { "enabled": true, "tenantId": "<tenant uuid>", "publicKey": "pk_live_...", "greeting": "..." }`
(never from tenant-editable input; `publicKey` is public by design). The renderer loads the Luran widget script and calls `Luran.init({ tenantId, apiKey: publicKey })`
**only when `chat.enabled` and both values are present**; there is no demo-credential fallback in production builds.

The widget's script URL, stack and allowed origins are **run-time** settings of the renderer (`LURAN_WIDGET_SRC`, `LURAN_WIDGET_ENV`, `LURAN_WIDGET_API_BASE`, `LURAN_WIDGET_CHAT_APP_URL`, `LURAN_WIDGET_ORIGINS`), so one image serves every environment; the older `NEXT_PUBLIC_LURAN_*` names still work as fallbacks.

## 6. Preview of unpublished versions (editor iframe)

The dashboard shows a draft by embedding `https://<slug>.<sites-domain>/<path>?preview=1&pt=<token>` in an iframe.

1. BE mints the token on `POST /sites/{siteId}/preview-token` (tenant JWT, owner only) and returns `{ "url": "...", "expiresAt": "..." }`.
2. Token: JWT, alg **EdDSA (Ed25519)**, header `typ: "luran-preview"`; claims `iss: "luran-api"`, `aud: "luran-renderer-preview"`, `sub: <siteId>`, `ver: <versionId>`, `iat`, `exp` (at most 30 minutes after `iat`), `jti`. The renderer holds only the PUBLIC key (`PREVIEW_PUBLIC_KEY`, rotated with a `kid` header).
3. The renderer verifies signature, `aud`, `exp`, that `sub` matches the host's site, and fetches the version with `GET /public/sites/{siteId}/versions/{versionId}` (auth `X-Renderer-Key`; same body as section 1 with `state: "draft"`; `404 version_not_found`). It then sets an httpOnly, `Secure`, `SameSite=None; Partitioned` cookie scoped to that host and redirects (303) to the same URL without `pt`, so tokens never linger in history or `Referer`.
4. Preview responses carry `Cache-Control: private, no-store`, `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer` and `Content-Security-Policy: frame-ancestors <dashboard origins>`. Non-preview responses carry `frame-ancestors 'none'`.
5. Without a valid token `?preview=1` is ignored (the normal published page renders, not framable).
6. **Only inside an iframe.** Where the browser sends `Sec-Fetch-Dest`, it must be `iframe`, both to redeem a token and to be shown a draft; a `document` request (a link opened in a tab) gets the `303` without a cookie, or the normal page. A request without the header is let through. It stops browser-based replay of a leaked link, not a script that sets the header.
7. **Optional single use.** `PREVIEW_SINGLE_USE=1` makes the renderer remember each `jti` (per process) and refuse a second exchange of the same token. Reloads use the cookie and are unaffected. The API must therefore mint a fresh token for every frame load (it does for every `POST /sites/{id}/preview-token`). See `docs/sop/renderer-preview-hardening.md`.
8. **Non-browser clients (the QA worker).** The QA worker fetches the draft from Node, so its requests carry no `Sec-Fetch-Dest`, which check 3 lets through as it does for any non-browser client; there is no special header or secret. It still needs a valid signed token (or the cookie it earns) for that site. A request with `?preview=1` is never redirected to the site's primary host (served in place), so a client that follows redirects is never sent to a customer-controlled name by a draft request.

The preview-response headers above, and the handling of the `pt` parameter, are implemented and tested (luran-sites PR #6, merged; see Token hygiene below).

### Token hygiene (the `pt` query parameter is a bearer credential)

- **Every** request with `?preview=1`, with or without a token, is answered `Cache-Control: private, no-store` (plus `no-referrer`, `noindex`), also when it falls back to the published page. A request without `?preview=1` keeps its public caching.
- **Every** request carrying a `pt` parameter, valid or not, on any host and any outcome (redirect, page, status page, 404), is answered with `Cache-Control: private, no-store`, `Referrer-Policy: no-referrer` and `X-Robots-Tag: noindex, nofollow`. Such a request never reaches the ISR or any shared cache: the proxy answers it itself with a `303` and nothing is rendered for it.
- The redirect target is the same URL **without `pt`** (all occurrences; other parameters kept). A valid token additionally sets the cookie `luran_pv` (httpOnly, `Secure`, host-only, `Path=/`, `Max-Age` = the token's remaining life, 30 minutes at most). A bad, expired, wrong-site or unflagged token sets no cookie; the visitor simply gets the normal page after the redirect, so a bad token cannot show a draft.
- The token is never copied into a rewrite target, a render, an error or a log line by the renderer (it logs no request URLs; `next dev`'s own request log is development-only). **Edge access logs are the operator's:** configure nginx/the CDN to log `$uri` (or strip `pt=` from `$request_uri`) for the sites hosts, and the API should do the same for its own preview URLs.
- Cookie `SameSite` is `None; Partitioned`, not `Lax`, on purpose: the dashboard embeds the preview in a cross-site iframe, where a `Lax` cookie is never sent. The cookie is only usable together with the signed-token checks and the dashboard-only `frame-ancestors`.
- Tested in `src/proxy.test.ts` (valid, expired, wrong site, tampered, junk, no flag, empty, repeated, missing host, internal prefix, renderer host).

## 7. Not in this contract

Analytics ingestion, domain management, payments, and the editor/chat API (they belong to the tenant-authenticated API, documented in the dashboard guides).

## 8. Verification

| Section | Status |
|---|---|
| 0 (conventions), 1 (by-host), 2 (renderer behaviour), 3 (revalidate) | renderer side **verified live against the local mock** (`docs/evidence/g2/routing-verification.txt`, 21 checks: ISR hit, 404/410/503 pages, 308 to primary host, purge by `site:`/`bound:`/`host:` tags, stale-copy-on-outage). Backend side not yet built: BE gate G1 replaces the example bodies with live captures |
| 1.1 (bound blocks), 4 (forms), 5 (widget), 6 (preview tokens) | draft; the renderer slices for these are tracked in `docs/checklist/luran-sites.md` |

## 9. Bundle sites (the chat-first builder)

A published version may carry a **bundle** instead of a `spec` (`src/bundle/schema.ts`, `schema/bundle-v1.schema.json`, corpus `fixtures/bundles/`). The by-host body (section 1) and the version body (section 6) gain two optional fields:

| Field | Meaning |
|---|---|
| `bundle` | the validated Bundle v1 document, or absent/`null` for a spec version. When both `bundle` and `spec` are present the bundle wins. A bundle that fails validation is treated like an invalid spec (the visitor sees the "needs attention" page) |
| `widget` | `{ "tenantId": "<id>", "publicKey": "pk_live_..." }` or absent/`null`: the chat widget credentials of a bundle version (the PUBLIC key only; `tenantId` is 8 to 64 of `A-Za-z0-9_-`, the key `pk_live_` plus 8 to 128 of the same). With it, and `LURAN_WIDGET_CHAT_ORIGIN` set on the renderer, a page that places `<luran-chat>` (in a section, the header or the footer) loads the chat widget; a page that does not, loads none. The backend sends `widget` only for a published bundle that places the part. A malformed value is refused as an upstream error |
| `partsHash` | 12 lowercase hex characters: the parts runtime this **published** version is pinned to (`/_luran/parts.<hash>.js`). `parts_hash` is accepted as an alias. Absent or `null` (a draft) runs the runtime the renderer image ships as current. Any other shape is refused as an upstream error and never reaches a URL |

`spec` may be `null` on a bundle version. `bound` is still required: the parts read from it.

**What the renderer serves for a bundle site** (all on the site's own host):

| Path | Answer |
|---|---|
| `/`, `/<page>`, `/<seg>/<seg>` | HTML assembled from the page (one `<section id data-luran-section>` per section inside `<main>`, layout header and footer outside it). A path that is not a page of the bundle is a **404 HTML page** (the site's own header, footer and css), never the home page. A trailing slash is the same page; paths are lowercase |
| `/_luran/site.<hash>.css`, `/_luran/site.<hash>.js` | the version's own stylesheet and script, `sha256` first 12 hex of their text, `Cache-Control: public, max-age=31536000, immutable`. A hash the renderer does not know is `404` |
| `/_luran/parts.<hash>.js` | the parts runtime of that hash, `immutable`; every hash the renderer image still ships is served (a published version keeps the one it was published with), any other hash is `404` |
| `/_luran/data/products?category=&limit=` | `{ "items": [ { id, name, description, price, imageUrl, category, available } ] }`, `limit` 1 to 48 (default 24), `imageUrl` only when it is an `https://res.cloudinary.com/` URL |
| `/_luran/data/reviews?limit=` | `{ "summary": { count, average } \| null, "items": [ { author, text, rating, date } ] }`, `limit` 1 to 12 (default 6) |
| `/_luran/data/hours` | `{ "hours": { timezone, weekly, display } \| null }` |
| `/_luran/data/contact` | `{ "whatsapp": string \| null, "address": string \| null, "geo": { lat, lng } \| null }` and nothing else (never the owner's phone or email) |
| `/_luran/widget.js`, `/_luran/widget-init.js` | the chat widget and its one-line init for this site (`404` when the site has no `widget` or the renderer has no chat origin) |
| `/_luran/widget-api/widget/public/config/<tenantId>` | the widget's config call, answered by the renderer: `GET` only, `tenantId` must equal this site's, rate limited (`429`), body `{ tenant_id, position, primary_color, greeting_message }` |
| `/_luran/forms/<key>` | unchanged (section 4) |
| `POST /_luran/checkout` | the checkout part's call: same origin, JSON, optional `Idempotency-Key` header (8 to 100 of `A-Za-z0-9-_.:`, forwarded; also `409 checkout_in_progress`, `422 idempotency_key_reused`), at most 16 KiB, `{ items: [{ offering_id, qty }], buyer: { name, phone, email, address?, note? } }`. The renderer takes the tenant from the Host header only, forwards to `POST /public/sites/{host}/checkout` with the renderer key and `X-Luran-Client-Ip`, and answers `201 { authorization_url, reference }` (only an `https://checkout.paystack.com/` URL) or `{ error: { code, message, details? } }` with fixed plain messages (`422`, `409`, `404 shop_not_found`, `429` + `Retry-After`, `502`, `503`). `no-store` |
| `GET /_luran/checkout/config` | `200 { enabled: boolean }` and nothing else, from the API's `checkout/config` (cached a minute per host in the renderer); the cart and the "Add to cart" buttons hide on `false`. `404 shop_not_found`, `429`, `502` |
| `GET /_luran/checkout/status?reference=` | `200 { order: { reference, status, currency, amount_minor, items[], paid_at } }` (the buyer's name is dropped), `404 order_not_found`, `429`, `502`. `no-store` |
| `GET /_luran/checkout/return` | the page Paystack sends the buyer back to: the site's own header and footer around the order state; `Referrer-Policy: no-referrer`, `Cache-Control: private, no-store`, `noindex`, the pinned CSP |
| anything else under `/_luran/` | `404` `{ "error": { "code": "not_found", ... } }` (`405` for a method other than GET/HEAD on the data and file paths) |

Every bundle page and file is sent with `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' https://res.cloudinary.com https://images.unsplash.com data:; connect-src 'self'; form-action 'self'; frame-src https://www.youtube-nocookie.com https://www.google.com/maps/; base-uri 'none'; object-src 'none'; frame-ancestors 'none'` (a preview: `frame-ancestors` is the dashboard origins, as section 6). `LURAN_WIDGET_CHAT_ORIGIN` (one https origin) is appended to `frame-src` when the Luran chat widget is enabled. The head carries one Google Fonts `<link>` built from the allow-listed families the css names (`src/bundle/fonts.ts`).

Image slots: every `<img data-slot="x">` gets its `src` from `assets` (`source.kind` `none` or an unusable reference gives a neutral pattern; `upload` and `generated` use `ref` when it is an `https://res.cloudinary.com/` URL or a hotlinked Unsplash photo (`https://images.unsplash.com/<photo>?ixid=...`, at most 200 characters; Unsplash's API terms require hotlinking); `offering` uses that offering's `imageUrl` from `bound`). A `src` written in the markup is dropped. When the by-host body carries `photoCredits` (`[{provider: "unsplash"|"pixabay", photographer, photographerUrl, pageUrl, slots: [slot names]}]`, absent when the site shows no stock photo), each `<img data-slot>` whose slot is listed in an **Unsplash** entry, and whose picture is a hotlinked `images.unsplash.com` address, gets its own credit label right after it: `<span data-luran-credit>Photo by <a>photographer</a> on <a>Unsplash</a></span>` (photographer link from `photographerUrl`, Unsplash link `https://unsplash.com/?utm_source=luran&utm_medium=referral`, as Unsplash's guidelines require). The label is out of the layout (absolutely positioned at the picture's bottom-right corner by CSS anchor positioning), invisible until hover, keyboard focus or a tap, and a small stylesheet for it is added to the head of a page that has one. A picture used in several places has a label on each of its own images; there is no page-wide or footer credit line. Pixabay entries, uploads, AI pictures, fallback art and a slot that no longer holds an Unsplash address show no label. Entries that are not a known provider with links on that provider's own site are dropped; they never fail the page. An older API that only sends the site-level `photoCredits` needs nothing else: the per-image data is the `slots` list. Entries that are not a known provider with links on that provider's own site are dropped; they never fail the page.

**Backend notes.** (1) Forms: a `<luran-form name="x" fields="...">` posts to `/_luran/forms/x`, so a collection with key `x` and matching field names (`name`, `email`, `phone`, `message`, `date`, `time`, `number`, `address` (a delivery address: a `textarea` field labelled "Delivery address", at most 500 characters in the browser), `choice` for a `select`) must exist for the site; the renderer does not create it. (2) Internal links inside a preview must keep `?preview=1`: the renderer's preview bridge adds it. (3) **Preview bridge** (dashboard side): the preview iframe posts `{type:"luran:ready", page, sections:[id]}` once, and `{type:"luran:select", page, id, rect:{x,y,width,height}}` when a section is clicked, to the dashboard origin only; the dashboard posts `{type:"luran:refresh", id}` to swap one section after a patch and gets `luran:refreshed` / `luran:refresh-error`. Messages are accepted only from the framing window. Details: `docs/sop/bundle-renderer.md` (PR C). Published pages carry no bridge. (4) **Widget**: `Luran.open({prompt})` makes the widget post `{type:"luran:prefill", prompt}` once to the chat app for a new conversation; the chat app must show it as the first visitor message. (5) **Checkout part** (details and the exact attribute names: `docs/sop/site-checkout-part.md`): the S1 `html_rules` allowlist needs `luran-checkout[label]` and `luran-whatsapp[cart]` (`auto` or `none`); `luran-checkout-return` stays refused in tenant bundles; tenant code may use the localStorage key `luran-cart` only. The payments flag (`checkout/config`) and the idempotency key are used as the backend guide describes. Not yet verified against the real backend or a real Paystack TEST payment.

