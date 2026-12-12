"""Schedule new drafts only. The service has no WB credentials or publishing client."""

import os
import time

import psycopg
from psycopg.rows import dict_row

from app.ai import DraftConflict, InvalidModelOutput, MissingReview, ModelUnavailable, write_draft


# First try untouched reviews, then retry transient errors. Do not let a single
# problematic review consume generation slots after two unsuccessful runs.
CANDIDATES = """
    SELECT r.feedback_id, r.input_hash, s.revision
    FROM mart.reply_queue r
    CROSS JOIN ai.reply_settings s
    LEFT JOIN ai.reply_attempts a USING (feedback_id)
    WHERE s.singleton AND s.auto_enabled AND s.revision = %(revision)s
      AND r.created_at >= s.auto_since AND r.created_at <= now()
      AND NOT r.has_answer AND r.body IS NULL
      AND r.rating = ANY(s.auto_ratings)
      AND (cardinality(s.auto_models) = 0 OR r.model_id = ANY(s.auto_models))
      AND (s.auto_content = 'all' OR (s.auto_content = 'text' AND r.has_text)
           OR (s.auto_content = 'empty' AND NOT r.has_text)
           OR (s.auto_content = 'media' AND (r.has_photo OR r.has_video)))
      AND (a.feedback_id IS NULL OR (a.attempted_at < %(window)s AND
           (a.input_hash <> r.input_hash OR a.settings_revision <> s.revision OR a.attempts < 2)))
    ORDER BY a.attempted_at NULLS FIRST, r.created_at, r.feedback_id
    LIMIT %(budget)s
"""

RESERVE = """
    INSERT INTO ai.reply_attempts AS a (feedback_id,input_hash,settings_revision,result)
    SELECT %(feedback_id)s, %(input_hash)s, s.revision, 'started'
    FROM ai.reply_settings s WHERE s.singleton AND s.auto_enabled AND s.revision = %(revision)s
    ON CONFLICT (feedback_id) DO UPDATE SET
        input_hash=excluded.input_hash, settings_revision=excluded.settings_revision,
        attempts=CASE WHEN a.input_hash=excluded.input_hash AND a.settings_revision=excluded.settings_revision
                      THEN a.attempts+1 ELSE 1 END,
        attempted_at=now(), result='started'
    RETURNING feedback_id
"""


def process(db):
    counts = {"enabled": 0, "saved": 0, "skipped": 0, "invalid": 0}
    # The session owns this lock for the lifetime of the job, including model calls.
    if not db.execute("SELECT pg_try_advisory_lock(73106411) AS ok").fetchone()["ok"]:
        raise RuntimeError("Automatic generation already running")
    config = db.execute("""
        SELECT revision, auto_limit, date_bin('10 minutes',now(),'2000-01-01'::timestamptz) AS window
        FROM ai.reply_settings WHERE singleton AND auto_enabled
    """).fetchone()
    if not config:
        return counts
    counts["enabled"] = 1
    used = db.execute("SELECT count(*) AS used FROM ai.reply_attempts WHERE attempted_at >= %(window)s",
                      config).fetchone()["used"]
    budget = config["auto_limit"] - used
    if budget <= 0:
        return counts

    # Leave time for a final synchronous request including its single correction.
    deadline = time.monotonic() + 300
    pending = db.execute(CANDIDATES, {**config, "budget": budget}).fetchall()
    for row in pending:
        if time.monotonic() >= deadline or not db.execute(RESERVE, row).fetchone():
            break
        outcome = "unavailable"
        try:
            write_draft(row["feedback_id"], 0, row["input_hash"], expected_settings_revision=row["revision"])
            outcome = "saved"
        except (DraftConflict, MissingReview):
            outcome = "skipped"
        except InvalidModelOutput:
            outcome = "invalid"
        except ModelUnavailable:
            # A provider outage affects the whole batch. Let Airflow handle the retry.
            raise
        finally:
            db.execute("UPDATE ai.reply_attempts SET result=%s WHERE feedback_id=%s",
                       (outcome, row["feedback_id"]))
        counts[outcome] += 1
    return counts


def prepare_auto_replies():
    with psycopg.connect(os.environ["AGENT_DATABASE_URL"], autocommit=True, row_factory=dict_row) as db:
        return process(db)
