\set ON_ERROR_STOP on
BEGIN;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, life_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_limits TO life_app;
GRANT SELECT ON schema_migrations TO life_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON tasks, completions, journal_entries, journal_moods, inbox_items TO life_app;
GRANT SELECT, INSERT ON receipts TO life_app;
GRANT SELECT, INSERT, UPDATE ON users, sessions TO life_app;
GRANT SELECT, UPDATE ON auth_tokens, mcp_grants, mcp_proposals, journal_proposals TO life_app;
GRANT INSERT ON auth_audit, mcp_audit TO life_app;
COMMIT;
