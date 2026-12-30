#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
case "${LIFE_SECRET_DIR:?absolute external secret directory required}" in /*) ;; *) exit 2 ;; esac
case "${LIFE_REVISION:?commit required}" in *[!0-9a-f]*) exit 2 ;; esac
[ "${#LIFE_REVISION}" -eq 40 ] || exit 2
dc() { docker compose -p sirius-life-staging -f compose.yaml --profile staging "$@"; }
# Only the isolated DB container ever receives admin credentials.
admin() {
  dc exec -T db sh -ec 'export PGPASSWORD="$(cat /run/secrets/admin)" PGUSER=life_admin PGHOST=127.0.0.1; exec "$@"' sh "$@"
}
owner() {
  dc exec -T db sh -ec 'export PGPASSWORD="$(cat /run/secrets/migrator)" PGUSER=life_migrator PGHOST=127.0.0.1; exec "$@"' sh "$@"
}
case "${1:-}" in
  config) dc --profile jobs config -q ;;
  build) dc build --pull web ;;
  db) dc up -d --wait db ;;
  migrate)
    dc run --rm migrate
    owner psql -X -v ON_ERROR_STOP=1 -d life_stage < grants.sql
    dc run --rm check ;;
  check) dc run --rm check ;;
  web) dc up -d --wait web ;;
  smoke)
    dc exec -T web node --input-type=module -e '
      for (const [path, code] of [["/",200],["/health/live",204],["/health/ready",204],["/api/tasks",401],["/api/inbox",401],["/runtime.mjs",404],["/mcp",404]]) {
        const r = await fetch("http://127.0.0.1:8080"+path,{redirect:"manual"});
        if (r.status !== code) throw Error(path+" unexpected status "+r.status);
      }' ;;
  backup)
    file=${2:?new absolute dump path required}
    case "$file" in /*) ;; *) exit 2 ;; esac
    set -C
    owner pg_dump -Fc -d life_stage > "$file"
    owner pg_restore --list < "$file" >/dev/null
    sha256sum < "$file" > "$file.sha256" ;;
  restore)
    file=${2:?dump required}
    db=${3:?unused life_restore_NAME required}
    case "$db" in life_restore_?*) ;; *) exit 2 ;; esac
    case "$db" in *[!a-z0-9_]*) exit 2 ;; esac
    [ "${#db}" -le 63 ] || exit 2
    [ "$(sha256sum < "$file")" = "$(cat "$file.sha256")" ] || exit 1
    admin createdb -T template0 "$db"
    admin psql -X -v ON_ERROR_STOP=1 -d "$db" -c "REVOKE ALL ON DATABASE $db FROM PUBLIC; GRANT CONNECT ON DATABASE $db TO life_migrator; REVOKE ALL ON SCHEMA public FROM PUBLIC; GRANT USAGE, CREATE ON SCHEMA public TO life_migrator"
    owner pg_restore --exit-on-error --single-transaction --no-owner --no-acl -d "$db" < "$file"
    dc run --rm -e LIFE_PG_DATABASE="$db" migrate check-schema
    owner psql -X -v ON_ERROR_STOP=1 -d "$db" -c 'SELECT count(*) FROM tasks; SELECT count(*) FROM journal_entries; SELECT count(*) FROM inbox_items;' ;;
  stop) dc stop web ;;
  *) echo 'config | build | db | migrate | check | web | smoke | backup FILE | restore FILE NEW_DB | stop' >&2; exit 2 ;;
esac
