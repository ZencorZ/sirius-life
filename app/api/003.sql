CREATE TABLE IF NOT EXISTS mcp_grants (
 id text PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 client text NOT NULL, scopes text[] NOT NULL, expires timestamptz NOT NULL, revoked timestamptz, interaction_hash text NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS mcp_proposals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), grant_id text NOT NULL REFERENCES mcp_grants ON DELETE CASCADE,
 task_id uuid NOT NULL, version int NOT NULL, request_id uuid NOT NULL,
 expires timestamptz NOT NULL DEFAULT now()+interval '5 minutes',
 decision text CHECK (decision IN ('approve','reject')), UNIQUE(grant_id,request_id)
);
CREATE TABLE IF NOT EXISTS mcp_audit (
 event uuid PRIMARY KEY DEFAULT gen_random_uuid(), at timestamptz NOT NULL DEFAULT now(),
 owner_id uuid NOT NULL, grant_id text NOT NULL, client text NOT NULL, action text NOT NULL,
 object_id uuid, request_id uuid, outcome text NOT NULL, before_version int, after_version int, proposal_id uuid
);
