#!/usr/bin/env bash
# DeliverIQ Enterprise - step 0: install Node.js 22 LTS, pm2 and Nginx on the APPLICATION server.
# Run once:  sudo bash 00_prereqs.sh
set -euo pipefail
RUN_USER="${SUDO_USER:-$(whoami)}"
[ "$(id -u)" = "0" ] || { echo "Run with sudo"; exit 1; }
. /etc/os-release; echo "OS: $PRETTY_NAME"

# ---- Node.js 22
if command -v node >/dev/null 2>&1 && node -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)'; then
  echo "Node.js $(node -v) already installed - keeping it."
else
  if dnf module list nodejs 2>/dev/null | grep -qE '^nodejs\s+22'; then
    dnf -y module reset nodejs && dnf -y module enable nodejs:22 && dnf -y install nodejs
  else
    echo "Using NodeSource repository for Node.js 22..."
    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
    dnf -y install nodejs
  fi
fi
echo "node $(node -v)  npm $(npm -v)"

command -v unzip >/dev/null 2>&1 || dnf -y install unzip

# ---- pm2 (process manager, restarts the app and starts it on boot)
command -v pm2 >/dev/null 2>&1 || npm install -g pm2
echo "pm2 $(pm2 -v)"

# ---- Nginx (front door on port 80, HTTPS later)
rpm -q nginx >/dev/null 2>&1 || dnf -y install nginx
systemctl enable --now nginx

# ---- SELinux: allow Nginx to talk to the Node app on 127.0.0.1:7010
if command -v getenforce >/dev/null 2>&1 && [ "$(getenforce)" != "Disabled" ]; then
  setsebool -P httpd_can_network_connect 1
fi
# ---- firewall
if systemctl is-active --quiet firewalld; then
  firewall-cmd --permanent --add-service=http >/dev/null; firewall-cmd --permanent --add-service=https >/dev/null; firewall-cmd --reload >/dev/null
  echo "firewalld: http/https opened"
fi
echo
echo "Done. Next (as $RUN_USER):  sudo bash 01_mkdir.sh   then   bash 02_install.sh"
echo "Also open TCP 80 (and later 443) in the OCI security list / NSG of the application server's subnet."
