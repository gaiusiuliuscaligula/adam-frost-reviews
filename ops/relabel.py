"""Re-evaluate existing classifications privately, then switch in one transaction."""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import os
from pathlib import Path
import time

import psycopg
from psycopg.rows import dict_row

from app import ai, tag_check, tagging


def snapshot(db):
    tags = db.execute("SELECT * FROM mart.tags ORDER BY tag_name").fetchall()
    rows = db.execute("""
        SELECT q.feedback_id, q.input_hash, q.review_text, q.pros, q.cons
        FROM mart.tag_inputs q JOIN ai.classifications c USING(feedback_id, input_hash)
        WHERE mart.has_review_text(q.review_text, q.pros, q.cons)
        ORDER BY q.created_at DESC, q.feedback_id
    """).fetchall()
    return tags, rows


def predict(tags, group, classify):
    inputs = {f"r{i}": ai.review_text(row) for i, row in enumerate(group)}
    for attempt in range(4):
        try:
            results = classify(tags, inputs, ai.completion, ai.InvalidModelOutput)
            return {row["input_hash"]: results[f"r{i}"] for i, row in enumerate(group)}
        except ai.InvalidModelOutput:
            if len(group) > 1:
                mid = len(group) // 2
                return {**predict(tags, group[:mid], classify), **predict(tags, group[mid:], classify)}
            if attempt == 3:
                raise
        except ai.ModelUnavailable as err:
            if attempt == 3 or any(code in str(err) for code in ("400", "401", "403")):
                raise
        time.sleep(5 * 2 ** attempt)


def cached(path):
    records = {}
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            records.update(json.loads(line))
    return records


def fill(path, items, tags, workers, classify, size):
    if not items:
        return
    with path.open("a", encoding="utf-8") as file, ThreadPoolExecutor(workers) as pool:
        futures = [pool.submit(predict, tags, items[i:i+size], classify) for i in range(0, len(items), size)]
        done = 0
        try:
            for future in as_completed(futures):
                output = future.result()
                file.write(json.dumps(output, ensure_ascii=False) + "\n")
                file.flush()
                done += len(output)
                if done % (size * 10) == 0 or done == len(items):
                    print("cached", done, flush=True)
        except Exception:
            for future in futures:
                future.cancel()
            raise


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("cache", type=Path)
    parser.add_argument("--limit", type=int)
    parser.add_argument("--workers", type=int, choices=range(1, 7), default=3)
    parser.add_argument("--apply", action="store_true", help="Write checked results with no API calls")
    args = parser.parse_args()
    os.umask(0o077)
    predictions = cached(args.cache)
    checked_path = args.cache.with_suffix(".review-v3.jsonl")
    if checked_path == args.cache:
        parser.error("Use a separate first-pass cache filename")
    checked = cached(checked_path)
    with psycopg.connect(os.environ["AGENT_DATABASE_URL"], row_factory=dict_row) as db:
        db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        if args.apply:
            db.execute("SELECT pg_advisory_xact_lock(73106410)")
            db.execute("SELECT pg_advisory_xact_lock(184451701, 1)")
        tags, rows = snapshot(db)
        missing = list({r["input_hash"]: r for r in rows if r["input_hash"] not in predictions}.values())
        print("reviews", len(rows), "remaining_unique", len(missing), flush=True)
        candidates = {}
        for row in rows:
            key = row["input_hash"]
            if key not in predictions:
                continue
            fields = ai.review_text(row)
            if tag_check.needs_review(tagging.reconcile(predictions[key], fields, tags), fields):
                candidates[key] = row
        todo = [row for key, row in candidates.items() if key not in checked]
        print("review_pass", len(candidates), "remaining", len(todo), flush=True)
        if args.apply:
            if missing or todo or not rows:
                raise RuntimeError("Run the prediction stage first")
            allowed = {tag["tag_name"] for tag in tags}
            batch = []
            for row in rows:
                names = predictions[row["input_hash"]]
                if not isinstance(names, list) or not set(names) <= allowed:
                    raise ValueError("Unknown tag in predictions")
                extra = checked[row["input_hash"]] if row["input_hash"] in candidates else []
                if not isinstance(extra, list) or not set(extra) <= allowed:
                    raise ValueError("Unknown tag in review cache")
                selected = tag_check.merge(names, extra, ai.review_text(row), tags)
                batch.append((selected, ai.model_name() + ":tags-v3", row["feedback_id"], row["input_hash"]))
            with db.cursor() as cur:
                cur.executemany("""UPDATE ai.classifications SET tag_names=%s, model=%s, classified_at=now()
                                   WHERE feedback_id=%s AND input_hash=%s""", batch)
                if cur.rowcount != len(rows):
                    raise RuntimeError("Classification inputs changed, rolling back")
            print("updated", len(batch))
            return
    new_rows = missing[:args.limit]
    fill(args.cache, new_rows, tags, args.workers, tagging.classify, 14)
    if new_rows:
        predictions = cached(args.cache)
        for row in new_rows:
            fields = ai.review_text(row)
            names = predictions[row["input_hash"]]
            if tag_check.needs_review(tagging.reconcile(names, fields, tags), fields):
                todo.append(row)
    fill(checked_path, todo[:args.limit], tags, args.workers, tag_check.supported, 6)


if __name__ == "__main__":
    main()
