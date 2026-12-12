-- Save the approved style excerpt, never an extra copy of the buyer's review.
-- The input hash does not include the WB answer. Track the exact answer shown
-- to the editor separately so an upstream edit cannot silently change a sample.
CREATE TABLE IF NOT EXISTS ai.reply_examples (
    feedback_id text PRIMARY KEY,
    source text NOT NULL CHECK (source IN ('wb', 'draft')),
    body text NOT NULL CHECK (length(body) BETWEEN 1 AND 600),
    input_hash text NOT NULL,
    source_hash text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE VIEW mart.reply_examples AS
SELECT e.feedback_id, e.source, e.body, e.input_hash, e.created_at,
       r.model_name, r.rating, r.review_text, r.pros, r.cons,
       coalesce(e.input_hash = r.input_hash AND
         CASE WHEN e.source = 'wb' THEN
           r.has_answer AND r.answer_state = 'wbRu' AND
           e.source_hash = encode(sha256(convert_to(r.answer_text, 'UTF8')), 'hex')
         ELSE
           NOT r.has_answer AND NOT r.stale AND
           e.source_hash = encode(sha256(convert_to(r.body, 'UTF8')), 'hex')
         END, false) AS active
FROM ai.reply_examples e
LEFT JOIN mart.reply_queue r USING (feedback_id);
