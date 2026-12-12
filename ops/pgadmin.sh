#!/usr/bin/env bash
set -euo pipefail
umask 022
envdir=/opt/adam-frost/pgadmin-env
test -x "$envdir/bin/python" || python3 -m venv "$envdir"
"$envdir/bin/pip" --disable-pip-version-check -q install 'pgadmin4==9.20' 'gunicorn>=23,<28'
id afpgadmin &>/dev/null || useradd --system --user-group --home-dir /var/lib/afpgadmin --create-home --shell /usr/sbin/nologin afpgadmin
install -d -m 700 -o afpgadmin -g afpgadmin /var/lib/afpgadmin
dir=$(echo "$envdir"/lib/python*/site-packages/pgadmin4)
cat > "$dir/config_local.py" <<EOF
SERVER_MODE = True
DATA_DIR = '/var/lib/afpgadmin'
SQLITE_PATH = DATA_DIR + '/pgadmin4.db'
SESSION_DB_PATH = DATA_DIR + '/sessions'
STORAGE_DIR = DATA_DIR + '/storage'
LOG_FILE = DATA_DIR + '/pgadmin4.log'
SESSION_COOKIE_SECURE = True
SESSION_COOKIE_SAMESITE = 'Strict'
ENHANCED_COOKIE_PROTECTION = True
ALLOW_SAVE_PASSWORD = False
SUPPORT_SSH_TUNNEL = False
ENABLE_PSQL = False
UPGRADE_CHECK_ENABLED = False
ALLOWED_HOSTS = ['$1', '127.0.0.1', 'localhost']
EOF
python3 "$(dirname "$0")/accounts.py" "$dir"
cat > /etc/systemd/system/af-pgadmin.service <<EOF
[Unit]
Description=Adam Frost pgAdmin
After=postgresql.service network.target
[Service]
User=afpgadmin
Group=afpgadmin
WorkingDirectory=$dir
Environment=PYTHONDONTWRITEBYTECODE=1
ExecStart=$envdir/bin/gunicorn --workers 1 --threads 4 --timeout 90 --bind 127.0.0.1:5050 pgAdmin4:app
Restart=on-failure
RestartSec=5
UMask=0077
PrivateTmp=true
ProtectHome=true
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/afpgadmin
IPAddressDeny=any
IPAddressAllow=127.0.0.1
MemoryMax=768M
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable af-pgadmin
systemctl restart af-pgadmin
