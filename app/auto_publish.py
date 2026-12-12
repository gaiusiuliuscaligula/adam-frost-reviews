"""Opt-in publication of unchanged automatic drafts, using a dedicated WB worker."""

import os
import time

import psycopg
import requests
from psycopg.rows import dict_row

from app.wb import API, _retry_seconds
from app.wb_keys import key_info


FEEDBACK = API.removesuffix("s")
TIMEOUT = (5, 12)
PAUSE = 1.2

# Use the same predicates for the shortlist and the final locked read. Never
# infer that a draft was automatic from the name of the generation model.
ELIGIBLE = """
    FROM mart.reply_queue r
    JOIN ai.reply_drafts d USING (feedback_id)
    JOIN ai.reply_attempts a USING (feedback_id)
    CROSS JOIN ai.reply_settings s
    WHERE s.singleton AND s.auto_enabled AND s.auto_publish
      AND s.revision=%(revision)s AND s.publish_key=%(fingerprint)s
      AND r.created_at >= s.publish_since AND r.created_at >= s.auto_since
      AND r.created_at <= now() AND a.attempted_at >= s.publish_since
      AND a.result='saved' AND a.settings_revision=s.revision AND a.input_hash=r.input_hash
      AND d.updated_at >= a.attempted_at AND d.revision=1 AND d.model <> 'editor'
      AND d.settings_revision=s.revision AND d.input_hash=r.input_hash
      AND NOT d.needs_review AND NOT r.stale AND NOT r.settings_changed
      AND NOT r.has_answer AND r.answer_state IS NULL
      AND r.rating = ANY(s.auto_ratings)
      AND (cardinality(s.auto_models)=0 OR r.model_id = ANY(s.auto_models))
      AND (s.auto_content='all' OR (s.auto_content='text' AND r.has_text)
           OR (s.auto_content='empty' AND NOT r.has_text)
           OR (s.auto_content='media' AND (r.has_photo OR r.has_video)))
"""

CANDIDATES = """
    SELECT r.feedback_id, r.input_hash, r.rating, r.nm_id
""" + ELIGIBLE + """
      AND NOT EXISTS (
        SELECT 1 FROM ai.reply_publications p WHERE p.feedback_id=r.feedback_id
          AND (p.result <> 'throttled' OR p.retry_after > now() OR p.attempted_at >= %(window)s))
    ORDER BY r.created_at, r.feedback_id LIMIT %(budget)s
"""

RESERVE = """
    INSERT INTO ai.reply_publications AS p (feedback_id, settings_revision, result)
    VALUES (%(feedback_id)s, %(revision)s, 'sending')
    ON CONFLICT (feedback_id) DO UPDATE
    SET settings_revision=excluded.settings_revision, attempted_at=clock_timestamp(),
        result='sending', updated_at=clock_timestamp(), http_status=NULL, retry_after=NULL
    WHERE p.result='throttled' AND p.retry_after <= now() AND p.attempted_at < %(window)s
    RETURNING feedback_id
"""

LOCKED = """
    SELECT d.body
""" + ELIGIBLE + """
      AND r.feedback_id=%(feedback_id)s AND r.input_hash=%(input_hash)s
      AND r.review_text=mart.review_text(%(text)s)
      AND r.pros=mart.review_text(%(pros)s) AND r.cons=mart.review_text(%(cons)s)
      AND (s.auto_content <> 'media' OR %(media)s)
    FOR SHARE OF s, d, a
"""


def _finish(db, row, result, response=None):
    delay = _retry_seconds(response) if result == "throttled" else None
    status = response.status_code if response is not None else None
    db.execute("""
        UPDATE ai.reply_publications
        SET result=%s, http_status=%s, updated_at=clock_timestamp(),
            retry_after=clock_timestamp()+%s::double precision * interval '1 second'
        WHERE feedback_id=%s AND result='sending'
    """, (result, status, delay, row["feedback_id"]))
    return result


