"""Incremental and historical ingestion from the WB seller feedback API."""

import logging
import os
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

import psycopg
import requests
from psycopg.types.json import Jsonb


LOG = logging.getLogger(__name__)
API = "https://feedbacks-api.wildberries.ru/api/v1/feedbacks"
PAGE_SIZE = 1000
PAGE_OVERLAP = 16
MAX_LIST_SKIP = 199_990
DAY = 86_400
ADVISORY_LOCK = 590_022_026
RECENT = ("recent_unanswered", "recent_answered", "recent_archive")
HISTORY = ("all_archive", "all_unanswered", "all_answered")

STORE_PAGE = """
WITH page AS MATERIALIZED (
    SELECT value AS payload, value ->> 'id' AS feedback_id, ord
    FROM jsonb_array_elements(%s::jsonb) WITH ORDINALITY AS item(value, ord)
), versions AS (
    INSERT INTO raw.wb_review_versions (feedback_id, payload_sha256, payload, source)
    SELECT feedback_id, sha256(convert_to(payload::text, 'UTF8')), payload, %s
    FROM page ON CONFLICT DO NOTHING
), latest AS (
    SELECT DISTINCT ON (feedback_id) feedback_id, payload
    FROM page ORDER BY feedback_id, ord DESC
)
INSERT INTO raw.wb_reviews AS target (feedback_id, nm_id, created_at, payload)
SELECT feedback_id, (payload #>> '{productDetails,nmId}')::bigint,
       (payload ->> 'createdDate')::timestamptz, payload FROM latest
ON CONFLICT (feedback_id) DO UPDATE SET
    nm_id = EXCLUDED.nm_id, created_at = EXCLUDED.created_at,
    changed_at = CASE WHEN target.payload IS DISTINCT FROM EXCLUDED.payload
                      THEN now() ELSE target.changed_at END,
    payload = CASE WHEN target.payload IS DISTINCT FROM EXCLUDED.payload
                   THEN EXCLUDED.payload ELSE target.payload END,
    last_seen_at = now()
"""


def _new_cursor(db, stream, now):
    entry = db.execute(
        "SELECT cursor_state, through_epoch FROM etl.wb_sync_state WHERE stream = %s",
        (stream,),
    ).fetchone()
    cursor, previous_end = entry or (None, None)
    if cursor is not None:
        return cursor
    historical = stream in HISTORY
    if historical and previous_end is not None and now - previous_end < DAY:
        return None

    # The WB date filter is a publication date. Recent queries overlap completed
    # intervals; full passes revisit edits to reviews published much earlier.
    if historical:
        lower = 1
    else:
        lower = max(1, (previous_end or now) - DAY)
    windows = [[lower, now]]
    if historical and not stream.endswith("archive"):
        recent_start = now - 92 * DAY
        windows = [[lower, recent_start - 1], [recent_start, now]]
    return {"through": now, "windows": windows, "skip": 0}


def _retry_seconds(response):
    for header in ("X-Ratelimit-Retry", "Retry-After"):
        value = response.headers.get(header)
        if not value:
            continue
        try:
            return max(1, int(value))
        except ValueError:
            try:
                when = parsedate_to_datetime(value)
                return max(1, int(when.timestamp() - time.time()) + 1)
            except (TypeError, ValueError, OverflowError):
                continue
    return 60


class FeedbackAPI:
    def __init__(self, session, db):
        self.session = session
        self.db = db
        self.next_call = 0.0

    def page(self, stream, cursor):
        lower, upper = cursor["windows"][-1]
        archive = stream.endswith("archive")
        params = {"take": PAGE_SIZE, "skip": cursor["skip"], "order": "dateDesc"}
        if not archive:
            params.update(isAnswered="false" if stream.endswith("unanswered") else "true",
                          dateFrom=lower, dateTo=upper)
        # The archive endpoint has no date filters. Its sorted offset is persisted.
        url = API + "/archive" if archive else API
        time.sleep(max(0.0, self.next_call - time.monotonic()))
        self.next_call = time.monotonic() + 0.55
        response = self.session.get(url, params=params, timeout=(6, 30), allow_redirects=False)
        if response.status_code == 429:
            delay = _retry_seconds(response)
            self.db.execute("""
                INSERT INTO etl.wb_rate_limit (category, retry_after)
                VALUES ('feedbacks', now() + %s * interval '1 second')
                ON CONFLICT (category) DO UPDATE SET retry_after = EXCLUDED.retry_after
            """, (delay,))
            raise RuntimeError(f"WB feedbacks quota reached, retry after {delay} seconds")
        if response.status_code != 200:
            raise RuntimeError(f"WB feedbacks {stream} returned HTTP {response.status_code}")
        body = response.json()
        if not isinstance(body, dict) or body.get("error") is not False:
            raise ValueError(f"WB {stream}: missing or unsuccessful result")
        data = body.get("data")
        if not isinstance(data, dict) or "feedbacks" not in data:
            raise ValueError(f"WB {stream}: missing data.feedbacks")
        items = data["feedbacks"]
        if items is None:
            return []
        if not isinstance(items, list) or len(items) > PAGE_SIZE:
            raise ValueError(f"WB {stream}: invalid feedback page")
        if any(not isinstance(item, dict) or not isinstance(item.get("id"), str)
               or not item["id"] for item in items):
            raise ValueError(f"WB {stream}: feedback without a valid id")
        return items


