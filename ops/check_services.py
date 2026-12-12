"""Check external links and viewer privileges after at least one successful DAG run."""
import json
import subprocess
from urllib.parse import quote
from urllib.request import Request, urlopen

from access_files import IP, ROOT, SSH, get_logins


def fetch(url, headers=None, body=None):
    data = json.dumps(body).encode() if body else None
    headers = dict(headers or {})
    if data:
        headers["Content-Type"] = "application/json"
    request = Request(url, data=data, headers=headers)
    with urlopen(request, timeout=30) as result:
        return result.read()


def check_airflow(logins):
    host = f"https://{IP}:8443"
    fetch(host + "/auth/login")
    api = host + "/api/v2/dags/adam_frost_reviews"
    for user in ("admin", "reviewer"):
        data = fetch(host + "/auth/token", body={"username": user, "password": logins[user]})
        headers = {"Authorization": "Bearer " + json.loads(data)["access_token"], "Accept": "application/json"}
        if json.loads(fetch(api, headers))["is_paused"]:
            raise RuntimeError("DAG is paused")
    # The remaining checks deliberately use the viewer's token.
    expected = {"reviews", "products", "tags", "prepare", "classify", "store", "quality", "exports",
                "drafts", "publish"}
    tasks = json.loads(fetch(api + "/tasks", headers))["tasks"]
    if {row["task_id"] for row in tasks} != expected:
        raise RuntimeError("Unexpected task graph")
    runs = json.loads(fetch(api + "/dagRuns?order_by=-start_date&limit=5", headers))["dag_runs"]
    latest = next(row for row in runs if row["state"] not in ("running", "queued"))
    print("Last finished run:", latest["dag_run_id"], latest["state"])
    url = api + "/dagRuns/" + quote(latest["dag_run_id"], safe="")
    instances = json.loads(fetch(url + "/taskInstances", headers))["task_instances"]
    if {row["task_id"] for row in instances if row["state"] == "success"} != expected:
        raise RuntimeError("Not all scheduled tasks succeeded")
    for row in instances:
        log_url = url + "/taskInstances/{task_id}/logs/{try_number}".format(**row)
        if b"AF_RESULT " not in fetch(log_url, headers):
            raise RuntimeError("Task counters not found: " + row["task_id"])
    print(f"Viewer can read the DAG and all {len(expected)} logs.")


def check_database():
    # Database credentials stay on the server. Use TCP with PostgreSQL authentication like pgAdmin.
    script = """
import json
from pathlib import Path
import psycopg
passwords = json.loads(Path('/etc/adam-frost/accounts.json').read_text())
for user in ['af_manager', 'af_reviewer']:
    with psycopg.connect(host='127.0.0.1', dbname='adam_frost', user=user,
                         password=passwords[user], connect_timeout=10) as db:
        if user == 'af_reviewer':
            flags = db.execute('''SELECT current_setting('transaction_read_only'),
                has_schema_privilege('raw','USAGE'), has_table_privilege('ref.products','UPDATE'),
                has_table_privilege('ai.classifications','INSERT'),
                has_table_privilege('ref.tags','DELETE')''').fetchone()
            if flags != ('on', False, False, False, False):
                raise RuntimeError('Unexpected viewer permissions')
        quality = db.execute('SELECT reviews,review_tags,duplicate_reviews,duplicate_tags,unknown_tags,pending FROM mart.pipeline_quality').fetchone()
        print(user, 'reviews, links, duplicate reviews, duplicate links, unknown, pending:', quality)
        if any(quality[2:5]):
            raise RuntimeError('Invalid pipeline output')
"""
    subprocess.run([*SSH, "/opt/adam-frost/app-env/bin/python -"], cwd=ROOT, input=script.encode(),
                   check=True, timeout=60)


if __name__ == "__main__":
    fetch(f"https://{IP}:8444/")
    check_airflow(get_logins())
    check_database()
