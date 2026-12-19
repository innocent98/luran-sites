# syntax=docker/dockerfile:1.7
# Luran sites renderer: ONE image for every environment (staging, production). Nothing environment-specific and nothing secret is
# baked in: every setting arrives at run time as an environment variable (docs/runbook/renderer-staging.md, "Config contract"),
# and the process refuses to start in production when a required one is missing (src/config/production-env.ts).
#
#   docker build -t luran-sites:local .
#   docker run --rm -p 3000:3000 --env-file <your env file> luran-sites:local
#
# Base image: node 24 on Debian bookworm (glibc: Next's SWC and sharp binaries target it), pinned by the multi-arch index
# digest so a rebuild never silently changes the base. To update: `docker buildx imagetools inspect node:24-bookworm-slim`
# and replace the digest in all three stages (CI's image job builds and boots the result before it is pushed).
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:b8ef318092bacd1c39b6c63bd42e4b517f26858d5103f88c9f91bd05a5c7745a

# ---- deps: the full dependency tree, installed from the lockfile only ------------------------------------------------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

# ---- build: next build with output "standalone" ----------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# No secrets are needed to build: the boot check is skipped in the build phase and the pages are rendered on demand (ISR).
RUN npm run build \
 && test -f .next/standalone/server.js

# ---- runtime: only what `node server.js` needs, as a non-root user ---------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
# `node` (uid 1000) ships in the official image; the app never needs to write outside its ISR cache, which is made writable below.
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
# ISR and the data cache write under .next/ at run time, to exactly two directories. Both exist and belong to the non-root user, so the
# image works as is; on a read-only root filesystem (how staging runs it) mount a tmpfs owned by uid 1000 on each:
#   --tmpfs /app/.next/cache:uid=1000,gid=1000  --tmpfs /app/.next/server/route-cache:uid=1000,gid=1000
# (docker-compose.renderer.yml does; deploy/image-smoke.sh and deploy/edge-rehearsal.sh prove it, and fail on any cache write error).
RUN mkdir -p /app/.next/cache /app/.next/server/route-cache && chown -R node:node /app/.next
USER node
EXPOSE 3000
# Liveness only (src/app/api/health/route.ts): no upstream call, so an API outage never restarts the renderer.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server.js"]
