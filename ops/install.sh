#!/usr/bin/env bash
# Run as root on the project's Ubuntu 24.04 VPS, after uploading the release.
set -euo pipefail
umask 022
export DEBIAN_FRONTEND=noninteractive
root=/opt/adam-frost
release=$(cd "$(dirname "$0")/.." && pwd)
conf=/etc/adam-frost
public_ip=${1:?public IPv4 required}
[[ $public_ip =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]
[[ $(id -u) == 0 && -f /etc/os-release ]]
. /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 24.04 ]]
if ! command -v psql >/dev/null || ! command -v nginx >/dev/null; then
  apt-get -qq update
  apt-get install -y -qq postgresql nginx python3-venv sudo ca-certificates curl
fi
systemctl enable --now postgresql
install -d -m 755 "$root"
install -d -m 700 "$conf"
for name in afingest afagent afweb afflow afexport; do
  id "$name" >/dev/null 2>&1 || useradd --system --user-group --home-dir "/var/lib/$name" --create-home --shell /usr/sbin/nologin "$name"
done
install -d -m 700 -o afflow -g afflow /var/lib/afflow
install -d -m 700 -o afexport -g afexport /var/lib/af-exports
# A small swap file keeps the scheduler alive during brief peaks on the 4 GB plan.
if [[ $(awk '/SwapTotal/{print $2}' /proc/meminfo) -eq 0 ]]; then
  if [[ ! -e /var/swap-adam-frost ]]; then
    install -m 600 /dev/null /var/swap-adam-frost
    fallocate -l 2G /var/swap-adam-frost
    mkswap /var/swap-adam-frost >/dev/null
  fi
  swapon /var/swap-adam-frost
  grep -q '^/var/swap-adam-frost ' /etc/fstab || echo '/var/swap-adam-frost none swap sw 0 0' >> /etc/fstab
fi
for env in app-env flow-env cert-env; do
  test -x "$root/$env/bin/python" || python3 -m venv "$root/$env"
done
"$root/app-env/bin/pip" --disable-pip-version-check -q install -r "$release/ops/requirements.txt"
airflow_version=3.4.0
if ! "$root/flow-env/bin/python" -c "from airflow import __version__; import psycopg2, asyncpg; assert __version__ == '$airflow_version'" 2>/dev/null; then
  "$root/flow-env/bin/pip" --disable-pip-version-check -q install "apache-airflow==$airflow_version" psycopg2-binary asyncpg \
    --constraint "https://raw.githubusercontent.com/apache/airflow/constraints-$airflow_version/constraints-3.12.txt"
fi
"$root/cert-env/bin/pip" --disable-pip-version-check -q install 'certbot>=5.4,<7'
# Virtual environments only contain vendor packages and must be usable by service users.
if ! runuser -u afweb -- "$root/app-env/bin/python" -c 'import fastapi,psycopg'; then
  chmod -R a+rX "$root/app-env"
fi
umask 077
if [[ ! -s $conf/web.env ]]; then
  printf 'WEB_USER=adamfrost\nWEB_PASSWORD=%s\n' "$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')" > "$conf/web.env"
fi
if [[ ! -s $conf/airflow.env ]]; then
  cat > "$conf/airflow.env" <<EOF
