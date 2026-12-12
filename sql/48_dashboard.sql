-- Count reviews with at least one negative tag only once, even for multiple complaints.
-- Retain rating sums and counts to avoid averaging unweighted daily averages.
CREATE OR REPLACE VIEW mart.dashboard_daily AS
SELECT (r.created_at AT TIME ZONE 'Europe/Moscow')::date AS day, r.model_id,
       count(*) AS total_reviews,
       count(*) FILTER (WHERE cardinality(r.tag_names) > 0) AS tagged_reviews,
       count(*) FILTER (WHERE r.classification_complete) AS processed_reviews,
       coalesce(sum(s.rating),0) AS rating_sum,
       count(s.rating) AS rated_reviews,
       count(*) FILTER (WHERE r.tag_names && ARRAY(
          SELECT tag_name FROM ref.tags WHERE sentiment = 'negative'
       )) AS critical_reviews
FROM mart.reviews r JOIN mart.review_source s USING (feedback_id)
GROUP BY 1, 2;

GRANT SELECT ON mart.dashboard_daily TO afweb, af_reviewer;
