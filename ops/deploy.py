"""Publish this project to its dedicated VPS using the owner's temporary SSH login."""
import argparse
import hashlib
import io
from pathlib import Path
import re
import subprocess
import tarfile
import ipaddress
import os

ROOT = Path(__file__).resolve().parent.parent
HOSTFILE = ROOT / ".local" / "server-ip"
IP = str(ipaddress.IPv4Address(os.environ.get("AF_SERVER_IP") or
                             (HOSTFILE.read_text().strip() if HOSTFILE.exists() else "")))
SSH = ["ssh", "-i", ".local/deploy_ed25519", "-o", "IdentitiesOnly=yes", "-o",
       "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile=.local/known_hosts",
       "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "root@" + IP]


def remote(command, data=None):
    subprocess.run([*SSH, command], cwd=ROOT, input=data, check=True)


def provision_secrets(sheets_only=False):
    config = {"sheets.env": ("PRODUCTS_SHEET_ID", "PRODUCTS_SHEET_GID", "TAGS_SHEET_ID", "TAGS_SHEET_GID")}
    if not sheets_only:
        config.update({"wb.env": ("WB_TOKEN",), "model.env": ("OPENAI_API_KEY",)})
    contents = {}
    for filename, variables in config.items():
        lines = []
        for key in variables:
            value = os.environ[key]
            if not re.fullmatch(r"[a-zA-Z0-9_.=/+-]+", value):
                raise ValueError(f"Invalid value for {key}")
            lines.append(f"{key}={value}\n")
        contents[filename] = "".join(lines).encode()
    for filename, data in contents.items():
        remote("umask 077; install -d -m 700 /etc/adam-frost && "
               f"cat > /etc/adam-frost/{filename}.new && "
               f"mv /etc/adam-frost/{filename}.new /etc/adam-frost/{filename}", data)


def publish(app_only=False):
    files = sorted([*ROOT.glob("app/*.py"), *ROOT.glob("dags/*.py"), *ROOT.glob("sql/*.sql"),
                    *ROOT.glob("web/*.html"), *ROOT.glob("web/*.css"), *ROOT.glob("web/*.js"),
                    *ROOT.glob("web/*.woff2"), ROOT / "web/Inter-OFL.txt",
                    *ROOT.glob("ops/*.sh"), *ROOT.glob("ops/*.sql"), ROOT / "ops/accounts.py", ROOT / "ops/relabel.py", ROOT / "ops/requirements.txt"])
    digest = hashlib.sha256()
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w:gz") as tar:
        for path in files:
            name = path.relative_to(ROOT).as_posix()
            data = path.read_bytes()
            if path.suffix != ".woff2":
                data = data.replace(b"\r\n", b"\n")
            digest.update(name.encode() + b"\0" + data)
            entry = tarfile.TarInfo(name)
            entry.mtime = int(path.stat().st_mtime)
            entry.size = len(data)
            entry.mode = 0o644
            tar.addfile(entry, io.BytesIO(data))
    dest = "/opt/adam-frost/releases/" + digest.hexdigest()[:16]
    remote(f"install -d -m 755 {dest} && tar xzf - -C {dest}", stream.getvalue())
    if app_only:
        remote(f"set -e; for f in {dest}/sql/*.sql {dest}/ops/grants.sql; do "
               "runuser -u postgres -- psql -Xq --single-transaction -v ON_ERROR_STOP=1 "
               '-d adam_frost -f "$f"; done; '
               f"ln -sfn {dest} /opt/adam-frost/.next && "
               "mv -Tf /opt/adam-frost/.next /opt/adam-frost/current && "
               f"bash {dest}/ops/install-jobs.sh && systemctl restart af-web")
        return
    command = f"/bin/bash {dest}/ops/install.sh {IP}"
    remote("install -m 600 /dev/null /var/log/adam-frost-install.log && " +
           command + " > /var/log/adam-frost-install.log 2>&1; "
           "result=$?; tail -20 /var/log/adam-frost-install.log; exit $result")


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("--configure", action="store_true", help="Upload API and spreadsheet settings")
    args.add_argument("--sheets-only", action="store_true", help="Update spreadsheet settings only")
    args.add_argument("--app-only", action="store_true", help="Update code and SQL on an installed host")
    options = args.parse_args()
    if options.configure or options.sheets_only:
        provision_secrets(options.sheets_only)
    publish(options.app_only)
