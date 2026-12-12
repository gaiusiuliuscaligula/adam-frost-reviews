"""Validate current classifications without exposing review text or identifiers."""
import os

import psycopg
from psycopg.rows import dict_row


def check_quality():
    with psycopg.connect(os.environ["DATABASE_URL"], row_factory=dict_row) as db:
        counts = db.execute("SELECT * FROM mart.pipeline_quality").fetchone()
    # Not every WB article belongs to a tracked model, but no overlap at all
    # means this dashboard has no usable reviews. Keep partial matches visible.
    counts["unmatched_reviews"] = counts["raw_reviews"] - counts["reviews"]
    counts["errors"] = (
        counts["duplicate_tags"] + counts["unknown_tags"] + counts["duplicate_reviews"]
        + int(not counts["products"]) + int(not counts["tags"])
        + int(not counts["reviews"] or counts["unmatched_reviews"] < 0)
    )
    return counts