def _advance(stream, cursor, page):
    windows = cursor["windows"]
    lower, upper = windows[-1]
    finished = len(page) < PAGE_SIZE
    if not finished and stream == "recent_archive":
        # Stop once the page crosses the overlap start. Missing dates are kept;
        # a malformed date cannot silently suppress the rest of the archive.
        timestamp = page[-1].get("createdDate")
        if timestamp:
            stamp = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
            finished = stamp.tzinfo is not None and stamp.timestamp() < lower
    if finished:
        windows.pop()
        cursor["skip"] = 0
    else:
        cursor["skip"] += PAGE_SIZE - PAGE_OVERLAP
        if not stream.endswith("archive") and cursor["skip"] > MAX_LIST_SKIP:
            if lower == upper:
                raise ValueError("WB offset ceiling reached within a single second")
            mid = (lower + upper) // 2
            windows[-1:] = [[lower, mid], [mid + 1, upper]]
            cursor["skip"] = 0
    return not windows


def _save_page(db, stream, page, cursor, complete):
    # An interrupted request or transaction cannot advance the committed cursor.
    with db.transaction():
        if page:
            db.execute(STORE_PAGE, (Jsonb(page), stream))
        db.execute("""
            INSERT INTO etl.wb_sync_state AS state
                (stream, cursor_state, through_epoch, completed_at, updated_at)
            VALUES (%s, %s, %s, CASE WHEN %s THEN now() END, now())
            ON CONFLICT (stream) DO UPDATE SET
                cursor_state = EXCLUDED.cursor_state,
                through_epoch = coalesce(EXCLUDED.through_epoch, state.through_epoch),
                completed_at = coalesce(EXCLUDED.completed_at, state.completed_at),
                updated_at = now()
        """, (stream, None if complete else Jsonb(cursor),
              cursor["through"] if complete else None, complete))


def sync_reviews():
    """Load seller-wide reviews with resumable scans; called by the Airflow DAG."""
    deadline = time.monotonic() + int(os.getenv("WB_SYNC_BUDGET_SECONDS", "180"))
    now = int(time.time())
    totals = {"pages": 0, "observations": 0, "completed": []}
    with psycopg.connect(os.environ["DATABASE_URL"], autocommit=True) as db:
        if not db.execute("SELECT pg_try_advisory_lock(%s)", (ADVISORY_LOCK,)).fetchone()[0]:
            raise RuntimeError("Another WB feedback ingestion is already running")
        blocked = db.execute("""
            SELECT retry_after FROM etl.wb_rate_limit
            WHERE category = 'feedbacks' AND retry_after > now()
        """).fetchone()
        if blocked:
            raise RuntimeError(f"WB rate-limit cooldown until {blocked[0].astimezone(timezone.utc)}")
        with requests.Session() as session:
            session.headers.update(Authorization=os.environ["WB_TOKEN"], Accept="application/json")
            api = FeedbackAPI(session, db)
            active = {stream: _new_cursor(db, stream, now) for stream in RECENT + HISTORY}
            while any(active.values()) and time.monotonic() < deadline:
                # Each source makes progress even during a large initial backfill.
                for stream, cursor in active.items():
                    if cursor is None or time.monotonic() >= deadline:
                        continue
                    page = api.page(stream, cursor)
                    complete = _advance(stream, cursor, page)
                    _save_page(db, stream, page, cursor, complete)
                    totals["pages"] += 1
                    totals["observations"] += len(page)
                    if complete:
                        active[stream] = None
                        totals["completed"].append(stream)
    LOG.info("WB review ingestion: %s", totals)
    return totals
