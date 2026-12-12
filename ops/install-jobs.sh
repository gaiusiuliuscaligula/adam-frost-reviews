#!/usr/bin/env bash
# Reinstall just the short-lived workers and the local credential broker.
set -euo pipefail
umask 077
root=/opt/adam-frost
conf=/etc/adam-frost
release=$(cd "$(dirname "$0")/.." && pwd)
id afkey >/dev/null 2>&1 || useradd --system --user-group --home-dir /var/lib/af-wb --no-create-home --shell /usr/sbin/nologin afkey
id afpublish >/dev/null 2>&1 || useradd --system --user-group --no-create-home --shell /usr/sbin/nologin afpublish
cat >/etc/systemd/system/af-wb-keys.service <<EOF
[Unit]
Description=Adam Frost WB key management
After=network-online.target
[Service]
User=afkey
Group=afweb
WorkingDirectory=$root/current
EnvironmentFile=$conf/wb.env
Environment=PYTHONDONTWRITEBYTECODE=1
RuntimeDirectory=af-wb
RuntimeDirectoryMode=0750
StateDirectory=af-wb
StateDirectoryMode=0700
LimitCORE=0
ExecStart=$root/app-env/bin/python -m app.wb_keys
UMask=0077
Restart=on-failure
RestartSec=2
PrivateTmp=true
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
[Install]
WantedBy=multi-user.target
EOF
write_job() {
  local job=$1 user=$2 settings=$3 command=$4
  cat > "/etc/systemd/system/af-job-$job.service" <<EOF
[Unit]
Description=Adam Frost $job
After=postgresql.service network-online.target
[Service]
Type=oneshot
User=$user
Group=$user
WorkingDirectory=$root/current
Environment=DATABASE_URL=postgresql:///adam_frost
Environment=AGENT_DATABASE_URL=postgresql:///adam_frost
Environment=PYTHONDONTWRITEBYTECODE=1
$settings
ExecStart=$root/app-env/bin/python -m $command
TimeoutStartSec=8min
LimitCORE=0
UMask=0077
PrivateTmp=true
NoNewPrivileges=true
EOF
}
wb_files="EnvironmentFile=$conf/wb.env
EnvironmentFile=-/var/lib/af-wb/key.env"
write_job reviews afingest "$wb_files" 'app.job reviews'
for name in products tags; do
  write_job "$name" afingest "EnvironmentFile=$conf/sheets.env" "app.job $name"
done
write_job prepare afagent '' 'app.job prepare'
write_job classify afagent "EnvironmentFile=$conf/model.env" 'app.job classify'
write_job store afagent '' 'app.job store'
write_job quality afexport '' 'app.job quality'
write_job exports afexport '' 'app.job exports'
write_job drafts afweb "EnvironmentFile=$conf/model.env" 'app.job drafts'
write_job publish afpublish "$wb_files" 'app.job publish'
install -m 755 -o root -g root "$release/ops/af-job.sh" /usr/local/bin/af-job
systemctl daemon-reload
systemctl enable af-wb-keys.service
systemctl restart af-wb-keys.service
for _ in {1..40}; do
  if [[ -S /run/af-wb/keys.sock ]] && systemctl is-active --quiet af-wb-keys.service; then exit 0; fi
  sleep .25
done
echo "WB credential service did not become ready" >&2
exit 1
