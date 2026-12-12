"""Provision local accounts without logging passwords or passing them in argv."""
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import shutil
import sqlite3
import subprocess
import sys

CONF = Path("/etc/adam-frost")
FLOW = Path("/var/lib/afflow/simple_auth_manager_passwords.json.generated")
ACCOUNTS = CONF / "accounts.json"
PSQL = ["runuser", "-u", "postgres", "--", "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-d", "adam_frost"]
OWNER, VIEWER = "owner@example.com", "reviewer@example.com"


def save(path, data, owner="root"):
    temp = path.with_suffix(path.suffix + ".new")
    temp.write_text(data)
    temp.chmod(0o600)
    shutil.chown(temp, user=owner, group=owner)
    os.replace(temp, path)


def password():
    return "Af7-" + secrets.token_urlsafe(24)


def verifier(value):
    salt = secrets.token_bytes(16)
    key = hashlib.pbkdf2_hmac("sha256", value.encode(), salt, 4096)
    stored = hashlib.sha256(hmac.digest(key, b"Client Key", "sha256")).digest()
    server = hmac.digest(key, b"Server Key", "sha256")
    def b64(data):
        return base64.b64encode(data).decode()
    return "SCRAM-SHA-256$4096:" + b64(salt) + "$" + b64(stored) + ":" + b64(server)


def configure():
    accounts = json.loads(ACCOUNTS.read_text()) if ACCOUNTS.exists() else {}
    ddl = []
    for role in ("af_manager", "af_reviewer"):
        exists = subprocess.check_output([*PSQL, "-c", f"SELECT 1 FROM pg_roles WHERE rolname='{role}'"]).strip()
        if exists and role not in accounts:
            raise RuntimeError("Existing unmanaged database role: " + role)
        accounts.setdefault(role, password())
        if not exists:
            ddl.append(f"CREATE ROLE {role};")
        ddl.append(f"ALTER ROLE {role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION "
                   f"NOBYPASSRLS PASSWORD '{verifier(accounts[role])}';")
    for key in (OWNER, VIEWER):
        accounts.setdefault(key, password())
    save(ACCOUNTS, json.dumps(accounts))
    subprocess.run([*PSQL, "--single-transaction"], input="\n".join(ddl), text=True, check=True)
    users = json.loads(FLOW.read_text()) if FLOW.exists() else {}
    for user in ("admin", "reviewer"):
        users.setdefault(user, password())
    save(FLOW, json.dumps(users), "afflow")
    for filename, settings in [
        ("web.env", {"WEB_READER_USER": "reviewer", "WEB_READER_PASSWORD": password()}),
        ("airflow.env", {"AIRFLOW__CORE__SIMPLE_AUTH_MANAGER_USERS": "admin:admin,reviewer:viewer",
                         "AIRFLOW__CORE__SIMPLE_AUTH_MANAGER_ALL_ADMINS": "False"}),
    ]:
        path = CONF / filename
        values = dict(s.split("=", 1) for s in path.read_text().splitlines() if s)
        if filename == "web.env":
            settings.update(values)
        values.update(settings)
        save(path, "".join(f"{key}={value}\n" for key, value in values.items()))


def setup_pgadmin(directory):
    accounts = json.loads(ACCOUNTS.read_text())
    program = """import json, os, runpy, sys
args, env = json.load(sys.stdin)
os.environ.update(env)
sys.argv = ['setup.py', *args]
runpy.run_path('setup.py', run_name='__main__')
"""
    def cli(*args, **env):
        p = subprocess.run(["runuser", "-u", "afpgadmin", "--",
                            "/opt/adam-frost/pgadmin-env/bin/python", "-c", program],
                           cwd=directory, text=True, input=json.dumps([args, env]), capture_output=True)
        if p.returncode:
            raise RuntimeError("pgAdmin setup failed: " + args[0])
    home = Path("/var/lib/afpgadmin")
    cli("setup-db", PGADMIN_SETUP_EMAIL=OWNER, PGADMIN_SETUP_PASSWORD=accounts[OWNER])
    db = sqlite3.connect(f"file:{home}/pgadmin4.db?mode=ro", uri=True)
    def uid(user):
        return db.execute("SELECT id FROM user WHERE email=?", (user,)).fetchone()
    if not uid(VIEWER):
        cli("add-user", VIEWER, accounts[VIEWER], "--role", "User", "--active")
    for email, role in ((OWNER, "af_manager"), (VIEWER, "af_reviewer")):
        def registered():
            return db.execute("SELECT 1 FROM server WHERE user_id=? AND name=? AND username=?",
                              (uid(email)[0], "Adam Frost", role)).fetchone()
        if not registered():
            server = {"Name": "Adam Frost", "Group": "Servers", "Host": "127.0.0.1", "Port": 5432,
                      "MaintenanceDB": "adam_frost", "Username": role, "DBRestriction": "adam_frost",
                      "DBRestrictionType": "databases", "ConnectionParameters": {"sslmode": "prefer"}}
            path = home / "registration.json"
            save(path, json.dumps({"Servers": {"1": server}}), "afpgadmin")
            cli("load-servers", str(path), "--user", email)
            if not registered():
                raise RuntimeError("pgAdmin server registration failed")
    db.close()


if __name__ == "__main__":
    os.umask(0o077)
    if len(sys.argv) > 1:
        setup_pgadmin(sys.argv[1])
    else:
        configure()
