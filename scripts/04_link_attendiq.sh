#!/usr/bin/env bash
# One-time: switch on the Attendance menu by linking DeliverIQ to AttendIQ.
# Copies ATTENDIQ_SSO_SECRET from AttendIQ's env file into deliveriq.env (never printed), adds ATTENDIQ_URL,
# reloads DeliverIQ and checks health. Backs up deliveriq.env first and restores it if health fails.
# Run as oracle:  bash 04_link_attendiq.sh      (also run by the "Link AttendIQ" GitHub Actions job)
set -euo pipefail
BASE="${DELIVERIQ_BASE:-/u01/reactJS/deliveriq}"
ENVF="$BASE/deliveriq.env"
AENV="${ATTENDIQ_ENV:-/u01/reactJS/attendiq/attendiq.env}"
URL="${ATTENDIQ_URL_VALUE:-https://140.245.203.251:8087}"
APORT="${ATTENDIQ_PORT:-8087}"

[ -f "$ENVF" ] || { echo "No $ENVF"; exit 1; }
[ -r "$AENV" ] || { echo "Cannot read $AENV - is AttendIQ installed? Nothing changed."; exit 1; }

S=$(grep -E '^ATTENDIQ_SSO_SECRET=' "$AENV" | tail -1 | cut -d= -f2- | tr -d '[:space:]"'"'" || true)
[ -n "${GITHUB_ACTIONS:-}" ] && [ -n "$S" ] && echo "::add-mask::$S"
if ! [[ "$S" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "ATTENDIQ_SSO_SECRET in $AENV is missing or not 64 hex characters (length ${#S}). Nothing changed."
  echo "Setting names found in that file (values hidden):"; grep -oE '^[A-Z0-9_]+=' "$AENV" | tr -d '=' | sed 's/^/  /'
  exit 1
fi

code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 10 "https://127.0.0.1:$APORT/" || true)
if [ "$code" = "000" ] || [ -z "$code" ]; then
  echo "AttendIQ is not answering on https://127.0.0.1:$APORT - the menu would open a dead page. Nothing changed."
  exit 1
fi
echo "AttendIQ answers on port $APORT (HTTP $code)."

BK="$ENVF.bak-$(date +%Y%m%d-%H%M%S)"
cp -p "$ENVF" "$BK"
grep -vE '^ATTENDIQ_(URL|SSO_SECRET)=' "$BK" > "$ENVF.tmp"
{ echo "ATTENDIQ_URL=$URL"; echo "ATTENDIQ_SSO_SECRET=$S"; } >> "$ENVF.tmp"
chmod 600 "$ENVF.tmp" && mv "$ENVF.tmp" "$ENVF"
echo "deliveriq.env updated (backup: $BK). Lines: $(grep -c '^ATTENDIQ_' "$ENVF"), secret length: ${#S}"

reload() { pm2 startOrReload "$BASE/app/scripts/ecosystem.config.js" --update-env >/dev/null; }
healthy() { for i in $(seq 1 15); do sleep 2; curl -fs "http://127.0.0.1:7010/api/health" >/dev/null && return 0; done; return 1; }
reload
if healthy; then
  pm2 save >/dev/null
  echo "LINKED: DeliverIQ reloaded, health OK. The Attendance menu now shows for every role (refresh the browser)."
else
  echo "Health check FAILED after reload - restoring the previous deliveriq.env"
  cp -p "$BK" "$ENVF"; reload; healthy && echo "Restored and healthy." || echo "Still unhealthy - check: pm2 logs deliveriq"
  exit 1
fi
