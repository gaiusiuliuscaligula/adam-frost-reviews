REVOKE CREATE ON SCHEMA public FROM PUBLIC;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='afpublish') THEN
        CREATE ROLE afpublish LOGIN;
    END IF;
END $$;
GRANT CONNECT ON DATABASE adam_frost TO afpublish;
GRANT USAGE ON SCHEMA mart,ai TO afpublish;
GRANT SELECT ON mart.reply_queue, ai.reply_settings, ai.reply_drafts, ai.reply_attempts TO afpublish;
-- SELECT FOR SHARE locks the opt-in and the exact draft through the WB request.
GRANT UPDATE(updated_at) ON ai.reply_settings, ai.reply_drafts TO afpublish;
GRANT UPDATE(attempted_at) ON ai.reply_attempts TO afpublish;
GRANT SELECT,INSERT,UPDATE ON ai.reply_publications TO afpublish;
GRANT USAGE ON SCHEMA raw,ref,etl TO afingest;
GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA raw,etl,ref TO afingest;
GRANT DELETE ON ref.tags,ref.products TO afingest;
GRANT USAGE ON SCHEMA mart,ai TO afagent,afweb;
GRANT SELECT ON mart.tags,mart.tag_inputs,mart.tag_queue TO afagent;
GRANT SELECT,INSERT,UPDATE ON ai.classifications TO afagent;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai.classification_stage TO afagent;
GRANT SELECT ON mart.pipeline_quality TO afexport;
GRANT SELECT ON mart.models,mart.tags,mart.reviews,mart.daily_models,mart.daily_tags,
    mart.refresh_status,mart.reply_inputs,mart.reply_queue TO afweb;
GRANT SELECT,INSERT,UPDATE ON ai.reply_drafts TO afweb;
GRANT SELECT,UPDATE ON ai.reply_settings TO afweb;
GRANT SELECT,INSERT,UPDATE,DELETE ON ai.reply_examples TO afweb;
GRANT SELECT ON mart.reply_examples TO afweb;
GRANT SELECT,INSERT,UPDATE ON ai.reply_attempts TO afweb;
GRANT USAGE ON SCHEMA raw,ref,mart TO afexport;
GRANT SELECT ON raw.wb_reviews,raw.sheet_snapshots,ref.sync_state,ref.products,ref.tags,
    mart.daily_models,mart.daily_tags,mart.refresh_status TO afexport;

GRANT CONNECT ON DATABASE adam_frost TO af_manager, af_reviewer;
GRANT USAGE, CREATE ON SCHEMA raw,ref,etl,ai,mart TO af_manager;
GRANT ALL ON ALL TABLES IN SCHEMA raw,ref,etl,ai,mart TO af_manager;
GRANT ALL ON ALL SEQUENCES IN SCHEMA raw,ref,etl,ai,mart TO af_manager;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA raw,ref,etl,ai,mart
    GRANT ALL ON TABLES TO af_manager;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA raw,ref,etl,ai,mart
    GRANT ALL ON SEQUENCES TO af_manager;
GRANT USAGE ON SCHEMA ref,ai,mart TO af_reviewer;
GRANT SELECT ON ref.products,ref.tags,ai.classifications,mart.models,mart.tags,mart.review_labels,
    mart.review_tags,mart.reviews,mart.daily_models,mart.daily_tags,mart.refresh_status,
    mart.review_source,mart.pipeline_quality TO af_reviewer;
ALTER ROLE af_reviewer SET default_transaction_read_only = on;
ALTER ROLE af_reviewer SET statement_timeout = '45s';
ALTER ROLE af_reviewer SET idle_in_transaction_session_timeout = '120s';
ALTER ROLE af_reviewer SET work_mem = '4MB';
ALTER ROLE af_reviewer CONNECTION LIMIT 10;
