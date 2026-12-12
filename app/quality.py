"""Validate current classifications without exposing review text or identifiers."""
import os

import psycopg
from psycopg.rows import dict_row


def check_quality():
    with psycopg.connect(os.environ["DATABASE_URL"], row_factory=dict_row) as db:
        counts = db.execute("SELECT * FROM mart.pipeline_quality").fetchone()
    counts["errors"] = (
        counts["duplicate_tags"] + counts["unknown_tags"] + counts["duplicate_reviews"]
        + int(not counts["products"]) + int(not counts["tags"])
        + int(counts["reviews"] > counts["raw_reviews"])
    )
    return counts
