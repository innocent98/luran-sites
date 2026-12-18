# QA worker: Playwright + Chromium + the checks in src/qa. Build from the repo root:
#   docker build -f deploy/qa/Dockerfile -t luran-qa:local .
# Pinned to the Playwright version in package.json (the browser build must match playwright-core).
FROM mcr.microsoft.com/playwright:v1.66.1-noble

ENV NODE_ENV=production \
    QA_HOST=0.0.0.0 \
    QA_PORT=3120 \
    QA_ALLOW_SPEC=0 \
    QA_CONCURRENCY=1 \
    QA_JOB_TIMEOUT_MS=60000 \
    QA_MAX_QUEUE=10 \
    QA_RECYCLE_AFTER_JOBS=50 \
    QA_OUT_DIR=/var/qa/out

WORKDIR /app

# Install only what src/qa imports (playwright-core, axe-core, pngjs, zod) plus tsx, each pinned to the EXACT version in
# package-lock.json, instead of the whole renderer dependency tree (next, tailwind, react: about 1.2 GB the worker never loads).
COPY package.json package-lock.json ./
RUN node -e "const l=require('./package-lock.json').packages; const pin=n=>l['node_modules/'+n].version; \
    const d={}; for (const n of ['playwright-core','axe-core','pngjs','zod','tsx']) d[n]=pin(n); \
    require('fs').writeFileSync('package.json', JSON.stringify({name:'luran-qa-worker',private:true,dependencies:d}))" \
 && rm package-lock.json \
 && npm install --omit=dev --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force

COPY tsconfig.json ./
COPY src/qa ./src/qa
COPY scripts/qa-server.ts ./scripts/qa-server.ts
# the server needs none of these, and the image should not carry tests, seeds or eval code
RUN rm -rf src/qa/critique src/qa/seed && find src/qa -name '*.test.ts' -delete

# non-root: `pwuser` ships in the Playwright image
RUN mkdir -p /var/qa/out && chown -R pwuser:pwuser /var/qa /app
USER pwuser

EXPOSE 3120
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.QA_PORT||3120)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

# QA_TOKEN (shared secret) must be supplied at run time: the process refuses to start without it on 0.0.0.0.
CMD ["node_modules/.bin/tsx", "scripts/qa-server.ts"]
