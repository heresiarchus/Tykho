#!/usr/bin/env bash
# Playwright і Chromium для GitHub Actions: перевірка регулярних виразів під час збирання для Chrome
# (build/chrome-regex.mjs) і E2E (test/chrome/run.mjs). Версія закріплена; у devDependencies не додаємо,
# щоб звичайне `npm ci` не тягнуло браузер.
set -euo pipefail
PW_VERSION=1.63.0
export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$RUNNER_TEMP/ms-playwright}"
echo "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH" >> "$GITHUB_ENV"
npm install --no-save --no-audit --no-fund "playwright@$PW_VERSION"
npx playwright install --with-deps chromium
