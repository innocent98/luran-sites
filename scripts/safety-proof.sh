#!/usr/bin/env bash
# Reproducible grep proof for gate G2: no raw-HTML sinks, and every URL that reaches the DOM goes through a guard.
# Usage: bash scripts/safety-proof.sh > docs/evidence/g2/safety-grep.txt
set -u
cd "$(dirname "$0")/.."
run() { echo; echo "\$ $*"; eval "$*"; echo "(exit $?)"; }
echo "# G2 safety grep proof"
echo "# 'exit 1' on a grep means: no matches."
run "grep -rnE 'dangerouslySetInnerHTML *[=:]' src --include='*.ts' --include='*.tsx' | grep -v '\.test\.'"
run "grep -rnE 'innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function' src --include='*.ts' --include='*.tsx' | grep -v '\.test\.'"
echo
echo "# Every spec-derived URL is produced by a guard (src/blocks/lib/url-guard.ts) before it reaches an href/src:"
run "grep -rnE '(href|src)=\{' src/blocks src/app --include='*.tsx' | grep -v '__editor\|%5F%5Feditor'"
echo
echo "# ...and where each variable comes from:"
run "grep -rnE 'const (wa|tel|mail|mapHref|waLink|src|hrefs?) *=|safeHref\(|safeImageSrc\(|telHref\(|whatsappHref\(' src/blocks src/app --include='*.tsx' --include='*.ts' | grep -v '\.test\.'"
echo
echo "# The guards themselves are covered by the shared contract corpus (hostile URLs rejected at validation AND at render):"
run "ls fixtures/contract/invalid | grep -E 'url|src' | head -40"
echo
echo "# The only <script> children are JSON-LD, escaped by safeJson (no raw '<'):"
run "grep -rn '<script' src --include='*.tsx' | grep -v '\.test\.'"
