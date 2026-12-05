#!/usr/bin/env bash
# Publish the current Forge build to the product chart (/chart/ and /charts/).
# VIP indicators stay off: the app registers them only on /dev/ and /team/.
# Sign-in and sign-up art is published to /charts/brand/, which the product login loads.
# This does not replace the /dev/ or /team/ chart pages.
# Usage:
#   VPS_HOST=… VPS_SSH_PORT=22 ./scripts/deploy-product-chart.sh
# Password auth: SSHPASS='…' ./scripts/deploy-product-chart.sh
# With VPS_HOST unset, both public hosts are updated.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if ! ls "$ROOT"/dist/assets/forge-main-v*.js >/dev/null 2>&1; then
  echo "dist/assets/forge-main-v*.js missing — run npx vite build first" >&2
  exit 1
fi
exec python3 "$ROOT/scripts/deploy-product-chart.py"
