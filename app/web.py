import base64
import calendar
import hmac
import os
import secrets
import time
from datetime import date, datetime
from pathlib import Path
from typing import Literal
from urllib.parse import parse_qs
from zoneinfo import ZoneInfo

import psycopg
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from psycopg.rows import dict_row
from pydantic import BaseModel, Field

from app.ai import DraftConflict, MissingReview, ModelUnavailable, write_draft
from app.reply_settings import ReplyOptions, SettingsRequest, read_settings, save_settings


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
assets = Path(__file__).resolve().parents[1] / "web"
app.mount("/assets", StaticFiles(directory=assets), name="assets")
session_cookie = "__Host-af_session"
session_seconds = 12 * 60 * 60


def web_accounts():
    user, password = os.getenv("WEB_USER"), os.getenv("WEB_PASSWORD")
    if not user or not password:
        return {}
    accounts = {"admin": (user, password)}
    reader, secret = os.getenv("WEB_READER_USER"), os.getenv("WEB_READER_PASSWORD")
    if reader and secret and reader != user and secret != password:
        accounts["reader"] = (reader, secret)
    return accounts


def session_signature(payload, role, user, password):
    context = f"adam-frost:web-session:v2:{role}:{user}".encode()
    key = hmac.digest(password.encode(), context, "sha256")
    return hmac.new(key, payload.encode(), "sha256").hexdigest()


def valid_session(token, role, user, password):
    if len(token) > 128 or not token.isascii():
        return False
    expires, dot, tail = token.partition(".")
    nonce, dot2, signature = tail.partition(".")
    if not (dot and dot2 and expires.isdigit() and len(expires) <= 11 and len(nonce) == 22):
        return False
    remaining = int(expires) - int(time.time())
    return 0 < remaining <= session_seconds and hmac.compare_digest(
        signature, session_signature(f"{expires}.{nonce}", role, user, password)
    )


def authenticate(request, accounts):
    cookie = request.cookies.get(session_cookie, "")
    session_role = next((role for role, creds in accounts.items()
                         if valid_session(cookie, role, *creds)), None)
    auth = request.headers.get("authorization")
    # Browsers use the sign-in form only. Cached HTTP Basic must not undo a logout.
    if auth is None or "sec-fetch-mode" in request.headers:
        return session_role, False
    scheme, _, token = auth.partition(" ")
    if scheme.lower() == "basic":
        for role, (user, password) in accounts.items():
            expected = base64.b64encode(f"{user}:{password}".encode())
            if hmac.compare_digest(token.encode(), expected) and (not cookie or session_role == role):
                return role, True
    return None, False


def same_origin(request, allow_nonbrowser):
    site = request.headers.get("sec-fetch-site")
    if site in {"cross-site", "same-site"}:
        return False
    origin = request.headers.get("origin")
    if origin is not None:
        return origin == str(request.base_url).rstrip("/")
    return site == "same-origin" or (allow_nonbrowser and site is None)


@app.middleware("http")
async def protect(request: Request, call_next):
    accounts = web_accounts()
    if request.url.scheme != "https":
        response = JSONResponse({"detail": "Требуется HTTPS."}, status_code=403)
    elif not accounts:
        response = JSONResponse({"detail": "Доступ ещё не настроен."}, status_code=503)
    else:
        request.state.role, basic = authenticate(request, accounts)
        path = request.url.path
        form_action = path in {"/login", "/logout"}
        login_assets = {"/assets/login.css", "/assets/base.css", "/assets/inter-cyrillic.woff2",
                        "/assets/inter-latin.woff2", "/assets/Inter-OFL.txt"}
        public = form_action or (path in login_assets and request.method in {"GET", "HEAD"})
        mutating = request.method not in {"GET", "HEAD", "OPTIONS"}
        content_type = request.headers.get("content-type", "").partition(";")[0].strip().lower()
        required_type = "application/x-www-form-urlencoded" if form_action else "application/json"
        if not request.state.role and not public:
            if path == "/" and request.method in {"GET", "HEAD"}:
                response = RedirectResponse("/login", status_code=303)
            else:
                # Programmatic clients may wait for a Basic challenge before sending credentials.
                headers = {}
                if "sec-fetch-mode" not in request.headers:
                    headers["WWW-Authenticate"] = 'Basic realm="Adam Frost", charset="UTF-8"'
                response = JSONResponse({"detail": "Требуется вход."}, status_code=401, headers=headers)
        elif mutating and not form_action and request.state.role != "admin":
            response = JSONResponse({"detail": "Доступ только для чтения."}, status_code=403)
        elif mutating and (content_type != required_type or not same_origin(request, basic and not form_action)):
            response = JSONResponse({"detail": "Недопустимый источник запроса."}, status_code=403)
        else:
            response = await call_next(request)
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "same-origin"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
        "script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    )
    return response


