CREATE SCHEMA IF NOT EXISTS raw;
CREATE SCHEMA IF NOT EXISTS ref;

CREATE TABLE IF NOT EXISTS raw.sheet_snapshots (
    source text NOT NULL,
    content_hash text NOT NULL,
    spreadsheet_id text NOT NULL,
    sheet_gid bigint NOT NULL,
    rows jsonb NOT NULL,
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (source, content_hash)
);

CREATE TABLE IF NOT EXISTS ref.sync_state (
    source text PRIMARY KEY,
    content_hash text NOT NULL,
    normalized_hash text NOT NULL,
    last_checked_at timestamptz NOT NULL,
    last_changed_at timestamptz NOT NULL,
    FOREIGN KEY (source, content_hash) REFERENCES raw.sheet_snapshots(source, content_hash)
);

CREATE TABLE IF NOT EXISTS ref.products (
    nm_id bigint PRIMARY KEY CHECK (nm_id > 0),
    model_id text NOT NULL,
    model_name text NOT NULL,
    variant_code text NOT NULL,
    variant_name text NOT NULL
);
CREATE INDEX IF NOT EXISTS ref_products_model ON ref.products(model_id);

CREATE TABLE IF NOT EXISTS ref.tags (
    tag_name text PRIMARY KEY,
    description text NOT NULL,
    sentiment text NOT NULL CHECK (sentiment IN ('positive', 'negative')),
    model_related boolean NOT NULL
);
