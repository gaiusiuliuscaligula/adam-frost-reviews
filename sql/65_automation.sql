-- Existing installations start with scheduling disabled. Changing style must not
-- reset the activation time or reprocess historical reviews.
ALTER TABLE ai.reply_settings
    ADD COLUMN IF NOT EXISTS learning_mode text NOT NULL DEFAULT 'published'
        CHECK (learning_mode IN ('off','selected','published')),
    ADD COLUMN IF NOT EXISTS auto_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS auto_since timestamptz,
    ADD COLUMN IF NOT EXISTS auto_publish boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS publish_since timestamptz,
    ADD COLUMN IF NOT EXISTS publish_key text,
    ADD COLUMN IF NOT EXISTS auto_ratings integer[] NOT NULL DEFAULT '{5}'
        CHECK (cardinality(auto_ratings) BETWEEN 1 AND 5 AND auto_ratings <@ ARRAY[1,2,3,4,5]),
    ADD COLUMN IF NOT EXISTS auto_models text[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS auto_content text NOT NULL DEFAULT 'all'
        CHECK (auto_content IN ('all','text','empty','media')),
    ADD COLUMN IF NOT EXISTS auto_limit integer NOT NULL DEFAULT 10 CHECK (auto_limit BETWEEN 1 AND 50);

-- Bound retries and the number of paid generations across task restarts.
-- Only the last attempt for a given feedback is retained, without the text.
CREATE TABLE IF NOT EXISTS ai.reply_attempts (
    feedback_id text PRIMARY KEY,
    input_hash text NOT NULL,
    settings_revision integer NOT NULL,
    attempts integer NOT NULL DEFAULT 1,
    attempted_at timestamptz NOT NULL DEFAULT now(),
    result text NOT NULL CHECK (result IN ('started','saved','skipped','invalid','unavailable'))
);
CREATE INDEX IF NOT EXISTS reply_attempts_by_time ON ai.reply_attempts(attempted_at);
