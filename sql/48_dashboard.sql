-- Count reviews with at least one negative tag only once, even for multiple complaints.
-- Retain rating sums and counts to avoid averaging unweighted daily averages.
CREATE OR REPLACE VIEW mart.dashboard_daily AS
WITH reviews AS (
    SELECT r.*, s.rating,
           r.has_text AND r.classification_complete AND cardinality(r.tag_names) = 0 AS untagged_text
    FROM mart.reviews r JOIN mart.review_source s USING (feedback_id)
)
SELECT (r.created_at AT TIME ZONE 'Europe/Moscow')::date AS day, r.model_id,
       count(*) AS total_reviews,
       count(*) FILTER (WHERE cardinality(r.tag_names) > 0) AS tagged_reviews,
       count(*) FILTER (WHERE r.classification_complete) AS processed_reviews,
       coalesce(sum(r.rating),0) AS rating_sum,
       count(r.rating) AS rated_reviews,
       count(*) FILTER (WHERE r.tag_names && ARRAY(
          SELECT tag_name FROM ref.tags WHERE sentiment = 'negative'
       )) AS critical_reviews,
       count(*) FILTER (WHERE NOT r.has_text) AS empty_reviews,
       coalesce(sum(r.rating) FILTER (WHERE NOT r.has_text), 0) AS empty_rating_sum,
       count(r.rating) FILTER (WHERE NOT r.has_text) AS empty_rated_reviews,
       count(*) FILTER (WHERE NOT r.has_text AND r.classification_complete) AS empty_processed_reviews,
       count(*) FILTER (WHERE r.untagged_text) AS untagged_text_reviews,
       coalesce(sum(r.rating) FILTER (WHERE r.untagged_text), 0) AS untagged_text_rating_sum,
       count(r.rating) FILTER (WHERE r.untagged_text) AS untagged_text_rated_reviews
FROM reviews r
GROUP BY 1, 2;

GRANT SELECT ON mart.dashboard_daily TO afweb, af_reviewer;
