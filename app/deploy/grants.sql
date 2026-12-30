\set ON_ERROR_STOP on
BEGIN;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, life_app, life_issuer;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_limits TO life_app;
GRANT SELECT ON schema_migrations TO life_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON tasks, completions, journal_entries, journal_moods, inbox_items TO life_app;
GRANT SELECT, INSERT ON receipts TO life_app;
GRANT SELECT, INSERT, UPDATE ON users, sessions TO life_app;
GRANT SELECT, UPDATE ON auth_tokens, mcp_grants, mcp_proposals, journal_proposals TO life_app;
GRANT INSERT ON auth_audit, mcp_audit TO life_app;
GRANT SELECT ON schema_migrations TO life_issuer;
-- SELECT FOR UPDATE in tokens.ts requires UPDATE on at least one column.
GRANT SELECT(id, login, active), UPDATE(created_at) ON users TO life_issuer;
GRANT SELECT(invite_login, user_id, revoked_at, consumed_at), UPDATE(revoked_at),
 INSERT(token_hash, user_id, purpose, expires_at, invite_login) ON auth_tokens TO life_issuer;
GRANT INSERT(event, user_id) ON auth_audit TO life_issuer;
COMMIT;
