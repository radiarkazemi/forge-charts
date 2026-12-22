# Forge dev-only read-only gold API

Deployed December 22, 2026 on the development host only. Keep the existing product /chart and /api/forge-gpt/ routes unchanged. This API accepts FOREXCOM:XAUUSD only, validates exact native source, includes candle open timestamp and candle-age freshness, and refuses FXPRO or repaired substitutes. No database or trading operation.

Install forge_dev_gpt.py at /opt/forge-dev-gpt/forge_dev_gpt.py, service unit at /etc/systemd/system/forge-dev-gpt.service, and nginx-forge-dev-gpt.conf as /etc/nginx/snippets/forge-dev-gpt.conf. Test Python unit tests, verify port 8793 unoccupied, start only forge-dev-gpt, test localhost health and chart before adding include /etc/nginx/snippets/forge-dev-gpt.conf; to the dev locations snippet. Back up the current snippet first. nginx -t before reload. Verify /chart, /dev, and current product API remain unchanged. Enable only the new service once tests pass.

Routes: /dev/api/forge-gpt/health, /dev/api/forge-gpt/openapi.json, /dev/api/forge-gpt/chart?symbol=FOREXCOM:XAUUSD&interval=5&limit=18.

On the authorized host, M5/H1/H4/D1 returned exact-source valid candles; seven tests passed. Public domain DNS can select a second host where this route returns HTML; no DNS or second-host change is authorized by this deployment. The existing native market API works independently. Use the dev origin for verification.

Rollback: remove only the dev-specific include (or restore the backed-up snippet if unchanged since deployment), nginx -t and reload, then systemctl disable --now forge-dev-gpt.service. Do not restart shared services.
