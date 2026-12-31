\set ON_ERROR_STOP on
BEGIN;
DO $bootstrap$
DECLARE
  issuer_secret text := rtrim(pg_read_file('/run/secrets/issuer'), E'\r\n');
  app_secret text := rtrim(pg_read_file('/run/secrets/app'), E'\r\n');
  migration_secret text := rtrim(pg_read_file('/run/secrets/migrator'), E'\r\n');
  admin_secret text := rtrim(pg_read_file('/run/secrets/admin'), E'\r\n');
BEGIN
  IF issuer_secret IN (migration_secret, admin_secret, app_secret) OR least(length(issuer_secret), length(app_secret), length(migration_secret), length(admin_secret)) < 32
     OR app_secret IN (migration_secret, admin_secret) OR migration_secret = admin_secret THEN
    RAISE EXCEPTION 'Provide four independent staging passwords';
  END IF;
  EXECUTE format('CREATE ROLE life_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', migration_secret);
  EXECUTE format('CREATE ROLE life_issuer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', issuer_secret);
  EXECUTE format('CREATE ROLE life_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', app_secret);
END
$bootstrap$;
REVOKE ALL ON DATABASE life_stage FROM PUBLIC;
GRANT CONNECT ON DATABASE life_stage TO life_migrator, life_app, life_issuer;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO life_migrator;
GRANT USAGE ON SCHEMA public TO life_app, life_issuer;
COMMIT;
