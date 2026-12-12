-- Never copy buyer text to the queue. NULL is work in progress; {} is a valid result.
CREATE TABLE IF NOT EXISTS ai.classification_stage (
    feedback_id text PRIMARY KEY,
    input_hash text NOT NULL,
    tag_names text[],
    model text,
    prepared_at timestamptz NOT NULL DEFAULT now(),
    classified_at timestamptz,
    CHECK ((tag_names IS NULL) = (model IS NULL)),
    CHECK ((tag_names IS NULL) = (classified_at IS NULL))
);

-- Inspect actual model output before mart.reviews filters duplicate / unknown tags.
-- Only aggregate counters leave this view. An incomplete backfill is normal.
CREATE OR REPLACE VIEW mart.pipeline_quality AS
WITH current_reviews AS MATERIALIZED (
    SELECT feedback_id, classification_complete FROM mart.reviews
), pairs AS (
    SELECT c.feedback_id, t.tag_name
    FROM current_reviews r JOIN ai.classifications c USING (feedback_id)
    CROSS JOIN LATERAL unnest(c.tag_names) AS t(tag_name)
    WHERE r.classification_complete
), tag_stats AS (
    SELECT count(*) AS review_tags,
           count(*) - count(DISTINCT (p.feedback_id,p.tag_name)) AS duplicate_tags,
           count(*) FILTER (WHERE t.tag_name IS NULL) AS unknown_tags
    FROM pairs p LEFT JOIN ref.tags t USING (tag_name)
), review_stats AS (
    SELECT count(*) AS reviews,
           count(*) - count(DISTINCT feedback_id) AS duplicate_reviews,
           count(*) FILTER (WHERE NOT classification_complete) AS pending
    FROM current_reviews
)
SELECT (SELECT count(*) FROM raw.wb_reviews) AS raw_reviews,
       (SELECT count(*) FROM ref.products) AS products,
       (SELECT count(*) FROM ref.tags) AS tags,
       r.*, t.*
FROM review_stats r CROSS JOIN tag_stats t;
