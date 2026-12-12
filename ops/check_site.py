"""Verify the public HTTPS site. Save login on the owner's workstation only if requested."""
import argparse
import base64
import json
import os
import subprocess
from http.cookiejar import CookieJar
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import HTTPCookieProcessor, Request, build_opener, urlopen

from deploy import IP, ROOT, SSH


def expect_denied(client, request, status):
    try:
        with client.open(request, timeout=20):
            raise RuntimeError(f"Access should have been denied (expected {status})")
    except HTTPError as exc:
        if exc.code != status:
            raise
        exc.close()


def verify_role(base, user, password, can_edit):
    token = base64.b64encode(f"{user}:{password}".encode()).decode()
    auth = {"Authorization": "Basic " + token}
    client = build_opener(HTTPCookieProcessor(CookieJar()))
    with client.open(base + "/", timeout=20) as first:
        if first.url != base + "/login" or 'name="password"' not in first.read().decode():
            raise RuntimeError("Browser login form missing")
    expect_denied(client, base + "/api/dashboard", 401)
    form = urlencode({"username": user, "password": password}).encode()
    with client.open(Request(base + "/login", data=form, headers={"Origin": base}),
                     timeout=30) as landing:
        if landing.url != base + "/" or "Сводка" not in landing.read().decode():
            raise RuntimeError("Form login failed")
    with client.open(base + "/api/dashboard", timeout=60) as logged_in:
        dashboard = json.load(logged_in)
        if "models" not in dashboard or dashboard.get("can_edit") is not can_edit:
            raise RuntimeError("Unexpected browser permissions")
    if not can_edit:
        # An invalid payload cannot save or generate a real draft, even if the guard regresses.
        path = base + "/api/replies/check-readonly/draft"
        headers = {"Content-Type": "application/json", "Origin": base}
        expect_denied(client, Request(path, data=b"{}", headers=headers), 403)
        expect_denied(build_opener(), Request(path, data=b"{}", headers={**headers, **auth}), 403)
        expect_denied(client, base + "/api/reply-settings", 403)
        for path in ("/api/wb-key", "/api/reply-examples/check-readonly"):
            expect_denied(client, Request(base + path, data=b"{}", headers=headers, method="PUT"), 403)
    else:
        with client.open(base + "/api/reply-settings", timeout=30) as response:
            config = json.load(response)
        if set(config["wb"]) != {"status", "can_publish", "expires_at"}:
            raise RuntimeError("Unexpected key metadata")
        if config["wb"]["can_publish"] and config["wb"]["status"] != "write":
            raise RuntimeError("Unexpected publication rights")
    with client.open(Request(base + "/logout", data=b"", headers={"Origin": base}), timeout=20) as logout:
        if logout.url != base + "/login":
            raise RuntimeError("Form logout failed")
    expect_denied(client, base + "/api/dashboard", 401)

    def get(path):
        with urlopen(Request(base + path, headers=auth), timeout=60) as response:
            return response.read()

    page = get("/").decode()
    for label in ("Adam Frost", "Сводка", "Динамика", "Автоответы", "Скачать CSV"):
        if label not in page:
            raise RuntimeError("Missing site element: " + label)
    replies = json.loads(get("/api/replies"))
    if replies.get("can_edit") is not can_edit:
        raise RuntimeError("Unexpected Basic permissions")
    return token, dashboard, replies


def check(save, verify_draft):
    command = "grep -E '^WEB_(READER_)?(USER|PASSWORD)=' /etc/adam-frost/web.env"
    fields = subprocess.check_output([*SSH, command], cwd=ROOT, text=True)
    login = dict(line.split("=", 1) for line in fields.splitlines() if line)
    base = "https://" + IP
    token, dashboard, replies = verify_role(base, login["WEB_USER"], login["WEB_PASSWORD"], True)
    reader = bool(login.get("WEB_READER_USER") or login.get("WEB_READER_PASSWORD"))
    if reader:
        if not login.get("WEB_READER_USER") or not login.get("WEB_READER_PASSWORD"):
            raise RuntimeError("Incomplete site reader credentials")
        verify_role(base, login["WEB_READER_USER"], login["WEB_READER_PASSWORD"], False)
    if verify_draft:
        # This manual request never enters the automatic publication queue.
        item = next((r for r in replies["reviews"] if r.get("body")), None)
        if item is None:
            item = next(r for r in replies["reviews"] if any(r.get(k) for k in ("review_text","pros","cons")))
            path = base + "/api/replies/" + quote(item["feedback_id"], safe="") + "/draft"
            data = json.dumps({"source_hash": item["input_hash"], "revision": item["revision"]}).encode()
            headers = {"Authorization": "Basic " + token, "Content-Type": "application/json", "Origin": base}
            with urlopen(Request(path, data=data, headers=headers), timeout=150) as response:
                draft = json.load(response)
            if not draft.get("body") or not draft.get("revision"):
                raise RuntimeError("Draft was not saved")
            print("Private draft generated and saved")
        else:
            print("Saved draft exists")
    print(json.dumps({
        "https": 200, "anonymous": 401, "reader_write": 403 if reader else "not configured",
        "models": len(dashboard["models"]),
        "tags": len(dashboard["tags"]), "period": [dashboard["start"], dashboard["end"]],
        "period_reviews": sum(row["total_reviews"] for row in dashboard["daily"]),
        "period_tagged": sum(row["tagged_reviews"] for row in dashboard["daily"]),
        "period_processed": sum(row["processed_reviews"] for row in dashboard["daily"]),
        "first_page_replies": len(replies["reviews"]), "freshness": dashboard["status"]
    }, ensure_ascii=True))
    if save:
        target = ROOT / ".local" / "site-access.txt"
        target.parent.mkdir(mode=0o700, exist_ok=True)
        target.touch(mode=0o600)
        if os.name == "nt":
            sid = subprocess.check_output(["whoami", "/user", "/fo", "csv", "/nh"], text=True)
            import re
            sid = re.search(r"S-1-[0-9-]+", sid).group()
            subprocess.run(["icacls", str(target), "/inheritance:r", "/grant:r", f"*{sid}:(F)"],
                           stdout=subprocess.DEVNULL, check=True)
        target.write_text(f"{base}\nLogin: {login['WEB_USER']}\nPassword: {login['WEB_PASSWORD']}\n",
                          encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--save-login", action="store_true")
    parser.add_argument("--check-draft", action="store_true")
    options = parser.parse_args()
    check(options.save_login, options.check_draft)
