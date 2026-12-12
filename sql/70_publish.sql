-- A committed 'sending' record is deliberately terminal for automation after
-- a crash. Only an explicit rate-limit rejection may be retried automatically.
-- Never persist the token, response payload, buyer's text or reply body here.
CREATE TABLE IF NOT EXISTS ai.reply_publications (
    feedback_id text PRIMARY KEY,
    settings_revision integer NOT NULL,
    attempted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    result text NOT NULL CHECK (result IN
        ('sending','sent','skipped','throttled','rejected','unknown')),
    http_status integer CHECK (http_status BETWEEN 100 AND 599),
    retry_after timestamptz,
    CHECK ((result = 'throttled') = (retry_after IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS reply_publications_by_time ON ai.reply_publications (attempted_at);
CREATE INDEX IF NOT EXISTS reply_publications_cooldown ON ai.reply_publications (retry_after)
    WHERE result='throttled';
