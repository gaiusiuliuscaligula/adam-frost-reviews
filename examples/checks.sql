-- Проверка в pgAdmin. Каждый запрос выполняется отдельно и только читает данные.
-- В запросах 4–6 период совпадает с исходными фильтрами сайта.
-- Для другого периода замените SELECT в CTE period, сохранив имена since и until.
-- Пример для одного месяца
-- SELECT DATE '2025-01-01' AS since, DATE '2025-01-31' AS until

-- 1. Когда закончилась проверка всех источников? Время по Москве.
SELECT reviews_checked_at    AT TIME ZONE 'Europe/Moscow' AS wb_checked_msk,
       references_checked_at AT TIME ZONE 'Europe/Moscow' AS sheets_checked_msk,
       first_review_at       AT TIME ZONE 'Europe/Moscow' AS first_review_msk,
       latest_review_at      AT TIME ZONE 'Europe/Moscow' AS latest_review_msk
FROM mart.refresh_status;

-- 2. Итоги проверок за всю историю, без фильтров сайта.
SELECT * FROM mart.pipeline_quality;

-- 3. Все четыре счётчика должны быть равны нулю.
-- Проверяем отдельно исходный результат классификации и видимые пары.
SELECT
  (SELECT count(*) - count(DISTINCT feedback_id) FROM mart.reviews)
    AS duplicate_reviews,
  (SELECT count(*) - count(DISTINCT feedback_id) FROM ai.classifications)
    AS duplicate_classifications,
  (SELECT count(*) - count(DISTINCT (c.feedback_id, t.name))
   FROM ai.classifications AS c CROSS JOIN LATERAL unnest(c.tag_names) AS t(name))
    AS duplicate_stored_tags,
  (SELECT count(*) - count(DISTINCT (feedback_id, tag_name)) FROM mart.review_tags)
    AS duplicate_visible_tags;

-- 4. Карточки «Сводки». Первая строка — итоги сразу по всем моделям.
WITH period AS (
  SELECT ((now() AT TIME ZONE 'Europe/Moscow')::date - interval '3 months')::date AS since,
         (now() AT TIME ZONE 'Europe/Moscow')::date AS until
), stats AS (
  SELECT r.model_id, count(*) AS total,
         count(*) FILTER (WHERE r.classification_complete) AS processed,
         count(*) FILTER (WHERE cardinality(r.tag_names) > 0) AS tagged
  FROM mart.reviews AS r CROSS JOIN period AS p
  WHERE (r.created_at AT TIME ZONE 'Europe/Moscow')::date BETWEEN p.since AND p.until
  GROUP BY r.model_id
)
SELECT CASE WHEN grouping(m.model_id) = 1 THEN 'Все модели' ELSE m.model_name END AS model,
       coalesce(sum(s.total), 0) AS total_reviews,
       coalesce(sum(s.processed), 0) AS processed_reviews,
       coalesce(sum(s.tagged), 0) AS tagged_reviews,
       round(100.0 * sum(s.tagged) / nullif(sum(s.total), 0), 1) AS coverage_pct
FROM mart.models AS m LEFT JOIN stats AS s USING (model_id)
GROUP BY GROUPING SETS ((), (m.model_id, m.model_name))
ORDER BY grouping(m.model_id) DESC, m.model_name;

-- 5. Число отзывов и доля каждого тега. Знаменатель считаем до соединения с тегами.
WITH period AS (
  SELECT ((now() AT TIME ZONE 'Europe/Moscow')::date - interval '3 months')::date AS since,
         (now() AT TIME ZONE 'Europe/Moscow')::date AS until
), totals AS (
  SELECT model_id, sum(tagged_reviews) AS tagged
  FROM mart.daily_models CROSS JOIN period WHERE day BETWEEN since AND until
  GROUP BY model_id
), hits AS (
  SELECT model_id, tag_name, count(*) AS n
  FROM mart.review_tags CROSS JOIN period WHERE day BETWEEN since AND until
  GROUP BY model_id, tag_name
)
SELECT m.model_name, t.sentiment, t.tag_name,
       coalesce(h.n, 0) AS reviews_with_tag, coalesce(d.tagged, 0) AS tagged_reviews,
       round(100.0 * coalesce(h.n, 0) / nullif(d.tagged, 0), 1) AS share_pct
FROM mart.models AS m CROSS JOIN mart.tags AS t
LEFT JOIN totals AS d ON d.model_id = m.model_id
LEFT JOIN hits AS h ON h.model_id = m.model_id AND h.tag_name = t.tag_name
ORDER BY m.model_name, t.sentiment DESC, reviews_with_tag DESC, t.tag_name;

-- 6. «Динамика» → «Сравнить модели». Выбираем самый частый отрицательный
-- тег за период. Если таких нет, берём первый тег в порядке интерфейса.
WITH period AS (
  SELECT ((now() AT TIME ZONE 'Europe/Moscow')::date - interval '3 months')::date AS since,
         (now() AT TIME ZONE 'Europe/Moscow')::date AS until
), weeks AS (
  SELECT w::date AS monday, greatest(w::date, p.since) AS first_day,
         least(w::date + 6, p.until) AS last_day
  FROM period AS p
  CROSS JOIN LATERAL generate_series(date_trunc('week', p.since::timestamp),
                                     p.until::timestamp, interval '1 week') AS w
), hits AS (
  SELECT date_trunc('week', day::timestamp)::date AS monday, model_id, tag_name,
         sum(tag_count) AS n
  FROM mart.daily_tags CROSS JOIN period WHERE day BETWEEN since AND until
  GROUP BY 1, 2, 3
), chosen AS (
  SELECT t.tag_name
  FROM mart.tags AS t LEFT JOIN hits AS h USING (tag_name)
  GROUP BY t.tag_name, t.sentiment
  ORDER BY coalesce(sum(h.n) FILTER (WHERE t.sentiment = 'negative'), 0) DESC,
           t.sentiment DESC, t.tag_name
  LIMIT 1
), totals AS (
  SELECT date_trunc('week', day::timestamp)::date AS monday, model_id,
         sum(tagged_reviews) AS tagged
  FROM mart.daily_models CROSS JOIN period WHERE day BETWEEN since AND until
  GROUP BY 1, 2
)
SELECT w.first_day, w.last_day, m.model_name, c.tag_name,
       coalesce(h.n, 0) AS reviews_with_tag, coalesce(d.tagged, 0) AS tagged_reviews,
       round(100.0 * coalesce(h.n, 0) / nullif(d.tagged, 0), 1) AS share_pct
FROM weeks AS w CROSS JOIN mart.models AS m CROSS JOIN chosen AS c
LEFT JOIN totals AS d ON d.monday = w.monday AND d.model_id = m.model_id
LEFT JOIN hits AS h ON h.monday = w.monday AND h.model_id = m.model_id AND h.tag_name = c.tag_name
ORDER BY w.first_day, m.model_name;

-- 7. Сверка дневных числителей с парами «отзыв × тег». Ожидается ноль строк.
-- Группировка учитывает и отзывы, у которых источник не передал дату.
WITH counts AS (
  SELECT day, model_id, tag_name, count(*) AS counted, 0 AS displayed
  FROM mart.review_tags GROUP BY day, model_id, tag_name
  UNION ALL
  SELECT day, model_id, tag_name, 0, tag_count FROM mart.daily_tags
)
SELECT day, model_id, tag_name, sum(counted) AS counted, sum(displayed) AS displayed
FROM counts
GROUP BY day, model_id, tag_name
HAVING sum(counted) <> sum(displayed)
ORDER BY day, model_id, tag_name;
