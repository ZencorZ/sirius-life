CREATE TABLE IF NOT EXISTS tasks (
 owner_id uuid NOT NULL, id uuid NOT NULL, title text NOT NULL CHECK(length(title) BETWEEN 1 AND 160),
 day date NOT NULL, show_on_calendar boolean NOT NULL,
 version integer NOT NULL DEFAULT 1 CHECK(version>0), PRIMARY KEY(owner_id,id)
);
CREATE TABLE IF NOT EXISTS completions (
 owner_id uuid NOT NULL, id uuid NOT NULL, completed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(owner_id,id), FOREIGN KEY(owner_id,id) REFERENCES tasks ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS receipts (
 owner_id uuid NOT NULL, key uuid NOT NULL, payload jsonb NOT NULL, result jsonb NOT NULL,
 PRIMARY KEY(owner_id,key)
);

-- Convert legacy commands once. jsonb text gives the same key order for retries.
UPDATE receipts SET payload=to_jsonb(encode(sha256(convert_to(payload::text,'UTF8')),'hex'))
WHERE jsonb_typeof(payload)='object';
