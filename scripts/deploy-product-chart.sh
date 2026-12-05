#!/usr/bin/env bash
# Publish the current Forge build to /chart/, /charts/, /dev/, and /team/.
# The product chart registers Watermark and Forge Sessions. The other VIP studies stay on /dev/ and /team/.
# Sign-in and sign-up art is published to /charts/brand/, which the product login loads.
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
