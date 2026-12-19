# SOP: renderer staging deploy (image, edge, config, smoke)

**What shipped.** Everything needed to run the multi-tenant renderer on STAGING, short of the steps only the owner can do (DNS, certificate, VPS, GHCR token). Branch `feature/renderer-staging-deploy` (this repo) plus the API repo's `feature/renderer-staging-compose` (compose override, deploy script, seed; see its SOP `docs/sop/renderer_staging_compose.md`). Owner steps: `docs/runbook/renderer-staging.md`. Nothing is deployed; `SITE_BUILDER_ENABLED` stays off.

## Why
The renderer was merged (PRs 1 to 9) but could not run anywhere: no image, no edge config, no proof that the visitor-IP rule survives a real proxy, and no check that a mis-set production environment fails loudly instead of serving wrong data.

## How, and the decisions

| Area | Choice | Rejected or noted |
|---|---|---|
| Image | multi-stage `Dockerfile`, `output: "standalone"`, digest-pinned `node:24-bookworm-slim`, uid 1000 (`node`), healthcheck on `/api/health`, no secret baked in, about 424 MB | `NEXT_PUBLIC_*` widget values were baked at build time, so one image could not serve staging and production. Moved to run-time `LURAN_WIDGET_*` read on the server (`src/blocks/lib/widget-config.ts`, falls back to the old names) |
| Registry and CI | `.github/workflows/docker.yml` "Docker Build and Push", same registry and tags as the API (`ghcr.io/<repo>`, `sha-<short>`). Builds into the daemon, runs `deploy/image-smoke.sh` and `deploy/edge-rehearsal.sh`, then pushes (not on PRs). Actions pinned to commit SHAs | |
| Fail closed | `src/config/production-env.ts`, run from `src/instrumentation-node.ts` at boot (skipped during `next build`). Exits 1 naming each variable and rule, never a value. Refuses missing or placeholder key/secret (under 32 chars, known placeholder words, no variety, key equal to secret), bad API base, non-hostname sites domain, a client-IP header that is one of ours, and every dev-only switch | `LURAN_LOCAL_VERIFY=1` lets a laptop run a production build, **only** when `SITES_DOMAIN` is loopback or unset, so it can never weaken a real deployment |
| Visitor IP | nginx **overwrites** `X-Real-IP` and `X-Forwarded-For` with `$remote_addr` and blanks every other identity header; the renderer reads the single header named by `RENDERER_CLIENT_IP_HEADER` (`x-real-ip`) | Trusting Cloudflare headers: impossible for `*.staging-sites` (see TLS) and would need a CF range allow-list |
| Edge | `deploy/edge/*.conf`: wildcard server block, 301 to https, HSTS, `client_max_body_size 16k`, request and form rate zones, `/api/*` and `/__editor` answer 404, forms matched by an anchored regex, upstream `127.0.0.1:3100` | Files live here, not in the API repo, because CI tests them against the real image (`deploy/edge-rehearsal.sh`). The access log uses `$uri`, so a preview `pt=` token is never logged |
| TLS | staging: DNS-only A records plus one Let's Encrypt wildcard (DNS-01, Cloudflare token scoped to the zone). Custom domains later: Cloudflare for SaaS or Caddy on-demand TLS behind an `ask` endpoint | Cloudflare proxy: Universal SSL covers one label only, so `*.staging-sites.luranai.com` would have no valid certificate |
| Domain | `staging-sites.luranai.com` (config value `SITES_BASE_DOMAIN`, never `beyrictech.com`) | |
| Compose network (API repo) | renderer on its own network with the API only, enforced by the deploy script; not on the default network where redis and qdrant have no password | |
| Smoke | `deploy/smoke-staging.sh` (public, no secret): published site, 404, suspended, form 202, eight forged-IP posts must reach API `429 rate_limited` (an edge 429 has a different body), edge checks | Uses 9 of the API's 30 daily form posts per address per site: run once per change |

## What is involved
`Dockerfile`, `.dockerignore`, `next.config.ts`, `.github/workflows/docker.yml`, `src/config/production-env{,.test}.ts`, `src/instrumentation{,-node}.ts`, `src/app/api/health/route{,.test}.ts`, `src/blocks/lib/widget-config{,.test}.ts`, `src/blocks/client/luran-widget.tsx`, `src/blocks/site-renderer.tsx`, `src/api/mock-server.ts` (bind host option), `deploy/` (edge confs, `image-smoke.sh`, `edge-rehearsal.sh` and mock, `smoke-staging.sh`), `docs/runbook/renderer-staging.md`, `docs/public-api.md`. Scripts that start a production build locally now set `LURAN_LOCAL_VERIFY=1`.

## Verification
- Local: `tsc`, eslint on touched files, 13 unit tests (boot rules, widget config, health route).
- `deploy/image-smoke.sh`: empty env refused, placeholder secret refused (not echoed), valid env healthy as uid 1000 on a read-only root, API down gives 503 without a stack trace.
- `deploy/edge-rehearsal.sh` (real image, real nginx 1.27, mock API, self-signed certificate): 21 of 21 smoke checks; the API stored one real address; a control edge that trusts the inbound header **fails** the same smoke; forged `X-Luran-*`, `X-Renderer-Key`, `Authorization` never reach the renderer; `pt=` never in the log; no renderer errors (this found and fixed two ISR cache-write bugs on the read-only root).
- Not verifiable here: DNS, certificate issuance and renewal, GHCR, the VPS's nginx version and memory, the real API (mock used), IPv6. Table in the runbook, section 5.

## Operate / roll back
Runbook sections 2 to 4. Roll back the renderer with `scripts/deploy_renderer_staging.sh --rollback` or `--stop` (API repo); remove the nginx symlink to take the vhost away.

## Follow-ups
- API vendored contract lacks the `form` section type, so a spec with a form is refused by the API gate until `scripts/sync_site_contract.py` runs.
- One instance only until a shared ISR cache handler exists.
- Preview env passthrough (`PREVIEW_PUBLIC_KEY`, `PREVIEW_FRAME_ANCESTORS`) and `NEXT_PUBLIC_PREVIEW_PARENT_ORIGIN` with dashboard wave 2.
- Custom-domain TLS decision; production needs its own sites domain and a decision on the Cloudflare proxy.
- Optional: a `workflow_dispatch` deploy job holding VPS secrets, so the owner need not ssh.
