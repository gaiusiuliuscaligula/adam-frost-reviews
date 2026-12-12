CREATE SCHEMA IF NOT EXISTS ai;
CREATE SCHEMA IF NOT EXISTS mart;

CREATE TABLE IF NOT EXISTS ai.classifications (
    feedback_id text PRIMARY KEY,
    input_hash text NOT NULL,
    tag_names text[] NOT NULL DEFAULT '{}',
    model text NOT NULL,
    classified_at timestamptz NOT NULL DEFAULT now()
);

-- Ignore customer identity, media, order data and all other unrelated fields.
-- Free-form text is still buyer-provided: remove common emails, phone numbers and URLs.
CREATE OR REPLACE FUNCTION mart.review_text(value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT btrim(regexp_replace(regexp_replace(regexp_replace(
        coalesce(value, ''),
        '[[:alnum:]_.%+-]+@[[:alnum:].-]+\.[[:alpha:]]{2,}', '[email]', 'gi'),
        '(https?://|www\.)[^[:space:]]+', '[ссылка]', 'gi'),
        '(^|[^[:alnum:]])(\+?7|8)[[:space:](-]*[0-9]{3}[[:space:])-]*[0-9]{3}[[:space:]-]*[0-9]{2}[[:space:]-]*[0-9]{2}($|[^[:alnum:]])',
        '\1[телефон]\3', 'g'))
$$;

CREATE OR REPLACE VIEW mart.models AS
SELECT DISTINCT model_id, model_name FROM ref.products;

CREATE OR REPLACE VIEW mart.tags AS
SELECT tag_name, description, sentiment, model_related FROM ref.tags;

-- Match Python str.strip() independently of the database locale. In particular
-- a non-breaking space or a line break is not buyer-provided text.
CREATE OR REPLACE FUNCTION mart.has_review_text(review_text text, pros text, cons text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT btrim(
        coalesce(review_text, '') || coalesce(pros, '') || coalesce(cons, ''),
        U&'\0009\000A\000B\000C\000D\001C\001D\001E\001F\0020\0085\00A0\1680'
        || U&'\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000'
    ) <> ''
$$;

CREATE OR REPLACE VIEW mart.review_source AS
SELECT w.feedback_id, w.nm_id, p.model_id, p.model_name,
       coalesce(nullif(btrim(w.payload #>> '{productDetails,productName}'), ''), p.model_name) AS product_name,
       w.created_at,
       CASE WHEN w.payload->>'productValuation' ~ '^[1-5]$'
            THEN (w.payload->>'productValuation')::integer END AS rating,
       mart.review_text(w.payload->>'text') AS review_text,
       mart.review_text(w.payload->>'pros') AS pros,
       mart.review_text(w.payload->>'cons') AS cons,
       length(btrim(coalesce(w.payload #>> '{answer,text}', ''))) > 0 AS has_answer,
       mart.has_review_text(w.payload->>'text', w.payload->>'pros', w.payload->>'cons') AS has_text
FROM raw.wb_reviews w JOIN ref.products p ON p.nm_id = w.nm_id;

CREATE OR REPLACE FUNCTION mart.tag_input_hash(review_text text, pros text, cons text, dictionary_hash text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT encode(sha256(convert_to(jsonb_build_array(review_text, pros, cons, dictionary_hash)::text, 'UTF8')), 'hex')
$$;

CREATE OR REPLACE VIEW mart.tag_inputs AS
SELECT r.feedback_id,
       mart.tag_input_hash(r.review_text, r.pros, r.cons, s.normalized_hash) AS input_hash,
       r.review_text, r.pros, r.cons, r.created_at
FROM mart.review_source r JOIN ref.sync_state s ON s.source = 'tags';

CREATE OR REPLACE VIEW mart.tag_queue AS
SELECT i.feedback_id, i.input_hash, i.review_text, i.pros, i.cons, i.created_at
FROM mart.tag_inputs i
WHERE NOT EXISTS (
    SELECT 1 FROM ai.classifications c
    WHERE c.feedback_id = i.feedback_id AND c.input_hash = i.input_hash
);

CREATE OR REPLACE VIEW mart.reply_inputs AS
SELECT r.feedback_id, r.nm_id, r.model_id, r.model_name, r.product_name, r.created_at, r.rating,
       r.review_text, r.pros, r.cons, r.has_answer,
       encode(sha256(convert_to(jsonb_build_array(
           r.model_name, r.product_name, r.rating, r.review_text, r.pros, r.cons, r.has_answer)::text, 'UTF8')), 'hex') AS input_hash
FROM mart.review_source r;

CREATE OR REPLACE VIEW mart.reviews AS
SELECT r.feedback_id, r.nm_id, r.model_id, r.model_name, r.created_at,
       CASE WHEN r.has_text THEN ARRAY(
          SELECT DISTINCT tag.tag_name FROM ref.tags tag WHERE tag.tag_name = ANY(c.tag_names)
          ORDER BY tag.tag_name
       ) ELSE '{}'::text[] END AS tag_names,
       c.feedback_id IS NOT NULL AS classification_complete,
       r.has_text,
       CASE WHEN NOT r.has_text THEN 'Без текста' END AS service_tag
FROM mart.review_source r
LEFT JOIN ref.sync_state s ON s.source = 'tags'
LEFT JOIN ai.classifications c ON c.feedback_id = r.feedback_id AND
    c.input_hash = mart.tag_input_hash(r.review_text, r.pros, r.cons, s.normalized_hash);

COMMENT ON COLUMN mart.reviews.tag_names IS
    'Только актуальные тематические теги из справочника. Охват и доли тем считаются по этому массиву.';
COMMENT ON COLUMN mart.reviews.service_tag IS
    'Служебная метка «Без текста» при отсутствии текста, достоинств и недостатков. Вычисляется сразу, независимо от очереди ИИ.';

CREATE OR REPLACE VIEW mart.daily_models AS
SELECT (created_at AT TIME ZONE 'Europe/Moscow')::date AS day, model_id, model_name,
       count(*) AS total_reviews,
       count(*) FILTER (WHERE cardinality(tag_names) > 0) AS tagged_reviews,
       count(*) FILTER (WHERE classification_complete) AS processed_reviews
FROM mart.reviews GROUP BY 1, 2, 3;

CREATE OR REPLACE VIEW mart.daily_tags AS
SELECT (r.created_at AT TIME ZONE 'Europe/Moscow')::date AS day, r.model_id,
       t.tag_name, count(*) AS tag_count
FROM mart.reviews r CROSS JOIN LATERAL unnest(r.tag_names) AS t(tag_name)
GROUP BY 1, 2, 3;

CREATE OR REPLACE VIEW mart.refresh_status AS
SELECT (SELECT CASE WHEN count(*) = 2 THEN min(last_checked_at) END
        FROM ref.sync_state WHERE source IN ('products','tags')) AS references_checked_at,
       (SELECT CASE WHEN count(completed_at) = 3 THEN min(completed_at) END
        FROM etl.wb_sync_state WHERE stream IN ('recent_answered','recent_unanswered','recent_archive')) AS reviews_checked_at,
       min(created_at) AS first_review_at, max(created_at) AS latest_review_at
FROM mart.review_source;