def _current(response, row):
    try:
        body = response.json()
    except ValueError:
        return None
    if not isinstance(body, dict) or body.get("error") is not False:
        return None
    item = body.get("data")
    if (not isinstance(item, dict) or item.get("id") != row["feedback_id"]
            or item.get("productValuation") != row["rating"]
            or "answer" not in item or item["answer"] is not None):
        return None
    details = item.get("productDetails")
    if details is not None and (not isinstance(details, dict) or details.get("nmId") != row["nm_id"]):
        return None
    fields = {}
    for key in ("text", "pros", "cons"):
        if key not in item or not isinstance(item[key], (str, type(None))) or "\x00" in (item[key] or ""):
            return None
        fields[key] = item[key] or ""
    fields["media"] = bool(item.get("photoLinks") or item.get("video"))
    return fields


def _publish_one(db, session, token, row):
    try:
        check = session.get(FEEDBACK, params={"id": row["feedback_id"]},
                            allow_redirects=False, timeout=TIMEOUT)
    except requests.RequestException:
        return "unavailable"  # No POST attempted. A later run can check again.
    if check.status_code not in (200, 429):
        return "unavailable"

    # This statement must commit BEFORE the external side effect. If a request
    # times out or the worker dies, a restart must never resend it blindly.
    if not db.autocommit or not db.execute(RESERVE, row).fetchone():
        return "skipped"
    if check.status_code == 429:
        return _finish(db, row, "throttled", check)
    current = _current(check, row)
    if current is None:
        return _finish(db, row, "skipped", check)
    time.sleep(PAUSE)
    with db.transaction():
        # Saving settings or editing this draft waits for at most one request.
        # If an edit won the race the old revision no longer matches.
        draft = db.execute(LOCKED, {**row, **current}).fetchone()
        key = key_info(token)
        if not draft or not key["can_publish"] or key["fingerprint"] != row["fingerprint"]:
            return _finish(db, row, "skipped")
        try:
            response = session.post(API + "/answer", json={"id": row["feedback_id"], "text": draft["body"]},
                                    timeout=TIMEOUT, allow_redirects=False)
        except requests.RequestException:
            return _finish(db, row, "unknown")
        status = response.status_code
        if status == 204:
            return _finish(db, row, "sent", response)
        if status == 429:
            return _finish(db, row, "throttled", response)
        if 400 <= status < 500 and status != 408:
            return _finish(db, row, "rejected", response)
        return _finish(db, row, "unknown", response)


def process(db, token):
    counts = dict(enabled=0, sent=0, skipped=0, unknown=0, rejected=0, throttled=0, unavailable=0, blocked=0)
    config = db.execute("""
        SELECT revision, publish_key, auto_limit,
               date_bin('10 minutes',now(),'2000-01-01'::timestamptz) AS window
        FROM ai.reply_settings WHERE singleton AND auto_enabled AND auto_publish
          AND publish_since IS NOT NULL AND publish_key IS NOT NULL
    """).fetchone()
    if not config:
        return counts
    counts["enabled"] = 1
    key = key_info(token)
    if (not key["can_publish"] or key["fingerprint"] != config["publish_key"]
            or not db.execute("SELECT pg_try_advisory_lock(73106412) AS ok").fetchone()["ok"]):
        counts["blocked"] = 1
        return counts
    usage = db.execute("""
        SELECT EXISTS(SELECT 1 FROM ai.reply_publications
                      WHERE result='throttled' AND retry_after > now()) AS paused,
               count(*) AS used FROM ai.reply_publications WHERE attempted_at >= %(window)s
    """, config).fetchone()
    if usage["paused"]:
        counts["throttled"] = 1
        return counts
    budget = config["auto_limit"] - usage["used"]
    if budget <= 0:
        return counts
    params = dict(window=config["window"], revision=config["revision"], fingerprint=key["fingerprint"])
    pending = db.execute(CANDIDATES, {**params, "budget": budget}).fetchall()
    deadline = time.monotonic() + 240
    with requests.Session() as session:
        session.trust_env = False
        session.headers.update(Authorization=token, Accept="application/json")
        for index, candidate in enumerate(pending):
            if time.monotonic() >= deadline:
                break
            if index:
                time.sleep(PAUSE)
            outcome = _publish_one(db, session, token, {**params, **candidate})
            counts[outcome] += 1
            if outcome not in ("sent", "skipped"):
                break
    return counts


def publish_pending():
    with psycopg.connect(os.environ["AGENT_DATABASE_URL"], autocommit=True, row_factory=dict_row) as db:
        return process(db, os.getenv("WB_TOKEN", ""))
