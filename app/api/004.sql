CREATE TABLE IF NOT EXISTS journal_entries (
 owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 id uuid NOT NULL DEFAULT gen_random_uuid(), day date NOT NULL,
 at_time time without time zone, title text, body text NOT NULL CHECK(length(body) BETWEEN 1 AND 4000),
 version int NOT NULL DEFAULT 1 CHECK(version>0), PRIMARY KEY(owner_id,id)
);
CREATE INDEX IF NOT EXISTS journal_days ON journal_entries(owner_id,day,at_time,id);
CREATE TABLE IF NOT EXISTS journal_moods (
 owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, day date NOT NULL,
 mood smallint CHECK(mood BETWEEN 0 AND 4), version int NOT NULL CHECK(version>0),
 PRIMARY KEY(owner_id,day)
);
CREATE TABLE IF NOT EXISTS journal_proposals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 grant_id text REFERENCES mcp_grants ON DELETE CASCADE,
 target_type text NOT NULL DEFAULT 'journal' CHECK(target_type='journal'),
 entry_id uuid NOT NULL, version int NOT NULL,
 expires timestamptz NOT NULL DEFAULT now()+interval '5 minutes',
 decision text CHECK(decision IN ('approve','reject'))
);
