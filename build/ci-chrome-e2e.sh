#!/usr/bin/env bash
# E2E для Chrome у GitHub Actions. Тестовий «інтернет» слухає порти 80 і 443 (адреси як справжні,
# youtube.com Chrome відкриває лише по https), тож тест запускається від root.
set -euo pipefail
sudo env "PATH=$PATH" "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH" "$(command -v node)" test/chrome/run.mjs
