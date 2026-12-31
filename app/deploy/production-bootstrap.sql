\set ON_ERROR_STOP on
\getenv deployment_id LIFE_DEPLOYMENT_ID
BEGIN;
DO $bootstrap$
DECLARE
  issuer_secret text := rtrim(pg_read_file('/run/secrets/issuer'), E'\r\n');
  app_secret text := rtrim(pg_read_file('/run/secrets/app'), E'\r\n');
  migration_secret text := rtrim(pg_read_file('/run/secrets/migrator'), E'\r\n');
  admin_secret text := rtrim(pg_read_file('/run/secrets/admin'), E'\r\n');
BEGIN
  IF current_database() <> 'life_prod' OR current_user <> 'life_prod_admin' OR
     issuer_secret IN (migration_secret, admin_secret, app_secret) OR
     least(length(issuer_secret), length(app_secret), length(migration_secret), length(admin_secret)) <> 64 OR
     issuer_secret !~ '^[a-f0-9]{64}$' OR app_secret !~ '^[a-f0-9]{64}$' OR
     migration_secret !~ '^[a-f0-9]{64}$' OR admin_secret !~ '^[a-f0-9]{64}$' OR
     app_secret IN (migration_secret, admin_secret) OR migration_secret = admin_secret THEN
    RAISE EXCEPTION 'Invalid independent production cluster credentials';
  END IF;
  EXECUTE format('CREATE ROLE life_prod_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', migration_secret);
  EXECUTE format('CREATE ROLE life_prod_issuer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', issuer_secret);
  EXECUTE format('CREATE ROLE life_prod_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', app_secret);
END
$bootstrap$;
REVOKE ALL ON DATABASE life_prod, postgres, template1 FROM PUBLIC;
GRANT CONNECT ON DATABASE life_prod TO life_prod_migrator, life_prod_app, life_prod_issuer;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO life_prod_migrator;
GRANT USAGE ON SCHEMA public TO life_prod_app, life_prod_issuer;
-- Independent cluster identity, owned by admin. It cannot be changed by runtime roles.
CREATE SCHEMA life_identity;
REVOKE ALL ON SCHEMA life_identity FROM PUBLIC;
CREATE TABLE life_identity.cluster (
  singleton boolean PRIMARY KEY CHECK (singleton),
  deployment_id text NOT NULL CHECK (deployment_id ~ '^[a-f0-9]{32}$')
);
INSERT INTO life_identity.cluster VALUES (true, :'deployment_id');
REVOKE ALL ON life_identity.cluster FROM PUBLIC;
GRANT USAGE ON SCHEMA life_identity TO life_prod_migrator, life_prod_app, life_prod_issuer;
GRANT SELECT ON life_identity.cluster TO life_prod_migrator, life_prod_app, life_prod_issuer;
COMMIT;