def login_form(invalid=False):
    page = (assets / "login.html").read_text(encoding="utf-8")
    error = '<p class="error" role="alert">Проверьте логин и пароль.</p>' if invalid else ""
    return HTMLResponse(page.replace("<!--login-error-->", error), status_code=401 if invalid else 200)


@app.get("/login")
def login(request: Request):
    if request.state.role:
        return RedirectResponse("/", status_code=303)
    return login_form()


@app.post("/login")
async def sign_in(request: Request):
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 4096:
            return login_form(invalid=True)
        body.extend(chunk)
    try:
        data = parse_qs(body.decode("utf-8"), max_num_fields=2, strict_parsing=True)
        (username,), (submitted_password,) = data["username"], data["password"]
    except (ValueError, KeyError):
        return login_form(invalid=True)
    for role, (user, password) in web_accounts().items():
        name_matches = hmac.compare_digest(username.encode(), user.encode())
        password_matches = hmac.compare_digest(submitted_password.encode(), password.encode())
        if name_matches and password_matches:
            break
    else:
        return login_form(invalid=True)
    payload = f"{int(time.time()) + session_seconds}.{secrets.token_urlsafe(16)}"
    response = RedirectResponse("/", status_code=303)
    response.set_cookie(session_cookie, payload + "." + session_signature(payload, role, user, password),
                        max_age=session_seconds, secure=True, httponly=True, samesite="strict", path="/")
    return response


@app.post("/logout")
def sign_out():
    response = RedirectResponse("/login", status_code=303)
    response.delete_cookie(session_cookie, path="/", secure=True, httponly=True, samesite="strict")
    return response


@app.get("/")
def index():
    return FileResponse(assets / "index.html")


def web_db():
    return psycopg.connect(os.environ["WEB_DATABASE_URL"], row_factory=dict_row, connect_timeout=6)


def date_defaults():
    today = datetime.now(ZoneInfo("Europe/Moscow")).date()
    prev = today.year * 12 + today.month - 1 - 3
    y, m = prev // 12, prev % 12 + 1
    return date(y, m, min(today.day, calendar.monthrange(y, m)[1])), today


@app.get("/api/dashboard")
def dashboard(request: Request, start: date | None = None, end: date | None = None):
    initial, today = date_defaults()
    start, end = start or initial, end or today
    if end < start:
        raise HTTPException(422, "Дата окончания раньше даты начала.")
    with web_db() as db:
        db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        models = db.execute("SELECT model_id, model_name FROM mart.models ORDER BY model_name").fetchall()
        tags = db.execute("SELECT tag_name, description, sentiment FROM mart.tags ORDER BY sentiment DESC, tag_name").fetchall()
        daily = db.execute(
            """SELECT day, model_id, total_reviews, tagged_reviews, processed_reviews,
                      rating_sum, rated_reviews, critical_reviews FROM mart.dashboard_daily
               WHERE day BETWEEN %s AND %s ORDER BY day, model_id""", (start, end),
        ).fetchall()
        tag_daily = db.execute(
            """SELECT day, model_id, tag_name, tag_count FROM mart.daily_tags
               WHERE day BETWEEN %s AND %s ORDER BY day, model_id, tag_name""", (start, end),
        ).fetchall()
        status = db.execute("SELECT * FROM mart.refresh_status").fetchone()
    return {"start": start, "end": end, "models": models, "tags": tags, "daily": daily,
            "tag_daily": tag_daily, "status": status, "can_edit": request.state.role == "admin"}


@app.get("/api/reply-settings")
def reply_settings(request: Request):
    if request.state.role != "admin":
        raise HTTPException(403, "Настройки доступны только администратору.")
    with web_db() as db:
        return {"settings": read_settings(db), "defaults": ReplyOptions().model_dump()}


