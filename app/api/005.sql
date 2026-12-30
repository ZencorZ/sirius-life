ALTER TABLE tasks ADD COLUMN IF NOT EXISTS details text CHECK (length(details) BETWEEN 1 AND 4000);
CREATE TABLE IF NOT EXISTS inbox_items (
 owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 created_at timestamptz NOT NULL DEFAULT now(),
 body text CHECK(length(body) BETWEEN 1 AND 4000),
 version int NOT NULL DEFAULT 1 CHECK(version>0),
 archived boolean NOT NULL DEFAULT false,
 target_type text CHECK(target_type IN ('task','journal')),
 target_id uuid,
 PRIMARY KEY(owner_id,id),
 UNIQUE(owner_id,target_type,target_id),
 CHECK ((body IS NOT NULL AND target_type IS NULL AND target_id IS NULL)
 OR (body IS NULL AND target_type IS NOT NULL AND target_id IS NOT NULL AND NOT archived))
);
CREATE INDEX IF NOT EXISTS inbox_queue ON inbox_items(owner_id,archived,created_at DESC,id) WHERE target_id IS NULL;