AIRFLOW_HOME=/var/lib/afflow
AIRFLOW__CORE__DAGS_FOLDER=$root/current/dags
AIRFLOW__CORE__LOAD_EXAMPLES=False
AIRFLOW__CORE__EXECUTOR=LocalExecutor
AIRFLOW__CORE__PARALLELISM=1
AIRFLOW__CORE__MAX_ACTIVE_TASKS_PER_DAG=1
AIRFLOW__CORE__MAX_ACTIVE_RUNS_PER_DAG=1
AIRFLOW__DATABASE__SQL_ALCHEMY_CONN=postgresql+psycopg2:///af_airflow
AIRFLOW__DATABASE__SQL_ALCHEMY_POOL_SIZE=2
AIRFLOW__DATABASE__SQL_ALCHEMY_MAX_OVERFLOW=2
AIRFLOW__DAG_PROCESSOR__PARSING_PROCESSES=1
AIRFLOW__DAG_PROCESSOR__MIN_FILE_PROCESS_INTERVAL=90
AIRFLOW__CORE__EXECUTION_API_SERVER_URL=http://127.0.0.1:8080/execution/
AIRFLOW__API_AUTH__JWT_SECRET=$(python3 -c 'import secrets; print(secrets.token_hex(32))')
AIRFLOW__API__SECRET_KEY=$(python3 -c 'import secrets; print(secrets.token_hex(32))')
AIRFLOW__CORE__FERNET_KEY=$(python3 -c 'import base64,os; print(base64.urlsafe_b64encode(os.urandom(32)).decode())')
AIRFLOW__CORE__DAGS_ARE_PAUSED_AT_CREATION=False
EOF
fi
umask 022
for cfg in wb model sheets; do test -s "$conf/$cfg.env"; done
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -q -f "$release/ops/roles.sql"
python3 "$release/ops/accounts.py"
for file in "$release"/sql/*.sql "$release/ops/grants.sql"; do
  runuser -u postgres -- psql -X --single-transaction -v ON_ERROR_STOP=1 -q -d adam_frost -f "$file"
done
bash "$release/ops/pgadmin.sh" "$public_ip"
# Switch the task definitions only when the previous run has finished.
if systemctl is-active --quiet af-airflow-scheduler; then
  running=$(runuser -u postgres -- psql -XAt -d af_airflow -c "SELECT count(*) FROM dag_run WHERE state IN ('running','queued')")
  if [[ $running != 0 ]]; then echo "Airflow run active, retry after completion"; exit 1; fi
  systemctl stop af-airflow-scheduler af-airflow-processor
fi
ln -sfn "$release" "$root/.next"
mv -Tf "$root/.next" "$root/current"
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
UMask=0077
PrivateTmp=true
NoNewPrivileges=true
EOF
}
write_job reviews afingest "EnvironmentFile=$conf/wb.env" 'app.job reviews'
for name in products tags; do
  write_job "$name" afingest "EnvironmentFile=$conf/sheets.env" "app.job $name"
done
write_job prepare afagent '' 'app.job prepare'
write_job classify afagent "EnvironmentFile=$conf/model.env" 'app.job classify'
write_job store afagent '' 'app.job store'
write_job quality afexport '' 'app.job quality'
write_job exports afexport '' 'app.job exports'
install -m 755 -o root -g root "$release/ops/af-job.sh" /usr/local/bin/af-job
cat >/etc/sudoers.d/adam-frost-jobs <<'EOF'
afflow ALL=(root) NOPASSWD: /usr/local/bin/af-job
EOF
chmod 440 /etc/sudoers.d/adam-frost-jobs
visudo -cf /etc/sudoers.d/adam-frost-jobs >/dev/null
cat >/etc/systemd/system/af-web.service <<EOF
[Unit]
Description=Adam Frost review website
After=postgresql.service network.target
[Service]
User=afweb
Group=afweb
WorkingDirectory=$root/current
EnvironmentFile=$conf/web.env
EnvironmentFile=$conf/model.env
Environment=WEB_DATABASE_URL=postgresql:///adam_frost
Environment=AGENT_DATABASE_URL=postgresql:///adam_frost
Environment=PYTHONDONTWRITEBYTECODE=1
ExecStart=$root/app-env/bin/uvicorn app.web:app --host 127.0.0.1 --port 8784 --proxy-headers --forwarded-allow-ips 127.0.0.1 --no-access-log
Restart=on-failure
PrivateTmp=true
NoNewPrivileges=true
[Install]
WantedBy=multi-user.target
EOF
for name in api scheduler processor; do
  case "$name" in
    api) args='api-server --host 127.0.0.1 --port 8080 --workers 1 --proxy-headers';;
    processor) args='dag-processor';;
    scheduler) args='scheduler --skip-serve-logs';;
  esac
  cat > "/etc/systemd/system/af-airflow-$name.service" <<EOF
[Unit]
Description=Adam Frost Airflow $name
After=postgresql.service network.target
[Service]
User=afflow
Group=afflow
EnvironmentFile=$conf/airflow.env
WorkingDirectory=/var/lib/afflow
ExecStart=$root/flow-env/bin/airflow $args
Restart=on-failure
RestartSec=5
TimeoutStopSec=90
[Install]
WantedBy=multi-user.target
EOF
done
systemctl daemon-reload
(
  set -a; . "$conf/airflow.env"; set +a
  cd /var/lib/afflow
  runuser -u afflow -- "$root/flow-env/bin/airflow" db migrate
)
systemctl enable af-web af-airflow-api af-airflow-processor af-airflow-scheduler
systemctl restart af-web af-airflow-api af-airflow-processor
for i in {1..90}; do
  curl -fsS http://127.0.0.1:8080/auth/login >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS http://127.0.0.1:8080/auth/login >/dev/null
systemctl restart af-airflow-scheduler
bash "$release/ops/https.sh" "$public_ip"
bash "$release/ops/review-https.sh" "$public_ip"
bash "$release/ops/backup.sh" install
echo INSTALL_COMPLETE
