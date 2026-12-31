#!/usr/bin/env bash
# Synthetic only. Never invoke on VPS/self-hosted runner.
set -euo pipefail
umask 077
[[ "$EUID" == 0 && "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted &&
  "${GITHUB_REPOSITORY:-}" == ZencorZ/sirius-life && "${GITHUB_REF:-}" == refs/heads/feature/backup-native &&
  "${GITHUB_EVENT_NAME:-}" == push && "${GITHUB_SHA:-}" =~ ^[a-f0-9]{40}$ &&
  "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ &&
  "${CI_SOURCE:-}" == "${RUNNER_TEMP:-}/life-backup-source-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT" &&
  "$(uname -m)" == x86_64 && "$(docker context show)" == default && -z "${DOCKER_HOST:-}${DOCKER_CONTEXT:-}" ]]
head=$(git -c safe.directory="$CI_SOURCE" -C "$CI_SOURCE" rev-parse HEAD)
status=$(GIT_OPTIONAL_LOCKS=0 git -c safe.directory="$CI_SOURCE" -C "$CI_SOURCE" status --porcelain)
[[ "$head" == "$GITHUB_SHA" && -z "$status" ]]
[[ "$(docker context inspect default -f '{{.Endpoints.docker.Host}}')" == unix:///var/run/docker.sock ]]
[[ "$(age --version)" =~ ^v?1\.1\.1$ ]]
[[ "$(realpath "$CI_SOURCE")" == "$CI_SOURCE" && "$RUNNER_TEMP" == /* ]]
[[ "$(git -c safe.directory="$CI_SOURCE" -C "$CI_SOURCE" rev-parse "$REVIEWED_BACKUP^{tree}")" == "$REVIEWED_BACKUP_TREE" ]]
git -c safe.directory="$CI_SOURCE" -C "$CI_SOURCE" merge-base --is-ancestor "$REVIEWED_BACKUP" "$GITHUB_SHA"
cd "$CI_SOURCE/app"
export PYTHONDONTWRITEBYTECODE=1
python3 -m unittest discover -s deploy/backup -p 'test_*.py'
# No other project names, volumes, or networks are selected by the harness.
run="life-backup-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT-$(openssl rand -hex 6)"
tag="io.sirius-life.backup-ci=$run"
qa="$RUNNER_TEMP/$run"
mkdir -m 0700 "$qa"
for dir in scratch backups keys; do mkdir -m 0700 "$qa/$dir"; done
pg='postgres:18.7-bookworm@sha256:d010eedf02d9fddccef1645e12d6ea4154b2b412606e130bc2149740613fcbc0'
image="$run:app"
builder="$run"
builder_created=0
image_created=0
exec 3>&1 4>&2
for kind in source recovery disaster; do
  if docker container inspect "$run-$kind" >/dev/null 2>&1; then exit 1; fi
  if docker network inspect "$run-$kind-net" >/dev/null 2>&1; then exit 1; fi
  if docker volume inspect "$run-$kind-vol" >/dev/null 2>&1; then exit 1; fi
done
if docker image inspect "$image" >/dev/null 2>&1; then exit 1; fi
if docker buildx inspect "$builder" >/dev/null 2>&1; then exit 1; fi
for kind in container network volume; do
  ids=$(docker "$kind" ls -q --filter "label=$tag")
  [[ -z "$ids" ]]
done
ids=$(docker ps -aq --filter "label=$tag")
[[ -z "$ids" ]]
cleanup() {
  local rc=$? bad=0 item ids
  trap - EXIT INT TERM
  set +e
  ids=$(docker ps -aq --filter "label=$tag") || { ids=; bad=1; }
  while read -r item; do
    [[ -z "$item" ]] && continue
    [[ "$(docker inspect -f '{{index .Config.Labels "io.sirius-life.backup-ci"}}' "$item")" == "$run" ]] &&
      docker rm -f "$item" >/dev/null 2>&1 || bad=1
  done <<< "$ids"
  ids=$(docker network ls -q --filter "label=$tag") || { ids=; bad=1; }
  while read -r item; do
    [[ -z "$item" ]] && continue
    [[ "$(docker network inspect -f '{{index .Labels "io.sirius-life.backup-ci"}}' "$item")" == "$run" ]] &&
      docker network rm "$item" >/dev/null 2>&1 || bad=1
  done <<< "$ids"
  ids=$(docker volume ls -q --filter "label=$tag") || { ids=; bad=1; }
  while read -r item; do
    [[ -z "$item" ]] && continue
    [[ "$(docker volume inspect -f '{{index .Labels "io.sirius-life.backup-ci"}}' "$item")" == "$run" ]] &&
      docker volume rm "$item" >/dev/null 2>&1 || bad=1
  done <<< "$ids"
  if (( builder_created )); then docker buildx rm "$builder" >/dev/null 2>&1 || bad=1; fi
  if (( image_created )); then
    [[ "$(docker image inspect -f '{{.Id}}' "$image")" == "$image_id" ]] && docker image rm "$image" >/dev/null 2>&1 || bad=1
  fi
  for kind in container network volume; do
    ids=$(docker "$kind" ls -q --filter "label=$tag") || bad=1
    [[ -z "$ids" ]] || bad=1
  done
  ids=$(docker ps -aq --filter "label=$tag") || bad=1
  [[ -z "$ids" ]] || bad=1
  [[ "$qa" == "$RUNNER_TEMP/$run" && "$run" =~ ^life-backup-[0-9]+-[0-9]+-[a-f0-9]{12}$ ]] &&
    rm -rf -- "$qa" || bad=1
  if (( rc || bad )); then echo 'BACKUP_NATIVE_SYNTHETIC_FAILED' >&3; exit 1; fi
  echo 'BACKUP_NATIVE_SYNTHETIC_PASS' >&3
}
trap cleanup EXIT
trap 'exit 1' INT TERM
# Raw DB, build and crypto output held only in ephemeral private work directory.
exec >>"$qa/private.log" 2>&1
notice() { printf '%s\n' "$1" >&3; }
disk=$(docker info -f '{{.DockerRootDir}}')
capacity() {
  awk -v min="$1" '/^MemAvailable:/ {ok=$2>=min*1024} END {exit !ok}' /proc/meminfo &&
    df -Pk "$disk" | awk -v min="$2" 'NR==2 {ok=$4>=min*1048576} END {exit !ok}'
}
capacity 2500 15
guarded() {
  "$@" <&0 & local pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if ! capacity 900 8; then kill "$pid" 2>/dev/null || :; wait "$pid" 2>/dev/null || :; return 1; fi
    sleep 2
  done
  wait "$pid" || return 1
  capacity 900 8
}
guarded timeout -k 10 180 docker pull --platform linux/amd64 "$pg"
docker buildx create --driver docker-container --name "$builder" --driver-opt memory=1280m,memory-swap=1280m,cpu-period=100000,cpu-quota=75000,restart-policy=no >/dev/null
builder_created=1
docker buildx inspect --bootstrap "$builder" >/dev/null
[[ "$(docker inspect -f '{{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{.HostConfig.CpuQuota}} {{.HostConfig.CpuPeriod}}' "buildx_buildkit_${builder}0")" == '1342177280 1342177280 75000 100000' ]]
guarded timeout -k 15 900 docker buildx build --builder "$builder" --platform linux/amd64 --pull --load -f deploy/Dockerfile --target production -t "$image" .
image_id=$(docker image inspect -f '{{.Id}}' "$image")
image_created=1
docker buildx rm "$builder" >/dev/null
builder_created=0
image_id=$(docker image inspect -f '{{.Id}}' "$image")
[[ "$(docker image inspect -f '{{.Os}}/{{.Architecture}} {{.Config.User}}' "$image")" == 'linux/amd64 node' ]]
notice 'Native pinned PostgreSQL and actual app image ready'
role_cmd() {
  local cid=$1 role=$2; shift 2
  [[ "$role" =~ ^(admin|migrator|app|issuer)$ ]]
  timeout -k 5 120 docker exec -i "$cid" sh -ec 'r=$1; shift; export PGPASSWORD="$(cat "/run/secrets/$r")" PGUSER="life_prod_$r" PGHOST=127.0.0.1; exec timeout -k 5 110 "$@"' sh "$role" "$@"
}
owner() { local cid=$1; shift; role_cmd "$cid" migrator psql -X -v ON_ERROR_STOP=1 -Atq -d life_prod "$@"; }
admin() { local cid=$1; shift; role_cmd "$cid" admin psql -X -v ON_ERROR_STOP=1 -Atq -d life_prod "$@"; }
start_db() {
  local kind=$1 marker=$2 dir="$qa/$1" net="$run-$1-net" vol="$run-$1-vol" cid ip
  mkdir -m 0700 "$dir"
  for role in admin migrator app issuer; do
    openssl rand -hex 32 > "$dir/$role"; chown root:999 "$dir/$role"; chmod 0440 "$dir/$role"
  done
  docker network create --label "$tag" --internal "$net" >/dev/null
  docker volume create --label "$tag" "$vol" >/dev/null
  [[ "$(docker network inspect -f '{{index .Labels "io.sirius-life.backup-ci"}} {{.Internal}}' "$net")" == "$run true" &&
     "$(docker volume inspect -f '{{index .Labels "io.sirius-life.backup-ci"}}' "$vol")" == "$run" ]]
  local mounts=()
  for role in admin migrator app issuer; do
    mounts+=(--mount "type=bind,src=$dir/$role,dst=/run/secrets/$role,readonly")
  done
  cid=$(docker run -d --name "$run-$kind" --label "$tag" --network "$net" \
    --read-only --cap-drop ALL --security-opt no-new-privileges --user 999:999 --pids-limit 100 \
    --memory 640m --memory-swap 640m --cpus .75 --shm-size 128m \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=32m --tmpfs /var/run/postgresql:rw,uid=999,gid=999,mode=0770 \
    --mount "type=volume,src=$vol,dst=/var/lib/postgresql" "${mounts[@]}" \
    --mount "type=bind,src=$CI_SOURCE/app/deploy/production-bootstrap.sql,dst=/docker-entrypoint-initdb.d/10-life.sql,readonly" \
    -e POSTGRES_USER=life_prod_admin -e POSTGRES_DB=life_prod -e POSTGRES_PASSWORD_FILE=/run/secrets/admin \
    -e 'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --auth-local=scram-sha-256' -e LIFE_DEPLOYMENT_ID="$marker" \
    --health-cmd 'PGPASSWORD=$(cat /run/secrets/app) psql -X -h 127.0.0.1 -U life_prod_app -d life_prod -Atqc "select 1" | grep -qx 1' \
    --health-interval 2s --health-timeout 4s --health-retries 60 "$pg" postgres -c listen_addresses='*' -c max_connections=32 -c shared_buffers=96MB)
  [[ "$cid" =~ ^[a-f0-9]{64}$ ]]
  ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$cid")
  python3 - "$GITHUB_SHA" "$marker" "$ip" <<'PY' > "$dir/release"
import json,sys
rev,marker,ip=sys.argv[1:]
print(json.dumps(dict(authorization="production-preview-v1",revision=rev,origin="https://life.example.test",
    webBind="172.29.46.2",proxyPeer="172.29.46.3",databaseHost=ip,database="life_prod",deploymentId=marker)))
PY
  chown root:999 "$dir/release"; chmod 0440 "$dir/release"
  printf '%s\n' "$cid" > "$dir/id"; printf '%s\n' "$ip" > "$dir/ip"
  for i in {1..75}; do
    capacity 900 8
    [[ "$(docker inspect -f '{{.State.Running}} {{.State.OOMKilled}}' "$cid")" == 'true false' ]]
    if [[ "$(docker inspect -f '{{.State.Health.Status}}' "$cid")" == healthy ]]; then return; fi
    sleep 2
  done
  return 1
}
runtime() {
  local kind=$1 marker=$2 role=$3 command=$4 dir="$qa/$1" ip
  [[ "$role:$command" == migrator:migrate || "$role:$command" == app:check-schema ]]
  ip=$(cat "$dir/ip")
  [[ "$(docker image inspect -f '{{.Id}}' "$image")" == "$image_id" ]]
  timeout -k 5 120 docker run --rm --name "$run-job" --label "$tag" --network "$run-$kind-net" --read-only --cap-drop ALL \
    --security-opt no-new-privileges --user 1000:1000 --group-add 999 --pids-limit 100 \
    --memory 512m --memory-swap 512m --cpus .75 --tmpfs /tmp:rw,noexec,nosuid,nodev,size=32m \
    --mount "type=bind,src=$dir/$role,dst=/run/secrets/$role,readonly" \
    --mount "type=bind,src=$dir/release,dst=/run/secrets/release,readonly" \
    -e NODE_ENV=production -e LIFE_MODE=secure-production -e LIFE_BIND_HOST=172.29.46.2 -e LIFE_PORT=8080 \
    -e LIFE_PG_HOST="$ip" -e LIFE_PG_PORT=5432 -e LIFE_PG_DATABASE=life_prod -e LIFE_PG_USER="life_prod_$role" \
    -e LIFE_PG_PASSWORD_FILE="/run/secrets/$role" -e LIFE_WEB_ORIGIN=https://life.example.test \
    -e LIFE_TRUSTED_PROXY=172.29.46.3 -e LIFE_MCP_ENABLED=false -e LIFE_RELEASE_FILE=/run/secrets/release \
    -e LIFE_REVISION="$GITHUB_SHA" -e LIFE_DEPLOYMENT_ID="$marker" "$image" "$command"
}
native_hash() {
  timeout -k 5 60 docker run --rm --name "$run-hash" --label "$tag" --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges --user 1000:1000 --pids-limit 64 --memory 256m --memory-swap 256m --cpus .5 \
    --entrypoint node "$image" --input-type=module -e 'import {hash,verify,argon2id} from "argon2";import {randomBytes} from "node:crypto";const p=randomBytes(32).toString("base64url");const h=await hash(p,{type:argon2id,memoryCost:65536,timeCost:3,parallelism:1});if(!await verify(h,p))process.exit(1);console.log(h)'
}
src_marker=$(openssl rand -hex 16); dst_marker=$(openssl rand -hex 16); disaster_marker=$(openssl rand -hex 16)
[[ "$src_marker" != "$dst_marker" && "$src_marker" != "$disaster_marker" && "$dst_marker" != "$disaster_marker" ]]
different_credentials() {
  local first=$1 second=$2 a b
  for a in admin migrator app issuer; do for b in admin migrator app issuer; do
    if cmp -s "$qa/$first/$a" "$qa/$second/$b"; then return 1; else [[ $? == 1 ]] || return 1; fi
  done; done
}
guarded start_db source "$src_marker"
src=$(cat "$qa/source/id")
guarded runtime source "$src_marker" migrator migrate
native_hash > "$qa/hash-a"
native_hash > "$qa/hash-b"
python3 - "$qa/hash-a" "$qa/hash-b" deploy/production-data-ci/legacy-seed.sql <<'PY' > "$qa/fixture.sql"
from pathlib import Path
import re,sys
a,b=(Path(p).read_text().strip() for p in sys.argv[1:3])
assert a!=b and all(re.fullmatch(r"\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+",h) for h in (a,b))
seed=Path(sys.argv[3]).read_text()
assert seed.count("__ARGON_A__")==seed.count("__ARGON_B__")==1
print(seed.replace("__ARGON_A__",a).replace("__ARGON_B__",b))
PY
guarded owner "$src" -f - < "$qa/fixture.sql"
owner "$src" -c "UPDATE auth_tokens SET revoked_at=now() WHERE purpose='invite' AND invite_login IS NULL AND consumed_at IS NULL"
guarded owner "$src" -f - < deploy/production-data-ci/post-upgrade-seed.sql
owner "$src" -c "CREATE TABLE settings_fixture(owner_id uuid PRIMARY KEY REFERENCES users(id),settings jsonb NOT NULL); CREATE TABLE recurrence_fixture(owner_id uuid NOT NULL REFERENCES users(id),id uuid NOT NULL,rule jsonb NOT NULL,PRIMARY KEY(owner_id,id)); INSERT INTO settings_fixture SELECT id,jsonb_build_object('hidden',jsonb_build_array('synthetic'), 'tz','UTC') FROM users; INSERT INTO recurrence_fixture SELECT id,id,jsonb_build_object('frequency','monthly','day',31) FROM users;"
guarded owner "$src" -f - < deploy/production-grants.sql
guarded runtime source "$src_marker" app check-schema
[[ "$(owner "$src" -c "SELECT count(*) FROM pg_tables WHERE schemaname='public'")" == 18 ]]
# Actual PG appname and exported snapshot consistency, before CLI backup.
PYTHONPATH="$CI_SOURCE/app/deploy/backup" python3 "$CI_SOURCE/app/deploy/backup-ci/native-probe.py" "$src" "$src_marker" "$qa/scratch"
notice 'Actual PostgreSQL statement and container timeout deadlines, MVCC snapshot and unique-session cleanup verified'
age-keygen -o "$qa/keys/identity" >/dev/null
age-keygen -o "$qa/keys/wrong" >/dev/null
chmod 0600 "$qa/keys/"*
recipient=$(age-keygen -y "$qa/keys/identity")
tool=(python3 "$CI_SOURCE/app/deploy/backup/backup.py" --scratch "$qa/scratch")
negative() {
  if guarded "${tool[@]}" "$@" > "$qa/negative" 2> "$qa/negative-error"; then return 1; fi
  capacity 900 8
  grep -Fxq 'BACKUP_OR_RESTORE_FAILED; inspect only privately; never enable recovery target' "$qa/negative-error"
  [[ ! -s "$qa/negative" && -z "$(find "$qa/scratch" -mindepth 1 -print -quit)" ]]
}
# Unsupported real native TOC object (not pg_class) must reach the actual
# pg_dump/list/filter rejection, not be confused with earlier admission failure.
owner "$src" -c "CREATE FUNCTION public.synthetic_backup_unsupported() RETURNS integer LANGUAGE sql IMMUTABLE AS 'SELECT 42'"
PYTHONPATH="$CI_SOURCE/app/deploy/backup" python3 - "$src" "$src_marker" "$qa/scratch" "$qa/unsupported-source.json" <<'PYTHON'
import json,pathlib,sys,tempfile
from backup import Database,filter_toc,require
cid,marker,scratch,record=sys.argv[1:]
db=Database(cid,marker)
with tempfile.TemporaryDirectory(prefix="native-unsupported-",dir=scratch) as root:
    work=pathlib.Path(root)
    with db.snapshot() as snap:
        inventory=db.fingerprint(snap,work)
        db.dump(snap,work/"dump.pg")
    listing=db.list(work/"dump.pg")
    require(b"FUNCTION public synthetic_backup_unsupported() life_prod_migrator" in listing,
            "actual unsupported function missing from native TOC")
    try:
        filter_toc(listing,inventory)
    except ValueError as exc:
        require(str(exc)=="unsupported archive object","wrong native TOC rejection")
    else:
        raise ValueError("unsupported native TOC accepted")
    pathlib.Path(record).write_text(json.dumps(inventory,sort_keys=True))
PYTHON
negative backup --source-id "$src" --source-marker "$src_marker" --directory "$qa/backups" --recipient "$recipient"
[[ -z "$(find "$qa/backups" -mindepth 1 -print -quit)" ]]
[[ "$(owner "$src" -c 'SELECT public.synthetic_backup_unsupported()')" == 42 &&
   "$(owner "$src" -c "SELECT count(*) FROM pg_tables WHERE schemaname='public'")" == 18 ]]
PYTHONPATH="$CI_SOURCE/app/deploy/backup" python3 - "$src" "$src_marker" "$qa/scratch" "$qa/unsupported-source.json" <<'PYTHON'
import json,pathlib,sys
from backup import Database,require
cid,marker,scratch,record=sys.argv[1:]
db=Database(cid,marker)
require(db.fingerprint(work=pathlib.Path(scratch))==json.loads(pathlib.Path(record).read_text()),"source changed on unsupported TOC failure")
PYTHON
owner "$src" -c 'DROP FUNCTION public.synthetic_backup_unsupported()'
notice 'Actual native unsupported TOC rejected without publishing or changing source data'
guarded "${tool[@]}" backup --source-id "$src" --source-marker "$src_marker" --directory "$qa/backups" --recipient "$recipient" > "$qa/receipt"
read -r status filename checksum < "$qa/receipt"
[[ "$status" == BACKUP_LOCAL_ENCRYPTED && "$filename" =~ ^life-[0-9]+-[a-f0-9]{16}\.tar\.age$ && "$checksum" =~ ^[a-f0-9]{64}$ ]]
archive="$qa/backups/$filename"
[[ "$(sha256sum < "$archive" | cut -d' ' -f1)" == "$checksum" && "$(stat -c %a "$archive")" == 600 ]]
[[ -z "$(find "$qa/scratch" -mindepth 1 -print -quit)" ]]
owner "$src" -c "INSERT INTO tasks(owner_id,id,title,day,show_on_calendar) VALUES('00000000-0000-4000-8000-000000000001','90000000-0000-4000-8000-000000000001','Synthetic after backup','2026-01-04',false)"
guarded start_db recovery "$dst_marker"
dst=$(cat "$qa/recovery/id")
different_credentials source recovery
base=(restore-isolated --source-id "$src" --source-marker "$src_marker" --target-id "$dst" --target-marker "$dst_marker")
empty_dst() { [[ "$(owner "$dst" -c "SELECT count(*) FROM pg_tables WHERE schemaname='public'")" == 0 ]]; }
negative "${base[@]}" --identity "$qa/keys/wrong" --archive "$archive" --expected-sha256 "$checksum"; empty_dst
negative "${base[@]}" --identity "$qa/keys/identity" --archive "$archive" --expected-sha256 "$(printf '0%.0s' {1..64})"; empty_dst
cp "$archive" "$qa/backups/tampered.age"
python3 - "$qa/backups/tampered.age" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1]); b=bytearray(p.read_bytes()); b[-1]^=1; p.write_bytes(b)
PY
badsha=$(sha256sum < "$qa/backups/tampered.age" | cut -d' ' -f1)
negative "${base[@]}" --identity "$qa/keys/identity" --archive "$qa/backups/tampered.age" --expected-sha256 "$badsha"; empty_dst
negative restore-isolated --source-id "$src" --source-marker "$src_marker" --target-id "$dst" --target-marker "$disaster_marker" --identity "$qa/keys/identity" --archive "$archive" --expected-sha256 "$checksum"; empty_dst
negative restore-isolated --source-id "$src" --source-marker "$src_marker" --target-id "$src" --target-marker "$src_marker" --identity "$qa/keys/identity" --archive "$archive" --expected-sha256 "$checksum"
notice 'Actual age wrong key, trusted SHA, authenticated tampering, wrong marker and source target denied'
guarded "${tool[@]}" "${base[@]}" --identity "$qa/keys/identity" --archive "$archive" --expected-sha256 "$checksum" > "$qa/restore-receipt"
grep -Fxq 'RESTORE_DATA_VERIFIED_ISOLATED; GRANTS_AND_RUNTIME_CHECK_REQUIRED' "$qa/restore-receipt"
expect_denied() {
  local cid=$1 role=$2 query=$3
  if role_cmd "$cid" "$role" psql -X -v ON_ERROR_STOP=1 -Atq -d life_prod -c "$query" > "$qa/acl-output" 2> "$qa/acl-error"; then return 1; fi
  [[ ! -s "$qa/acl-output" ]]
  grep -qi 'permission denied' "$qa/acl-error"
}
verify_recovery() {
  local kind=$1 cid=$2 marker=$3
  guarded owner "$cid" -f - < deploy/production-grants.sql
  guarded runtime "$kind" "$marker" app check-schema
  [[ "$(owner "$cid" -c "SELECT count(*) FROM pg_tables WHERE schemaname='public'")" == 18 ]]
  [[ "$(owner "$cid" -c "SELECT (SELECT count(*)=2 FROM settings_fixture) AND (SELECT count(*)=2 FROM recurrence_fixture) AND (SELECT count(*)=2 FROM users) AND (SELECT count(*)=0 FROM tasks WHERE id='90000000-0000-4000-8000-000000000001') AND (SELECT count(*)=6 FROM schema_migrations)")" == t ]]
  [[ "$(admin "$cid" -c 'SELECT deployment_id FROM life_identity.cluster')" == "$marker" ]]
  [[ "$(admin "$cid" -c "SELECT NOT has_schema_privilege('life_prod_app','public','CREATE') AND NOT has_schema_privilege('life_prod_issuer','public','CREATE') AND NOT has_column_privilege('life_prod_issuer','users','password_hash','SELECT') AND NOT has_table_privilege('life_prod_migrator','life_identity.cluster','INSERT,UPDATE,DELETE,TRUNCATE')")" == t ]]
  [[ "$(role_cmd "$cid" app psql -X -v ON_ERROR_STOP=1 -Atq -d life_prod -c 'SELECT count(*) FROM users')" == 2 &&
     "$(role_cmd "$cid" issuer psql -X -v ON_ERROR_STOP=1 -Atq -d life_prod -c 'SELECT count(id) FROM users')" == 2 ]]
  expect_denied "$cid" app 'CREATE TABLE public.synthetic_forbidden(id integer)'
  expect_denied "$cid" issuer 'SELECT password_hash FROM users'
  expect_denied "$cid" migrator 'UPDATE life_identity.cluster SET deployment_id=deployment_id'
  [[ -z "$(find "$qa/scratch" -mindepth 1 -print -quit)" ]]
}
verify_recovery recovery "$dst" "$dst_marker"
negative "${base[@]}" --identity "$qa/keys/identity" --archive "$archive" --expected-sha256 "$checksum"
[[ "$(owner "$src" -c "SELECT count(*) FROM tasks WHERE id='90000000-0000-4000-8000-000000000001'")" == 1 ]]
notice 'Actual clean native restore: 18 tables, future settings/series, source canary, grants, app check-schema and nonempty target denial PASS'
# Destroy only the exact synthetic source container (not its volume); prove disaster
# restore does not need a connection to source. The separate synthetic volume is
# removed only during scoped cleanup. No real data or host resources are touched.
[[ "$(docker inspect -f '{{index .Config.Labels "io.sirius-life.backup-ci"}}' "$src")" == "$run" ]]
docker rm -f "$src" >/dev/null
if docker inspect --type container "$src" >/dev/null 2>&1; then exit 1; fi
guarded start_db disaster "$disaster_marker"
third=$(cat "$qa/disaster/id")
different_credentials source disaster
different_credentials recovery disaster
guarded "${tool[@]}" restore-isolated --source-destroyed --source-marker "$src_marker" --target-id "$third" --target-marker "$disaster_marker" --identity "$qa/keys/identity" --archive "$archive" --expected-sha256 "$checksum" > "$qa/disaster-receipt"
grep -Fxq 'RESTORE_DATA_VERIFIED_ISOLATED; GRANTS_AND_RUNTIME_CHECK_REQUIRED' "$qa/disaster-receipt"
verify_recovery disaster "$third" "$disaster_marker"
notice 'Actual disaster restore without source connection PASS'
# Success marker is emitted only after exact scoped cleanup.
exec 1>&3 2>&4
