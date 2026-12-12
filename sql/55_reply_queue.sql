-- The web role only needs cleaned text, WB's answer status and media flags.
-- Keep raw review data, customer details and media links out of the queue.
CREATE OR REPLACE VIEW mart.reply_queue AS
SELECT r.feedback_id, r.nm_id, r.model_id, r.model_name, r.product_name,
       r.created_at, r.rating, r.review_text, r.pros, r.cons, r.input_hash,
       r.has_answer,
       CASE WHEN r.has_answer THEN mart.review_text(w.payload #>> '{answer,text}') END AS answer_text,
       w.payload #>> '{answer,state}' AS answer_state,
       coalesce(jsonb_typeof(w.payload->'photoLinks') = 'array' AND
                w.payload->'photoLinks' <> '[]'::jsonb, false) AS has_photo,
       coalesce(jsonb_typeof(w.payload->'video') = 'object' AND
                w.payload->'video' <> '{}'::jsonb, false) AS has_video,
       concat(w.payload->>'text', w.payload->>'pros', w.payload->>'cons') ~ '[^[:space:]]' AS has_text,
       -- WB does not identify which service sent a reply. Only compare text.
       CASE WHEN r.has_answer AND d.body IS NOT NULL THEN
            btrim(regexp_replace(w.payload #>> '{answer,text}', '[[:space:]]+', ' ', 'g')) =
            btrim(regexp_replace(d.body, '[[:space:]]+', ' ', 'g'))
            ELSE false END AS draft_matches,
       d.body, d.needs_review, coalesce(d.revision, 0) AS revision, d.updated_at,
       NOT r.has_answer AND coalesce(d.input_hash <> r.input_hash, false) AS stale,
       NOT r.has_answer AND coalesce(d.model <> 'editor' AND
           d.settings_revision IS DISTINCT FROM s.revision, false) AS settings_changed,
       coalesce(d.model = 'template', false) AS from_template
FROM mart.reply_inputs r
JOIN raw.wb_reviews w USING (feedback_id)
LEFT JOIN ai.reply_drafts d USING (feedback_id)
CROSS JOIN (SELECT revision FROM ai.reply_settings WHERE singleton) s;
