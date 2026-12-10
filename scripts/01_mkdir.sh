#!/usr/bin/env bash
# DeliverIQ Enterprise - step 1: folders.   sudo bash 01_mkdir.sh
set -euo pipefail
BASE="${DELIVERIQ_BASE:-/u01/reactJS/deliveriq}"
case "$BASE" in /u01/python|/u01/python/*) echo "Refusing to install into /u01/python (the existing Python DeliverIQ lives there)."; exit 1;; esac
OWNER="${SUDO_USER:-$(whoami)}"
mkdir -p "$BASE"/{app,uploads,logs,backup}
chown -R "$OWNER":"$(id -gn "$OWNER")" "$BASE"
chmod 750 "$BASE/uploads"
ls -ld "$BASE" "$BASE"/*
echo "Owner: $OWNER   Next: bash 02_install.sh  (as $OWNER)"
