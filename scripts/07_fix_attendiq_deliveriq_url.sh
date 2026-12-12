#!/usr/bin/env bash
# One-time fix: AttendIQ's DELIVERIQ_URL must be DeliverIQ's real address (plain http on 8085 until DeliverIQ gets HTTPS).
# Changes only that one line in attendiq.env (backup first), reloads AttendIQ, health check, restores on failure.
set -euo pipefail
ABASE="/u01/reactJS/attendiq"; AENV="$ABASE/attendiq.env"; URL="http://140.245.203.251:8085"
[ -f "$AENV" ] || { echo "No $AENV"; exit 1; }
[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:8085/api/health || true)" = "200" ] || { echo "DeliverIQ does not answer on http :8085 - nothing changed."; exit 1; }
cur=$(grep -E '^DELIVERIQ_URL=' "$AENV" | tail -1 | cut -d= -f2- || true)
[ "$cur" = "$URL" ] && { echo "Already $URL - nothing to do."; exit 0; }
BK="$AENV.bak-$(date +%Y%m%d-%H%M%S)"; cp -p "$BK" "$BK" 2>/dev/null || true; cp -p "$AENV" "$BK"
grep -vE '^DELIVERIQ_URL=' "$BK" > "$AENV.tmp"; echo "DELIVERIQ_URL=$URL" >> "$AENV.tmp"
chmod --reference="$BK" "$AENV.tmp" && mv "$AENV.tmp" "$AENV"
echo "AttendIQ DELIVERIQ_URL: '$cur' -> '$URL' (backup $BK)"
pm2 startOrReload "$ABASE/app/scripts/ecosystem.config.js" --update-env >/dev/null
for i in $(seq 1 20); do sleep 2; curl -fs http://127.0.0.1:7030/api/health >/dev/null && { pm2 save >/dev/null; echo "AttendIQ reloaded, health OK."; exit 0; }; done
echo "AttendIQ unhealthy - restoring"; cp -p "$BK" "$AENV"; pm2 startOrReload "$ABASE/app/scripts/ecosystem.config.js" --update-env >/dev/null; exit 1
