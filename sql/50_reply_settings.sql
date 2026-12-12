-- One brand, one shared set of generation settings. Null means the current
-- built-in clothing prompt. Deployments preserve any custom instructions.
CREATE TABLE IF NOT EXISTS ai.reply_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    prompt text CHECK (char_length(btrim(prompt)) BETWEEN 1 AND 6000),
    tone text NOT NULL DEFAULT 'warm' CHECK (tone IN ('warm','neutral','formal')),
    max_chars integer NOT NULL DEFAULT 280 CHECK (max_chars BETWEEN 120 AND 600),
    signature text NOT NULL DEFAULT '' CHECK (char_length(signature) <= 60),
    allow_emoji boolean NOT NULL DEFAULT false,
    revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
    updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO ai.reply_settings (singleton) VALUES (true) ON CONFLICT DO NOTHING;

ALTER TABLE ai.reply_drafts ADD COLUMN IF NOT EXISTS settings_revision integer;
