#!/usr/bin/env bash
# DeliverIQ Enterprise - step 2: install / upgrade the app.   bash 02_install.sh   (as the normal user, not root)
# Safe to re-run for upgrades: code is replaced; deliveriq.env, uploads and the database are kept.
#   bash 02_install.sh --upgrade   no questions, no sudo: used by the automatic GitHub deploy. Needs an existing
#                                  install. Updates tables first, reloads with no downtime, and puts the previous
#                                  version back by itself if the health check fails.
set -euo pipefail
UPGRADE=0; [ "${1:-}" = "--upgrade" ] && UPGRADE=1
BASE="${DELIVERIQ_BASE:-/u01/reactJS/deliveriq}"
case "$BASE" in /u01/python|/u01/python/*) echo "Refusing to install into /u01/python (the existing Python DeliverIQ lives there)."; exit 1;; esac
SRC="$(cd "$(dirname "$0")/.." && pwd)"
ENVF="$BASE/deliveriq.env"
APP_PORT=7010

[ -f "$SRC/server/src/index.js" ] || { echo "Run this from the unzipped deliveriq-ent/scripts folder"; exit 1; }
case "$SRC/" in "$BASE"/*) echo "Unzip the package OUTSIDE $BASE (e.g. /tmp/diq_ent), then run again."; exit 1;; esac
[ -d "$BASE/app" ] || { echo "Run 'sudo bash 01_mkdir.sh' first"; exit 1; }
command -v node >/dev/null || { echo "Node.js missing - run 'sudo bash 00_prereqs.sh' first"; exit 1; }
command -v pm2  >/dev/null || { echo "pm2 missing - run 'sudo bash 00_prereqs.sh' first"; exit 1; }

# ---- build (a Git checkout has no node_modules / dist: create them; rebuild when sources changed)
if [ ! -d "$SRC/server/node_modules" ] || [ "$SRC/server/package-lock.json" -nt "$SRC/server/node_modules/.package-lock.json" ]; then
  echo "Installing server packages (npm ci)..."; (cd "$SRC/server" && npm ci --omit=dev --no-audit --no-fund)
fi
if [ ! -f "$SRC/client/dist/index.html" ] || [ -n "$(find "$SRC/client/src" "$SRC/client/index.html" "$SRC/client/public" -newer "$SRC/client/dist/index.html" 2>/dev/null | head -1)" ]; then
  echo "Building the React app..."
  (cd "$SRC/client" && { [ -d node_modules ] && [ ! package-lock.json -nt node_modules/.package-lock.json ] || npm ci --no-audit --no-fund; } && npm run build)
fi

echo "Copying application to $BASE/app.new ..."
rm -rf "$BASE/app.new" && mkdir -p "$BASE/app.new"
cp -r "$SRC/server" "$SRC/db" "$SRC/nginx" "$SRC/scripts" "$BASE/app.new/"
mkdir -p "$BASE/app.new/client" && cp -r "$SRC/client/dist" "$BASE/app.new/client/"
( cd "$SRC" && git rev-parse --short HEAD 2>/dev/null || echo zip ) > "$BASE/app.new/VERSION"

# ---- automatic upgrade (GitHub deploy): no prompts, no sudo, rollback on failure
if [ "$UPGRADE" = "1" ]; then
  [ -f "$ENVF" ] || { echo "No $ENVF - do the first install with 'bash 02_install.sh' (without --upgrade)."; exit 1; }
  set -a; . "$ENVF"; set +a
  NP=${NGINX_PORT:-8085}
  echo "Updating database tables (adds only what is missing)..."
  ( cd "$BASE/app.new/server" && node scripts/setup.js ddl && node scripts/setup.js check && node scripts/setup.js seed ) \
    || { echo "Database step failed - live app NOT changed."; rm -rf "$BASE/app.new"; exit 1; }
  OLDV=$(cat "$BASE/app/VERSION" 2>/dev/null || echo previous)
  rm -rf "$BASE/app.old"; mv "$BASE/app" "$BASE/app.old"; mv "$BASE/app.new" "$BASE/app"
  healthy() {
    for i in $(seq 1 15); do
      sleep 2
      curl -fs "http://127.0.0.1:$APP_PORT/api/health" >/dev/null && curl -fs "http://127.0.0.1:$NP/api/health" >/dev/null && return 0
    done; return 1
  }
  pm2 startOrReload "$BASE/app/scripts/ecosystem.config.js" --update-env
  if healthy; then
    pm2 save >/dev/null
    echo "DEPLOYED version $(cat "$BASE/app/VERSION") (was $OLDV). Health OK on :$APP_PORT and :$NP"
    exit 0
  fi
  echo "Health check FAILED - recent errors:"; pm2 logs deliveriq --err --lines 40 --nostream 2>/dev/null || true
  echo "Rolling back to $OLDV ..."
  rm -rf "$BASE/app.failed"; mv "$BASE/app" "$BASE/app.failed"; mv "$BASE/app.old" "$BASE/app"
  pm2 startOrReload "$BASE/app/scripts/ecosystem.config.js" --update-env
  if healthy; then echo "ROLLED BACK - $OLDV is running again. The failed version is kept in $BASE/app.failed"
  else echo "ROLLBACK ALSO UNHEALTHY - check: pm2 logs deliveriq"; fi
  exit 1
fi

rm -rf "$BASE/app.old"; [ -d "$BASE/app/server" ] && mv "$BASE/app" "$BASE/app.old" || rm -rf "$BASE/app"
mv "$BASE/app.new" "$BASE/app"

# ---- configuration (asked once)
if [ ! -f "$ENVF" ]; then
  echo; echo "=== Database ==="
  echo "  1) Oracle Autonomous Database (ATP) with wallet"
  echo "  2) Oracle Base Database / DBCS (PDB, host:port/service)"
  read -rp "Choose 1 or 2: " DBTYPE
  DBCFG=""; WALPW=""
  if [ "$DBTYPE" = "1" ]; then
    read -rp "Full path of the wallet zip on this server (e.g. /home/oracle/Wallet_OCTANE.zip): " WZIP
    [ -f "$WZIP" ] || { echo "Wallet zip not found: $WZIP"; exit 1; }
    DBCFG="$BASE/wallet"; rm -rf "$DBCFG"; mkdir -p "$DBCFG"; unzip -q -o "$WZIP" -d "$DBCFG"; chmod 700 "$DBCFG"; chmod 600 "$DBCFG"/*
    [ -f "$DBCFG/tnsnames.ora" ] && [ -f "$DBCFG/ewallet.pem" ] || { echo "This zip is not an Autonomous Database wallet (tnsnames.ora / ewallet.pem missing)"; exit 1; }
    echo "Services in this wallet:"; grep -oE '^[a-z0-9_]+' "$DBCFG/tnsnames.ora" | sed 's/^/   /'
    DEF=$(grep -oE '^[a-z0-9_]+_tp\b' "$DBCFG/tnsnames.ora" | head -1)
    read -rp "Service to use [$DEF] (the _tp one is right for this app): " DBSVC; DBSVC=${DBSVC:-$DEF}
    read -rsp "Wallet password (the one you set when downloading the wallet): " WALPW; echo
    CONN="$DBSVC"
  else
    read -rp "DB host (private IP or hostname of the DBCS node): " DBHOST
    read -rp "DB port [1521]: " DBPORT; DBPORT=${DBPORT:-1521}
    read -rp "PDB service name (printed by 01_create_schema.sql): " DBSVC
    CONN="$DBHOST:$DBPORT/$DBSVC"
  fi
  echo "Password for the application DB user DELIVERIQ"
  echo "  (ATP: a NEW password, 12-30 chars, upper + lower case + number, no quotes;"
  echo "   DBCS: the password you gave in 01_create_schema.sql)"
  read -rsp "DELIVERIQ password: " DBPW; echo
  cat > "$ENVF" <<EOT
NODE_ENV=production
PORT=$APP_PORT
HOST=127.0.0.1
TZ=Asia/Kolkata
DB_DRIVER=oracle
DB_USER=deliveriq
DB_PASSWORD=$DBPW
DB_CONNECT_STRING=$CONN
DB_CONFIG_DIR=$DBCFG
DB_WALLET_PASSWORD=$WALPW
DB_POOL_MIN=2
DB_POOL_MAX=10
NGINX_PORT=8085
JWT_SECRET=$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')
COOKIE_SECURE=0
SESSION_HOURS=10
UPLOAD_DIR=$BASE/uploads
CLIENT_DIST=$BASE/app/client/dist
MAX_UPLOAD_MB=25
LLM_URL=http://127.0.0.1:11434
LLM_MODEL=qwen2.5:3b
EOT
  chmod 600 "$ENVF"
  NEW_ENV=1
fi
grep -q '^NGINX_PORT=' "$ENVF" || echo "NGINX_PORT=8085" >> "$ENVF"
set -a; . "$ENVF"; set +a

# ---- network check
if [ -n "${DB_CONFIG_DIR:-}" ]; then
  DBH=$(grep -i "^${DB_CONNECT_STRING} " -A0 "$DB_CONFIG_DIR/tnsnames.ora" | grep -oE 'host=[^)]+' | head -1 | cut -d= -f2)
  DBP=$(grep -i "^${DB_CONNECT_STRING} " "$DB_CONFIG_DIR/tnsnames.ora" | grep -oE 'port=[0-9]+' | head -1 | cut -d= -f2)
else
  DBH=${DB_CONNECT_STRING%%:*}; REST=${DB_CONNECT_STRING#*:}; DBP=${REST%%/*}
fi
if ! timeout 6 bash -c "</dev/tcp/$DBH/$DBP" 2>/dev/null; then
  echo "Cannot reach $DBH:$DBP from this server."
  echo "ATP: check outbound internet/NAT from this server (port 1522) and the database's Access Control List."
  echo "DBCS: allow TCP $DBP from this server's subnet in the OCI security list, and the DB node firewall."
  exit 1
fi
echo "Database reachable at $DBH:$DBP"

cd "$BASE/app/server"
# ---- ATP: create the application user once (needs the ADMIN password, which is not stored)
if [ -n "${DB_CONFIG_DIR:-}" ] && [ "${NEW_ENV:-0}" = "1" ]; then
  echo; echo "=== Creating database user DELIVERIQ on the Autonomous Database ==="
  node scripts/setup.js create-user || { echo "User creation failed. Fix the error above, delete $ENVF and run again."; exit 1; }
fi
# ---- tables (creates only what is missing; safe on every upgrade)
node scripts/setup.js ddl || { echo "Could not create tables - see the error above."; exit 1; }
node scripts/setup.js check
node scripts/setup.js seed
if [ "$(node scripts/setup.js users 2>/dev/null | tail -1)" = "0" ]; then
  echo; echo "=== Create the first Managing Director (MD) login ==="
  read -rp "MD full name : " MDNAME
  read -rp "MD email     : " MDEMAIL
  node scripts/setup.js create-md "$MDNAME" "$MDEMAIL"
fi

# ---- pm2
pm2 delete deliveriq >/dev/null 2>&1 || true
pm2 start "$BASE/app/scripts/ecosystem.config.js"
pm2 save >/dev/null
echo; echo "To start DeliverIQ automatically after a reboot, run the sudo command printed by:  pm2 startup systemd"

# ---- nginx (own port, never the default site; a failed test removes our file so other sites keep working)
NP=${NGINX_PORT:-8085}
if ss -ltnp 2>/dev/null | grep -q ":$NP " && ! grep -qs "listen $NP;" /etc/nginx/conf.d/deliveriq.conf; then
  echo "Port $NP is already used by another program. Set NGINX_PORT to a free port in $ENVF and run again."; exit 1
fi
sed "s/__PORT__/$NP/g" "$BASE/app/nginx/deliveriq.conf" > /tmp/deliveriq.nginx.conf
sudo cp /tmp/deliveriq.nginx.conf /etc/nginx/conf.d/deliveriq.conf
if command -v semanage >/dev/null 2>&1; then
  sudo semanage port -a -t http_port_t -p tcp "$NP" 2>/dev/null || sudo semanage port -m -t http_port_t -p tcp "$NP" 2>/dev/null || true
fi
if systemctl is-active --quiet firewalld; then sudo firewall-cmd --permanent --add-port="$NP"/tcp >/dev/null && sudo firewall-cmd --reload >/dev/null; fi
if sudo nginx -t 2>/tmp/nginx_t.log; then sudo systemctl reload nginx
else
  cat /tmp/nginx_t.log; sudo rm -f /etc/nginx/conf.d/deliveriq.conf
  echo "Nginx test failed - DeliverIQ's Nginx file was removed so your other sites are unaffected. Send the error above."; exit 1
fi

sleep 2
if curl -fs "http://127.0.0.1:$APP_PORT/api/health" >/dev/null && curl -fs "http://127.0.0.1:$NP/api/health" >/dev/null; then
  IP=$(hostname -I 2>/dev/null | awk '{print $1}')
  echo; echo "DeliverIQ Enterprise is running:  http://${IP:-<server-ip>}:$NP/   (open TCP $NP in the OCI security list)"
  echo "Logs: pm2 logs deliveriq    Status: pm2 status"
else
  echo "Not responding yet. Check: pm2 logs deliveriq --lines 50"
fi
