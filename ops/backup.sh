#!/usr/bin/env bash
# Linux / PostgreSQL on the Adam Frost VPS. Install as root, run as postgres.
set -euo pipefail
export LC_ALL=C
umask 077

directory=/var/backups/adam-frost
installed=/usr/local/libexec/adam-frost-backup
unit=af-pg-backup

if [[ ${1:-run} == install ]]; then
    [[ $EUID == 0 ]] || { echo 'Installation requires root.' >&2; exit 1; }
    install -d -m 0755 /usr/local/libexec
    install -d -m 0700 -o postgres -g postgres "$directory"
    if ! [[ "$0" -ef "$installed" ]]; then
        install -m 0755 -o root -g root "$0" "$installed.new"
        mv -fT "$installed.new" "$installed"
    fi
    units=/etc/systemd/system
    cat > "$units/$unit.service.new" <<EOF
[Unit]
Description=Back up the Adam Frost PostgreSQL database
After=postgresql.service
[Service]
Type=oneshot
User=postgres
Group=postgres
ExecStart=/bin/bash $installed run
UMask=0077
Nice=10
IOSchedulingClass=best-effort
IOSchedulingPriority=7
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=$directory
EOF
    cat > "$units/$unit.timer.new" <<EOF
[Unit]
Description=Daily Adam Frost database backup
[Timer]
OnCalendar=*-*-* 02:20:00 UTC
Persistent=true
[Install]
WantedBy=timers.target
EOF
    for suffix in service timer; do
        chmod 0644 "$units/$unit.$suffix.new"
        mv -fT "$units/$unit.$suffix.new" "$units/$unit.$suffix"
    done
    systemctl daemon-reload
    systemctl enable --now "$unit.timer"
    systemctl restart "$unit.timer"
    systemctl start "$unit.service"
    exit
fi

[[ ${1:-run} == run ]] || { echo 'Usage: backup.sh install|run' >&2; exit 2; }
cd -- "$directory"
exec 9>.backup.lock
flock -w 300 9
target="adam_frost-$(date -u +%F).dump"
partial=$(mktemp .adam_frost-XXXXXXXX.partial)
trap 'rm -f -- "$partial"' EXIT
pg_dump --host=/var/run/postgresql --no-password --dbname=adam_frost \
    --format=custom --compress=3 --file="$partial"
pg_restore --list "$partial" > /dev/null
mv -fT -- "$partial" "$target"

# One archive per UTC date. Only prune matching regular files after publication.
shopt -s nullglob
snapshots=(adam_frost-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].dump)
for ((i = 0; i < ${#snapshots[@]} - 7; i++)); do
    [[ -f ${snapshots[i]} && ! -L ${snapshots[i]} ]] && rm -- "${snapshots[i]}"
done
printf 'Verified %s/%s\n' "$directory" "$target"
