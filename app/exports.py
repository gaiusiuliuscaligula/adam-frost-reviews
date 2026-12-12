"""Private, consistent on-disk exports for the owner, with month-partitioned WB JSONL."""
import gzip
import hashlib
import json
import os
import shutil
import tempfile
from datetime import datetime, timezone
from pathlib import Path

import psycopg


def export_snapshot():
    root = Path(os.environ.get("EXPORT_DIR", "/var/lib/af-exports"))
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix="pending-", dir=root))
    current = root / "current"
    manifest = {}
    try:
        with psycopg.connect(os.environ["DATABASE_URL"]) as db:
            db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            db.execute("SET LOCAL TIME ZONE 'UTC'")
            if not db.execute("SELECT pg_try_advisory_xact_lock(184451710)").fetchone()[0]:
                raise RuntimeError("An export is already running")
            # The DB stores complete JSON objects. Stream them without CSV/COPY escaping.
            months = db.execute("""
                SELECT coalesce(to_char(created_at, 'YYYY-MM'), 'undated'), count(*),
                       max(changed_at) FROM raw.wb_reviews GROUP BY 1 ORDER BY 1
            """).fetchall()
            for month, count, changed in months:
                signature = hashlib.sha256(f"{count}|{changed.isoformat()}".encode()).hexdigest()[:22]
                filename = f"wb-{month}-{signature}.jsonl.gz"
                target = stage / filename
                if (current / filename).is_file():
                    os.link(current / filename, target)
                else:
                    with db.cursor(name="wb_export") as rows, gzip.open(
                        target, "wt", encoding="utf-8", compresslevel=3, newline="\n"
                    ) as out:
                        rows.execute("""
                            SELECT payload::text FROM raw.wb_reviews
                            WHERE coalesce(to_char(created_at,'YYYY-MM'),'undated') = %s
                        """, (month,))
                        for (payload,) in rows:
                            out.write(payload + "\n")
                manifest[filename] = count
            csv_views = {"models": "mart.daily_models", "tags": "mart.daily_tags",
                         "products_reference": "ref.products", "tags_reference": "ref.tags",
                         "sources": "mart.refresh_status"}
            for name, relation in csv_views.items():
                with db.cursor() as cur, (stage / f"{name}.csv").open("wb") as out:
                    with cur.copy(f"COPY (SELECT * FROM {relation}) TO STDOUT WITH CSV HEADER") as output:
                        for chunk in output:
                            out.write(chunk)
            sheet_rows = db.execute("""
                SELECT s.source, r.rows::text FROM raw.sheet_snapshots r JOIN ref.sync_state s
                ON (s.source,s.content_hash)=(r.source,r.content_hash)
            """).fetchall()
            for source, raw_json in sheet_rows:
                (stage / f"{source}-sheet.json").write_text(raw_json, encoding="utf-8")
            stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
            (stage / "manifest.json").write_text(json.dumps({
                "as_of_utc": stamp, "reviews": sum(manifest.values()), "raw_files": manifest
            }, indent=2), encoding="utf-8")
            published = root / ("snapshot-" + stamp)
            stage.rename(published)
            link = root / (".current-" + stamp)
            link.symlink_to(published.name)
            os.replace(link, current)
            for old in sorted(root.glob("snapshot-*"), reverse=True)[2:]:
                if old.is_dir() and not old.is_symlink():
                    shutil.rmtree(old)
            return {"reviews": sum(manifest.values()), "months": len(manifest),
                    "csv_files": len(csv_views), "reference_files": len(sheet_rows)}
    finally:
        if stage.exists():
            shutil.rmtree(stage)


if __name__ == "__main__":
    export_snapshot()
