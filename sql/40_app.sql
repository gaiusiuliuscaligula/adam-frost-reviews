CREATE SCHEMA IF NOT EXISTS ai;

CREATE TABLE IF NOT EXISTS ai.reply_drafts (
    feedback_id text PRIMARY KEY,
    input_hash text NOT NULL,
    body text NOT NULL CHECK (length(body) BETWEEN 1 AND 3000),
    model text NOT NULL,
    needs_review boolean NOT NULL DEFAULT false,
    revision integer NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT now()
);
