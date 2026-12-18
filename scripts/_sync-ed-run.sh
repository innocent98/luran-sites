#!/bin/sh
# Local-only helper: mirror the working tree into .ed-run/ (git-excluded) so a SECOND dev server
# (port 3101) can run with OPENAI_API_KEY while stream A's server on 3100 keeps running.
set -e
cd "$(dirname "$0")/.."
mkdir -p .ed-run
rsync -a --delete --exclude node_modules --exclude .next --exclude .git --exclude .ed-run --exclude package-lock.json ./ .ed-run/
python3 - <<'PY'
import re
p='.ed-run/next.config.ts'
s=open(p).read()
if 'root:' not in s:
    s=s.replace('turbopack: {','turbopack: {\n    root: require("node:path").resolve(process.cwd(), ".."),',1)
open(p,'w').write(s)
PY