@app.put("/api/reply-settings")
def update_reply_settings(request: Request, options: SettingsRequest):
    if request.state.role != "admin":
        raise HTTPException(403, "Настройки доступны только администратору.")
    with web_db() as db:
        saved = save_settings(db, options)
        if not saved:
            raise HTTPException(409, "Настройки уже изменились. Откройте их заново.")
        return {"settings": saved, "defaults": ReplyOptions().model_dump()}


@app.get("/api/replies")
def replies(request: Request, offset: int = Query(0, ge=0, le=2147483647),
            model_id: str | None = None, rating: int | None = Query(None, ge=1, le=5),
            q: str = Query("", max_length=160), with_text: bool = False,
            status: Literal["all", "new", "draft", "review"] = "all"):
    if "\x00" in q or (model_id and "\x00" in model_id):
        raise HTTPException(422, "Уберите недопустимые символы из фильтра.")
    # All filter values use bound parameters. The count uses the same snapshot
    # as the page and stays accurate even after a queue has shrunk.
    params = {"offset": offset, "model": model_id or None, "rating": rating,
              "query": q.strip().lower().replace("ё", "е"), "with_text": with_text, "status": status}
    selection = """
        FROM mart.reply_inputs r
        LEFT JOIN ai.reply_drafts d USING (feedback_id)
        CROSS JOIN (SELECT revision FROM ai.reply_settings WHERE singleton) s
        WHERE NOT r.has_answer AND (%(model)s::text IS NULL OR r.model_id=%(model)s)
          AND (%(rating)s::int IS NULL OR r.rating=%(rating)s)
          AND (NOT %(with_text)s OR concat(r.review_text,r.pros,r.cons) ~ '[^[:space:]]')
          AND (%(query)s='' OR strpos(translate(
                lower(concat_ws(' ',r.nm_id,r.model_name,r.product_name,r.review_text,r.pros,r.cons)),
                'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯё', 'абвгдеежзийклмнопрстуфхцчшщъыьэюяе'),
                %(query)s)>0)
          AND (%(status)s='all' OR (%(status)s='new' AND d.feedback_id IS NULL)
            OR (%(status)s='draft' AND d.feedback_id IS NOT NULL)
            OR (%(status)s='review' AND d.feedback_id IS NOT NULL AND
                (d.needs_review OR d.input_hash <> r.input_hash OR
                 (d.model <> 'editor' AND d.settings_revision IS DISTINCT FROM s.revision))))
    """
    with web_db() as db:
        db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        total = db.execute("SELECT count(*) AS n " + selection, params).fetchone()["n"]
        rows = db.execute(
            """SELECT r.feedback_id,r.nm_id,r.model_name,r.product_name,r.created_at,r.rating,
                      r.review_text,r.pros,r.cons,r.input_hash,d.body,d.needs_review,
                      COALESCE(d.revision,0) AS revision,d.updated_at,
                      COALESCE(d.input_hash <> r.input_hash,false) AS stale,
                      COALESCE(d.model <> 'editor' AND d.settings_revision IS DISTINCT FROM s.revision,
                               false) AS settings_changed """ + selection +
            " ORDER BY r.created_at DESC NULLS LAST,r.feedback_id LIMIT 25 OFFSET %(offset)s",
            params,
        ).fetchall()
    return {"reviews": rows, "total": total, "has_more": offset + len(rows) < total,
            "can_edit": request.state.role == "admin"}


class DraftRequest(BaseModel):
    revision: int = Field(ge=0)
    source_hash: str = Field(min_length=1, max_length=128)
    body: str | None = Field(default=None, min_length=1, max_length=3000)


@app.post("/api/replies/{feedback_id}/draft")
def draft(feedback_id: str, request: DraftRequest):
    if request.body is not None and not request.body.strip():
        raise HTTPException(422, "Введите текст черновика.")
    try:
        return write_draft(feedback_id, request.revision, request.source_hash, request.body)
    except DraftConflict:
        raise HTTPException(409, "Данные изменились. Обновите список перед сохранением.")
    except MissingReview:
        raise HTTPException(404, "Отзыв уже обработан или отсутствует в очереди.")
    except ModelUnavailable as exc:
        raise HTTPException(503, str(exc)) from None
