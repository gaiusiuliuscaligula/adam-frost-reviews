CREATE SCHEMA IF NOT EXISTS raw;
CREATE SCHEMA IF NOT EXISTS etl;

-- The latest complete object as returned by WB. No product or text filter here.
CREATE TABLE IF NOT EXISTS raw.wb_reviews (
    feedback_id text PRIMARY KEY,
    nm_id bigint,
    created_at timestamptz,
    payload jsonb NOT NULL,
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wb_reviews_model_date ON raw.wb_reviews (nm_id, created_at);

-- Keep every distinct object supplied by WB, including versions seen before
-- a buyer edited a review or the seller answered it.
CREATE TABLE IF NOT EXISTS raw.wb_review_versions (
    feedback_id text NOT NULL,
    payload_sha256 bytea NOT NULL,
    payload jsonb NOT NULL,
    source text NOT NULL,
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (feedback_id, payload_sha256)
);

CREATE TABLE IF NOT EXISTS etl.wb_sync_state (
    stream text PRIMARY KEY,
    cursor_state jsonb,
    through_epoch bigint,
    completed_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS etl.wb_rate_limit (
    category text PRIMARY KEY,
    retry_after timestamptz NOT NULL
);
