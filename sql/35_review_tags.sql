-- Одна строка на пару «отзыв × актуальный тег». mart.reviews уже исключает
-- дубли, отсутствующие в справочнике теги и устаревшие классификации.
CREATE OR REPLACE VIEW mart.review_tags AS
SELECT r.feedback_id,
       r.nm_id,
       r.model_id,
       r.model_name,
       r.created_at,
       (r.created_at AT TIME ZONE 'Europe/Moscow')::date AS day,
       t.tag_name,
       t.sentiment
FROM mart.reviews AS r
CROSS JOIN LATERAL unnest(r.tag_names) AS a(tag_name)
JOIN mart.tags AS t ON t.tag_name = a.tag_name;

COMMENT ON VIEW mart.review_tags IS
    'Актуальные теги отзывов по артикулам из справочника. День определён по московскому времени.';
