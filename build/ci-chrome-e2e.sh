#!/usr/bin/env bash
# E2E для Chrome у GitHub Actions. Тестовий «інтернет» слухає порти 80 і 443 (адреси як справжні,
# youtube.com Chrome відкриває лише по https), тож тест запускається від root.
# Журнал браузера (помилки завантаження розширення тощо) — у chromium.log, показується при збої.
set -uo pipefail
LOG="${RUNNER_TEMP:-/tmp}/chromium.log"
sudo env "PATH=$PATH" "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH" DEBUG=pw:browser \
  "$(command -v node)" test/chrome/run.mjs 2> "$LOG"
code=$?
if [ "$code" -ne 0 ]; then
  echo "::group::Журнал Chromium"
  grep -vE 'dbus|D-Bus|vaapi|gpu_|Fontconfig' "$LOG" | tail -n 150
  echo "::endgroup::"
fi
exit "$code"
