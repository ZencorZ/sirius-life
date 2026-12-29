CREATE TABLE IF NOT EXISTS users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 login text UNIQUE NOT NULL,
 password_hash text NOT NULL,
 active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 token_hash text UNIQUE NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 last_seen timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL DEFAULT now()+interval '14 days',
 revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS sessions_owner ON sessions(user_id);
CREATE TABLE IF NOT EXISTS auth_tokens (
 token_hash text PRIMARY KEY,
 user_id uuid REFERENCES users ON DELETE CASCADE,
 purpose text NOT NULL CHECK ((purpose='invite' AND user_id IS NULL) OR (purpose='reset' AND user_id IS NOT NULL)),
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz
);
CREATE TABLE IF NOT EXISTS auth_audit (
 created_at timestamptz NOT NULL DEFAULT now(),
 user_id uuid REFERENCES users ON DELETE SET NULL,
 event text NOT NULL
);
