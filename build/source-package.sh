#!/usr/bin/env bash
# Пакет вихідного коду для рецензентів addons.mozilla.org: усе, що є в git (HEAD),
# плюс збережені під час збирання списки фільтрів і Public Suffix List (vendor/).
# З нього `npm ci && npm run build:offline` відтворює dist/tykho/ байт у байт (див. AMO-REVIEW.md).
#   bash build/source-package.sh [вихідний.zip]
set -euo pipefail
cd "$(dirname "$0")/.."
out="$(realpath -m "${1:-tykho-source.zip}")"
[ -f vendor/lists/index.json ] && [ -f vendor/psl.dat ] || { echo "Немає vendor/ — спершу npm run build" >&2; exit 1; }
rm -f "$out"
git archive --format=zip -o "$out" HEAD
zip -q -r -X "$out" vendor/lists vendor/psl.dat
echo "Пакет вихідного коду: $out"
