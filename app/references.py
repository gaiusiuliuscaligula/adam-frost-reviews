import csv
import hashlib
import io
import json
import logging
import os
import re
from urllib.parse import parse_qs, urlsplit

import psycopg
import requests
from psycopg.types.json import Jsonb

LOG = logging.getLogger(__name__)
SHEETS = ("products", "tags")


def fingerprint(value):
    data = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(data.encode("utf-8")).hexdigest()


def sheet_address(source):
    if source not in SHEETS:
        raise ValueError("Unknown reference source")
    prefix = f"{source.upper()}_SHEET"
    value = os.getenv(f"{prefix}_URL") or os.environ[f"{prefix}_ID"]
    gid = 0
    if value.startswith("https://"):
        target = urlsplit(value)
        path = re.fullmatch(r"/spreadsheets/d/([\w-]+)(?:/.*)?", target.path)
        if target.hostname != "docs.google.com" or not path:
            raise ValueError(f"Invalid Google Sheets URL for {source}")
        value = path.group(1)
        for parameters in [target.query, target.fragment]:
            if "gid" in parse_qs(parameters):
                gid = int(parse_qs(parameters)["gid"][0])
    if not re.fullmatch(r"[A-Za-z0-9_-]+", value):
        raise ValueError(f"Invalid spreadsheet ID for {source}")
    gid = int(os.getenv(f"{prefix}_GID", gid))
    if gid < 0:
        raise ValueError(f"Invalid sheet GID for {source}")
    return value, gid


def fetch_sheet(session, source):
    sheet_id, gid = sheet_address(source)
    url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/export"
    result = session.get(url, params={"format": "csv", "gid": gid}, timeout=(10, 45))
    result.raise_for_status()
    if result.headers.get("Content-Type", "").lower().startswith("text/html"):
        raise ValueError(f"Google returned a login or error page for {source}")
    rows = list(csv.reader(io.StringIO(result.content.decode("utf-8-sig"), newline=""), strict=True))
    if len(rows) < 2:
        raise ValueError(f"The {source} sheet has no data rows")
    return sheet_id, gid, rows


def required_indices(header, names):
    clean_header = [name.strip().casefold() for name in header]
    for name in names:
        if clean_header.count(name) != 1:
            raise ValueError(f"Expected exactly one column named {name}")
    return [clean_header.index(name) for name in names]


def parse_rows(source, rows):
    if source == "products":
        nm_col, model_col = required_indices(rows[0], ["nm_id", "модель"])
        # Columns D and E have no header in the current mapping.
        if (nm_col, model_col) != (2, 5):
            raise ValueError("Product sheet layout changed; verify the two unnamed variant columns")
    else:
        indices = required_indices(rows[0], ["тег", "описание тега", "тональность", "связан с моделью"])
    records = {}
    for number, row in enumerate(rows[1:], start=2):
        if not any(cell.strip() for cell in row):
            continue
        try:
            if source == "products":
                nm_text, model_id = row[nm_col].strip(), row[model_col].strip()
                if not nm_text.isascii() or not nm_text.isdecimal() or not model_id:
                    raise ValueError
                nm_id = int(nm_text)
                if not 0 < nm_id < 2**63:
                    raise ValueError
                model_name = f"Пуховик {model_id}" if model_id.isdecimal() else model_id
                record = (nm_id, model_id, model_name, row[3].strip(), row[4].strip())
            else:
                name, description, tone, related = (row[i].strip() for i in indices)
                if " ".join(name.casefold().split()) == "без текста":
                    raise ValueError("Reserved service label")
                if not name or not description:
                    raise ValueError
                sentiment = {"положительная": "positive", "отрицательная": "negative"}[tone.casefold()]
                flag = {"да": True, "нет": False}[related.casefold()]
                record = (name, description, sentiment, flag)
        except (IndexError, ValueError, KeyError):
            raise ValueError(f"Invalid {source} record in Google Sheets row {number}") from None
        key = record[0]
        if key in records and records[key] != record:
            raise ValueError(f"Conflicting {source} records in Google Sheets row {number}")
        records[key] = record
    if not records:
        raise ValueError(f"No valid {source} records; keeping previous snapshot")
    return [records[key] for key in sorted(records)]


def replace_normalized(cursor, source, records):
    # The tables are small. Readers see either the previous or the new entire reference.
    if source == "products":
        cursor.execute("DELETE FROM ref.products")
        cursor.executemany(
            "INSERT INTO ref.products(nm_id,model_id,model_name,variant_code,variant_name) "
            "VALUES (%s,%s,%s,%s,%s)", records
        )
    else:
        cursor.execute("DELETE FROM ref.tags")
        cursor.executemany(
            "INSERT INTO ref.tags(tag_name,description,sentiment,model_related) VALUES (%s,%s,%s,%s)",
            records
        )


def sync_references(source=None):
    sources = SHEETS if source is None else (source,)
    stats = {}
    with psycopg.connect(os.environ["DATABASE_URL"]) as db, db.cursor() as cur, requests.Session() as http:
        for source in sources:
            # Each reference can refresh independently. Lock before reading to
            # prevent a slower concurrent fetch from overwriting newer data.
            cur.execute("SELECT pg_advisory_xact_lock(184451701, %s)", (SHEETS.index(source),))
            sheet_id, gid, rows = fetch_sheet(http, source)
            records = parse_rows(source, rows)
            raw_hash = fingerprint([sheet_id, gid, rows])
            normalized_hash = fingerprint(records)
            cur.execute("SELECT normalized_hash FROM ref.sync_state WHERE source = %s", (source,))
            previous = cur.fetchone()
            cur.execute(
                "INSERT INTO raw.sheet_snapshots(source,content_hash,spreadsheet_id,sheet_gid,rows) "
                "VALUES (%s,%s,%s,%s,%s) ON CONFLICT (source,content_hash) DO NOTHING",
                (source, raw_hash, sheet_id, gid, Jsonb(rows))
            )
            if not previous or previous[0] != normalized_hash:
                replace_normalized(cur, source, records)
            cur.execute("""
                INSERT INTO ref.sync_state(source,content_hash,normalized_hash,last_checked_at,last_changed_at)
                VALUES (%s,%s,%s,clock_timestamp(),clock_timestamp())
                ON CONFLICT(source) DO UPDATE SET content_hash = excluded.content_hash,
                    normalized_hash = excluded.normalized_hash, last_checked_at = excluded.last_checked_at,
                    last_changed_at = CASE WHEN ref.sync_state.content_hash <> excluded.content_hash
                        THEN excluded.last_changed_at ELSE ref.sync_state.last_changed_at END
            """, (source, raw_hash, normalized_hash))
            LOG.info("Checked %s reference: %d normalized rows", source, len(records))
            stats[source] = len(records)
    return stats
