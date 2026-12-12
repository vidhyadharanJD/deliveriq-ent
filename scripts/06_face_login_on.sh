#!/usr/bin/env bash
# One-time: switch on "Sign in with face" (DeliverIQ button -> AttendIQ /face-login -> back to DeliverIQ).
# 1. AttendIQ must know DeliverIQ's address (DELIVERIQ_URL in attendiq.env) - added if missing, AttendIQ reloaded + health checked.
# 2. AttendIQ must answer /api/face-login/start (400 for an empty request = the feature is there and configured).
# 3. ATTENDIQ_FACE_LOGIN=1 in deliveriq.env, DeliverIQ reloaded, health + /api/auth/options checked. Env backups first; restored on failure.
set -euo pipefail
DBASE="${DELIVERIQ_BASE:-/u01/reactJS/deliveriq}"; DENV="$DBASE/deliveriq.env"
ABASE="/u01/reactJS/attendiq"; AENV="$ABASE/attendiq.env"
DURL="${DELIVERIQ_PUBLIC_URL:-http://140.245.203.251:8085}"
[ -f "$DENV" ] && [ -f "$AENV" ] || { echo "Env file missing. Nothing changed."; exit 1; }
health() { for i in $(seq 1 20); do sleep 2; curl -fsk "$1" >/dev/null && return 0; done; return 1; }

cur=$(grep -E '^DELIVERIQ_URL=' "$AENV" | tail -1 | cut -d= -f2- || true)
if [ -z "$cur" ]; then
  ABK="$AENV.bak-$(date +%Y%m%d-%H%M%S)"; cp -p "$AENV" "$ABK"
  echo "DELIVERIQ_URL=$DURL" >> "$AENV"
  echo "AttendIQ: added DELIVERIQ_URL=$DURL (backup $ABK); reloading AttendIQ"
  pm2 startOrReload "$ABASE/app/scripts/ecosystem.config.js" --update-env >/dev/null
  health "http://127.0.0.1:7030/api/health" || { echo "AttendIQ unhealthy - restoring its env"; cp -p "$ABK" "$AENV"; pm2 startOrReload "$ABASE/app/scripts/ecosystem.config.js" --update-env >/dev/null; exit 1; }
  pm2 save >/dev/null
else
  echo "AttendIQ: DELIVERIQ_URL already set to $cur"
  [ "${cur%/}" = "$DURL" ] || echo "  NOTE: it differs from $DURL - face sign-in will return people to $cur"
fi

code=$(curl -sk -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -H 'X-AIQ: 1' -d '{}' https://127.0.0.1:8087/api/face-login/start || true)
[ "$code" = "400" ] || { echo "AttendIQ /api/face-login/start answered HTTP $code (expected 400). Button NOT switched on."; exit 1; }
echo "AttendIQ face-login endpoint is ready (HTTP 400 for an empty request, as expected)."

DBK="$DENV.bak-$(date +%Y%m%d-%H%M%S)"; cp -p "$DENV" "$DBK"
grep -vE '^ATTENDIQ_FACE_LOGIN=' "$DBK" > "$DENV.tmp"; echo "ATTENDIQ_FACE_LOGIN=1" >> "$DENV.tmp"
chmod 600 "$DENV.tmp" && mv "$DENV.tmp" "$DENV"
pm2 startOrReload "$DBASE/app/scripts/ecosystem.config.js" --update-env >/dev/null
if health "http://127.0.0.1:7010/api/health" && curl -fs http://127.0.0.1:7010/api/auth/options | grep -q '"face":true'; then
  pm2 save >/dev/null; echo "FACE LOGIN ON: DeliverIQ login page now shows 'Sign in with face' (backup $DBK)."
else
  echo "Check FAILED - restoring deliveriq.env"; cp -p "$DBK" "$DENV"; pm2 startOrReload "$DBASE/app/scripts/ecosystem.config.js" --update-env >/dev/null; exit 1
fi
