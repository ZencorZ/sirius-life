-- Old unbound invitations cannot safely be attributed to a login.
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS invite_login text;
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS revoked_at timestamptz;
UPDATE auth_tokens SET revoked_at=now()
 WHERE purpose='invite' AND invite_login IS NULL AND consumed_at IS NULL AND revoked_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS live_invitation ON auth_tokens(invite_login)
 WHERE purpose='invite' AND consumed_at IS NULL AND revoked_at IS NULL;

-- Never accept an HTTP dev token in the TLS profile or vice versa.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS secure_web boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS auth_limits(
 bucket text PRIMARY KEY,
 hits integer NOT NULL CHECK(hits>0),
 until_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_limit_expiry ON auth_limits(until_at);
