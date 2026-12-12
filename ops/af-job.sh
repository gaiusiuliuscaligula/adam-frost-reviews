#!/usr/bin/env bash
# This is the sole privileged operation available to the Airflow worker.
set -eu
[[ $# == 1 ]] || exit 64
case "$1" in
  reviews|products|tags|prepare|classify|store|quality|exports|drafts|publish) ;;
  *) exit 64 ;;
esac
unit=af-job-$1.service
since=$(/usr/bin/date -u '+%Y-%m-%d %H:%M:%S UTC')
status=0
/usr/bin/systemctl start "$unit" || status=$?
/usr/bin/journalctl --sync
/usr/bin/journalctl -q --no-pager -u "$unit" --since "$since" --output=cat --grep='^AF_RESULT ' | /usr/bin/tail -1
exit "$status"
