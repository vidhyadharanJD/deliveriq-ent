#!/usr/bin/env bash
# One-time: switch on "Sign in with Zoho". Writes ZOHO_* settings into deliveriq.env (secret never printed),
# reloads DeliverIQ, checks health; restores the env backup if health fails.
# Needs ZOHO_CLIENT_ID and ZOHO_CLIENT_SECRET in the environment (the GitHub job passes the secret from
# repo Settings -> Secrets -> Actions -> ZOHO_CLIENT_SECRET).   Run as oracle.
set -euo pipefail
BASE="${DELIVERIQ_BASE:-/u01/reactJS/deliveriq}"
ENVF="$BASE/deliveriq.env"
ID="${ZOHO_CLIENT_ID:-}"; SEC="${ZOHO_CLIENT_SECRET:-}"
REDIR="${ZOHO_REDIRECT_URI:-http://140.245.203.251:8085/api/auth/zoho/callback}"
[ -f "$ENVF" ] || { echo "No $ENVF"; exit 1; }
[[ "$ID" =~ ^1000\.[A-Z0-9]+$ ]] || { echo "ZOHO_CLIENT_ID missing or not a Zoho client id. Nothing changed."; exit 1; }
[[ "$SEC" =~ ^[0-9a-f]{20,}$ ]] || { echo "ZOHO_CLIENT_SECRET missing or malformed (length ${#SEC}). Add it under GitHub repo Settings -> Secrets -> Actions. Nothing changed."; exit 1; }

BK="$ENVF.bak-$(date +%Y%m%d-%H%M%S)"
cp -p "$ENVF" "$BK"
grep -vE '^ZOHO_(CLIENT_ID|CLIENT_SECRET|REDIRECT_URI|ALLOWED_DOMAINS)=' "$BK" > "$ENVF.tmp"
{ echo "ZOHO_CLIENT_ID=$ID"; echo "ZOHO_CLIENT_SECRET=$SEC"; echo "ZOHO_REDIRECT_URI=$REDIR"; echo "ZOHO_ALLOWED_DOMAINS=prowessiq.com"; } >> "$ENVF.tmp"
chmod 600 "$ENVF.tmp" && mv "$ENVF.tmp" "$ENVF"
echo "deliveriq.env updated (backup: $BK). Zoho lines: $(grep -c '^ZOHO_' "$ENVF"), secret length: ${#SEC}"

reload() { pm2 startOrReload "$BASE/app/scripts/ecosystem.config.js" --update-env >/dev/null; }
healthy() { for i in $(seq 1 15); do sleep 2; curl -fs "http://127.0.0.1:7010/api/health" >/dev/null && return 0; done; return 1; }
reload
if healthy && curl -fs http://127.0.0.1:7010/api/auth/options | grep -q '"zoho":true'; then
  pm2 save >/dev/null
  echo "ZOHO ON: health OK and the login page now shows 'Sign in with Zoho'."
else
  echo "Check FAILED - restoring the previous deliveriq.env"; cp -p "$BK" "$ENVF"; reload; healthy && echo "Restored." ; exit 1
fi
