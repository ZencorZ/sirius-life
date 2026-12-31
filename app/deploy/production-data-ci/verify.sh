#!/bin/bash
# Disposable GitHub-hosted synthetic data acceptance ONLY; never run on a VPS.
set -euo pipefail
umask 077
[[ "$EUID" = 0 && "${GITHUB_ACTIONS:-}" = true && "${RUNNER_ENVIRONMENT:-}" = github-hosted &&
  "${GITHUB_REPOSITORY:-}" = ZencorZ/sirius-life &&
  "${LIFE_REVISION:-}" = "${GITHUB_SHA:-}" && "$LIFE_REVISION" =~ ^[a-f0-9]{40}$ &&
  "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]]
release_prep=0
case "${GITHUB_REF:-}" in
  refs/heads/feature/11-production-preview)
    [[ -z "${LIFE_RELEASE_PREP:-}" && -z "${LIFE_RELEASE_APP_IMAGE_ID:-}" ]] ;;
  refs/heads/release/production-preview-candidate)
    [[ "${LIFE_RELEASE_PREP:-}" = 1 && "${GITHUB_EVENT_NAME:-}" = push &&
       "${GITHUB_WORKFLOW_REF:-}" = ZencorZ/sirius-life/.github/workflows/production-release-prep.yml@refs/heads/release/production-preview-candidate ]]
    release_prep=1 ;;
  *) exit 2 ;;
esac
[[ -z "${DOCKER_HOST:-}" && "$(docker context inspect --format '{{.Endpoints.docker.Host}}')" = unix:///var/run/docker.sock ]]
[[ "${RUNNER_TEMP:-}" = /* && "${CI_SOURCE:-}" = "$RUNNER_TEMP"/life-* &&
   "$(realpath "$CI_SOURCE")" = "$CI_SOURCE" ]]
cd "$CI_SOURCE/app"
base=14e0183e18dbf19732df7cde1100d21436d8ac51
[[ "$(git -c safe.directory="$CI_SOURCE" rev-parse HEAD)" = "$LIFE_REVISION" &&
   "$(git -c safe.directory="$CI_SOURCE" rev-parse "$base^{tree}")" = 3de5936489e7db723c5b470eaa3766b7917bba13 &&
   -z "$(git -c safe.directory="$CI_SOURCE" status --porcelain)" ]]
git -c safe.directory="$CI_SOURCE" merge-base --is-ancestor "$base" "$LIFE_REVISION"
qa="$RUNNER_TEMP/life-production-data-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
[[ "$qa" = /* && ! -e "$qa" ]]
mkdir -m 0700 "$qa"
label="$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
src="life-data-source-$label"; dst="life-data-recovery-$label"; job="life-data-job-$label"
src_net="$src-net"; dst_net="$dst-net"; src_vol="$src-vol"; dst_vol="$dst-vol"
builder="life-data-builder-$label"; builder_created=0
src_ip=172.29.44.2; dst_ip=172.29.45.2
pg_image=postgres:18.7-bookworm@sha256:d010eedf02d9fddccef1645e12d6ea4154b2b412606e130bc2149740613fcbc0
image="sirius-life-production:$LIFE_REVISION"
key="$qa/backup-key"
tag="io.sirius-life.data-ci=$label"
[[ -z "$(docker ps -aq --filter "label=$tag")" && -z "$(docker network ls -q --filter "label=$tag")" &&
   -z "$(docker volume ls -q --filter "label=$tag")" ]]
for c in "$src" "$dst" "$job"; do
  if docker container inspect "$c" >/dev/null 2>&1; then echo 'Data QA container already exists'; exit 1; fi
done
for n in "$src_net" "$dst_net"; do
  if docker network inspect "$n" >/dev/null 2>&1; then echo 'Data QA network already exists'; exit 1; fi
done
for v in "$src_vol" "$dst_vol"; do
  if docker volume inspect "$v" >/dev/null 2>&1; then echo 'Data QA volume already exists'; exit 1; fi
done
cleanup() {
  local error=$?
  trap - EXIT INT TERM
  local ids
  ids=$(docker ps -aq --filter "label=$tag") || { ids=; error=1; }
  for id in $ids; do docker rm -f "$id" >/dev/null 2>&1 || error=1; done
  ids=$(docker network ls -q --filter "label=$tag") || { ids=; error=1; }
  for id in $ids; do docker network rm "$id" >/dev/null 2>&1 || error=1; done
  ids=$(docker volume ls -q --filter "label=$tag") || { ids=; error=1; }
  for id in $ids; do docker volume rm "$id" >/dev/null 2>&1 || error=1; done
  (( builder_created == 0 )) || docker buildx rm "$builder" >/dev/null || error=1
  # The root-only directory contains only local synthetic data and key material.
  # No archive, log, dump, credentials or other artifact is uploaded; VM is discarded.
  exit "$error"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
ip -j route > "$qa/routes.json"
docker network ls -q | xargs -r docker network inspect > "$qa/networks.json"
python3 - "$qa/routes.json" "$qa/networks.json" <<'PY'
import ipaddress,json,sys
routes=json.load(open(sys.argv[1])); networks=json.load(open(sys.argv[2]))
existing=[]
for r in routes:
    dst=r.get("dst")
    if dst and dst!="default":
        n=ipaddress.ip_network(dst,strict=False)
        if n.version==4 and n.prefixlen: existing.append(n)
for net in networks:
    for c in net.get("IPAM",{}).get("Config",[]) or []:
        if c.get("Subnet"):
            n=ipaddress.ip_network(c["Subnet"],strict=False)
            if n.version==4: existing.append(n)
for n in map(ipaddress.ip_network,["172.29.44.0/24","172.29.45.0/24"]):
    assert not any(n.overlaps(old) for old in existing), "Synthetic data network overlaps existing route"
print("Synthetic data networks are unused")
PY
disk=$(docker info -f '{{.DockerRootDir}}')
capacity() {
  awk -v min="$1" '/^MemAvailable:/ {ok=$2>=min*1024} END {exit !ok}' /proc/meminfo &&
    df -Pk "$disk" | awk -v min="$2" 'NR==2 {ok=$4>=min*1048576} END {exit !ok}' &&
    awk -v max="$3" '$1<max {ok=1} END {exit !ok}' /proc/loadavg
}
settle() {
  for i in {0..60}; do
    awk '/^MemAvailable:/ {ok=$2>=2560000} END {exit !ok}' /proc/meminfo
    df -Pk "$disk" | awk 'NR==2 {ok=$4>=15728640} END {exit !ok}'
    if capacity 2500 15 1.2; then return; fi
    (( i < 60 )) || return 1
    sleep 5
  done
}
guarded() {
  "$@" <&0 & local pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if ! capacity 900 8 3; then kill "$pid" 2>/dev/null || :; wait "$pid" 2>/dev/null || :; echo 'Synthetic data CI emergency capacity stop'; return 1; fi
    sleep 2
  done
  wait "$pid"
  capacity 900 8 3
}
settle
if (( release_prep )); then
  # Only the dedicated release workflow can use the exact production-shape
  # tested image already on this same runner. All data tests still execute.
  [[ "${LIFE_RELEASE_APP_IMAGE_ID:-}" =~ ^sha256:[a-f0-9]{64}$ ]]
  image_id=$(docker image inspect -f '{{.Id}}' "$image")
  [[ "$image_id" = "$LIFE_RELEASE_APP_IMAGE_ID" ]]
  [[ "$(docker image inspect -f '{{.Os}}/{{.Architecture}} {{.Config.User}}' "$image")" = 'linux/amd64 node' ]]
  echo 'Release data QA uses the exact production-shape tested app image (no rebuild)'
else
  docker buildx create --driver docker-container --name "$builder" --driver-opt memory=1280m,memory-swap=1280m,cpu-period=100000,cpu-quota=75000,restart-policy=no >/dev/null
  builder_created=1
  docker buildx inspect --bootstrap "$builder" >/dev/null
  [[ "$(docker inspect -f '{{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{.HostConfig.CpuQuota}} {{.HostConfig.CpuPeriod}}' "buildx_buildkit_${builder}0")" = '1342177280 1342177280 75000 100000' ]]
  guarded timeout -k 15 900 docker buildx build --builder "$builder" --platform linux/amd64 --pull --load -f deploy/Dockerfile --target production -t "$image" .
  [[ "$(docker image inspect -f '{{.Os}}/{{.Architecture}} {{.Config.User}}' "$image")" = 'linux/amd64 node' ]]
  image_id=$(docker image inspect -f '{{.Id}}' "$image")
  docker buildx rm "$builder" >/dev/null
  builder_created=0
fi
run_image="$image"
if (( release_prep )); then run_image="$image_id"; fi
guarded timeout -k 10 180 docker pull --platform linux/amd64 "$pg_image" >/dev/null
node --test deploy/production-data-ci/archive.test.mjs
src_dir="$qa/source"; dst_dir="$qa/recovery"
prepare() {
  local dir=$1 marker=$2 ip=$3
  mkdir -m 0700 "$dir"
  for role in admin migrator app issuer; do
    openssl rand -hex 32 > "$dir/$role"
    chown root:999 "$dir/$role"; chmod 0440 "$dir/$role"
  done
  python3 - "$LIFE_REVISION" "$marker" "$ip" <<'PY' > "$dir/release"
import json,sys
rev,marker,ip=sys.argv[1:]
print(json.dumps(dict(authorization="production-preview-v1",revision=rev,origin="https://life.example.test",
    webBind="172.29.46.2",proxyPeer="172.29.46.3",databaseHost=ip,database="life_prod",deploymentId=marker)))
PY
  chown root:999 "$dir/release"; chmod 0440 "$dir/release"
}
src_marker=$(openssl rand -hex 16); dst_marker=$(openssl rand -hex 16)
[[ "$src_marker" != "$dst_marker" ]]
prepare "$src_dir" "$src_marker" "$src_ip"
prepare "$dst_dir" "$dst_marker" "$dst_ip"
# Require new independent credentials, including across source and restore.
for a in admin migrator app issuer; do
  for b in admin migrator app issuer; do
    if cmp -s "$src_dir/$a" "$dst_dir/$b"; then echo 'Credential reuse detected'; exit 1; fi
  done
done
start_db() {
  local container=$1 net=$2 vol=$3 subnet=$4 ip=$5 dir=$6 marker=$7
  docker network create --label "$tag" --internal --subnet "$subnet" "$net" >/dev/null
  docker volume create --label "$tag" "$vol" >/dev/null
  local mounts=()
  for role in admin migrator app issuer; do
    mounts+=(--mount "type=bind,src=$dir/$role,dst=/run/secrets/$role,readonly")
  done
  docker run -d --name "$container" --label "$tag" --network "$net" --ip "$ip" \
    --read-only --cap-drop ALL --security-opt no-new-privileges --user 999:999 --pids-limit 100 \
    --memory 640m --memory-swap 640m --cpus .75 --shm-size 128m \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=32m --tmpfs /var/run/postgresql:rw,uid=999,gid=999,mode=0770 \
    --mount "type=volume,src=$vol,dst=/var/lib/postgresql" "${mounts[@]}" \
    --mount "type=bind,src=$CI_SOURCE/app/deploy/production-bootstrap.sql,dst=/docker-entrypoint-initdb.d/10-life.sql,readonly" \
    -e POSTGRES_USER=life_prod_admin -e POSTGRES_DB=life_prod -e POSTGRES_PASSWORD_FILE=/run/secrets/admin \
    -e 'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --auth-local=scram-sha-256' -e LIFE_DEPLOYMENT_ID="$marker" \
    "$pg_image" postgres -c "listen_addresses=127.0.0.1,$ip" -c max_connections=32 -c shared_buffers=96MB >/dev/null
  for i in {1..60}; do
    capacity 900 8 3
    if docker exec "$container" sh -ec 'export PGPASSWORD="$(cat /run/secrets/app)"; psql -X -h 127.0.0.1 -U life_prod_app -d life_prod -Atqc "select 1" | grep -qx 1' >/dev/null 2>&1; then return; fi
    [[ "$(docker inspect -f '{{.State.Running}} {{.State.OOMKilled}}' "$container")" = 'true false' ]]
    sleep 2
  done
  echo 'Synthetic data database failed readiness' >&2; return 1
}
role_cmd() {
  local container=$1 role=$2; shift 2
  case "$role" in admin|migrator|app|issuer) ;; *) return 2 ;; esac
  # pg_dump/restore/psql errors may include row data. Preserve private local
  # diagnostics only; never stream raw PostgreSQL errors to public CI logs.
  timeout -k 5 120 docker exec -i "$container" sh -ec 'r=$1; shift; export PGPASSWORD="$(cat "/run/secrets/$r")" PGUSER="life_prod_$r" PGHOST=127.0.0.1; exec "$@"' sh "$role" "$@" 2>> "$qa/db-private.log"
}
owner_sql() { local container=$1; shift; role_cmd "$container" migrator psql -X -v ON_ERROR_STOP=1 -Atq -d life_prod "$@"; }
admin_sql() { local container=$1; shift; role_cmd "$container" admin psql -X -v ON_ERROR_STOP=1 -Atq -d life_prod "$@"; }
runtime() {
  local net=$1 dir=$2 ip=$3 marker=$4 role=$5 command=$6
  case "$role:$command" in migrator:migrate|app:check-schema) ;; *) return 2;; esac
  timeout -k 5 120 docker run --rm --name "$job" --label "$tag" --network "$net" --read-only --cap-drop ALL \
    --security-opt no-new-privileges --user 1000:1000 --group-add 999 --pids-limit 100 \
    --memory 512m --memory-swap 512m --cpus .75 --tmpfs /tmp:rw,noexec,nosuid,nodev,size=32m \
    --mount "type=bind,src=$dir/$role,dst=/run/secrets/$role,readonly" \
    --mount "type=bind,src=$dir/release,dst=/run/secrets/release,readonly" \
    -e NODE_ENV=production -e LIFE_MODE=secure-production -e LIFE_BIND_HOST=172.29.46.2 -e LIFE_PORT=8080 \
    -e LIFE_PG_HOST="$ip" -e LIFE_PG_PORT=5432 -e LIFE_PG_DATABASE=life_prod -e LIFE_PG_USER="life_prod_$role" \
    -e LIFE_PG_PASSWORD_FILE="/run/secrets/$role" -e LIFE_WEB_ORIGIN=https://life.example.test \
    -e LIFE_TRUSTED_PROXY=172.29.46.3 -e LIFE_MCP_ENABLED=false -e LIFE_RELEASE_FILE=/run/secrets/release \
    -e LIFE_REVISION="$LIFE_REVISION" -e LIFE_DEPLOYMENT_ID="$marker" "$run_image" "$command"
}
# Exact native image generates only distinct synthetic hashes; plaintext never leaves its memory.
native_hash() {
  timeout -k 5 60 docker run --rm --name "$job" --label "$tag" --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges --user 1000:1000 --pids-limit 64 --memory 256m --memory-swap 256m --cpus .5 \
    --entrypoint node "$run_image" --input-type=module -e 'import {hash,verify,argon2id} from "argon2";import {randomBytes} from "node:crypto";const p=randomBytes(32).toString("base64url");const h=await hash(p,{type:argon2id,memoryCost:65536,timeCost:3,parallelism:1});if(!await verify(h,p))process.exit(1);console.log(h)' 2>> "$qa/native-hash-private.log"
}
settle
echo 'Synthetic data phase: start fresh source cluster and construct true 005 history'
guarded start_db "$src" "$src_net" "$src_vol" 172.29.44.0/24 "$src_ip" "$src_dir" "$src_marker"
# True old migration history, not a 006 schema with its columns dropped.
python3 - "$CI_SOURCE/app/api" <<'PY' > "$qa/legacy.sql"
from pathlib import Path
import hashlib,sys
p=Path(sys.argv[1])
print("BEGIN; CREATE TABLE schema_migrations(name text PRIMARY KEY,digest text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());")
for i in range(1,6):
    name=f"{i:03}.sql"
    text=(p/name).read_bytes().decode("utf8").replace("\r\n","\n")
    print(text)
    print(f"INSERT INTO schema_migrations(name,digest) VALUES('{name}','{hashlib.sha256(text.encode()).hexdigest()}');")
print("COMMIT;")
PY
guarded owner_sql "$src" -f - < "$qa/legacy.sql"
guarded native_hash > "$qa/hash-a"
guarded native_hash > "$qa/hash-b"
python3 - "$qa/hash-a" "$qa/hash-b" deploy/production-data-ci/legacy-seed.sql <<'PY' > "$qa/fixture.sql"
from pathlib import Path
import re,sys
a,b=(Path(p).read_text().strip() for p in sys.argv[1:3])
assert a!=b and all(re.fullmatch(r"\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+",h) for h in (a,b))
seed=Path(sys.argv[3]).read_text()
assert seed.count("__ARGON_A__")==seed.count("__ARGON_B__")==1
print(seed.replace("__ARGON_A__",a).replace("__ARGON_B__",b))
PY
guarded owner_sql "$src" -f - < "$qa/fixture.sql"
rm "$qa/hash-a" "$qa/hash-b" "$qa/fixture.sql"
# Old app can read exact history but cannot migrate; later complete grants use 006.
owner_sql "$src" -c 'GRANT SELECT ON schema_migrations TO life_prod_app,life_prod_issuer'
legacy_tables=(auth_audit auth_tokens completions inbox_items journal_entries journal_moods journal_proposals mcp_audit mcp_grants mcp_proposals receipts schema_migrations sessions tasks users)
full_tables=(auth_audit auth_limits auth_tokens completions inbox_items journal_entries journal_moods journal_proposals mcp_audit mcp_grants mcp_proposals receipts schema_migrations sessions tasks users)
check_tables() {
  local container=$1; shift
  [[ "$(owner_sql "$container" -c "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename COLLATE \"C\"")" = "$(printf '%s\n' "$@")" ]]
}
manifest() {
  local container=$1 flavor=$2 filename=$3 table json filter count hash
  local tables=()
  if [[ "$flavor" = full ]]; then tables=("${full_tables[@]}"); else tables=("${legacy_tables[@]}"); fi
  for table in "${tables[@]}"; do
    json='to_jsonb(t)'; filter=''
    if [[ "$flavor" = preserved ]]; then
      case "$table" in auth_tokens) json="to_jsonb(t)-'invite_login'-'revoked_at'";; sessions) json="to_jsonb(t)-'secure_web'";; schema_migrations) filter="WHERE name<>'006.sql'";; esac
    fi
    count=$(owner_sql "$container" -c "SELECT count(*) FROM public.$table $filter")
    [[ "$count" =~ ^[0-9]+$ && "$count" -gt 0 ]]
    hash=$(owner_sql "$container" -c "SET TIME ZONE 'UTC'; SET DATESTYLE='ISO,YMD'; SELECT ($json)::text FROM public.$table t $filter ORDER BY ($json)::text COLLATE \"C\"" | sha256sum | cut -d' ' -f1)
    [[ "$hash" =~ ^[a-f0-9]{64}$ ]]
    printf '%s %s %s\n' "$table" "$count" "$hash"
  done > "$filename"
}
check_tables "$src" "${legacy_tables[@]}"
[[ "$(owner_sql "$src" -c "SELECT string_agg(name,',' ORDER BY name) FROM schema_migrations")" = '001.sql,002.sql,003.sql,004.sql,005.sql' ]]
echo 'Synthetic data phase: invoke actual production migration and compare old rows'
guarded manifest "$src" old "$qa/before-upgrade"
if runtime "$src_net" "$src_dir" "$src_ip" "$src_marker" app check-schema > "$qa/negative.log" 2>&1; then echo 'Incomplete production history accepted'; exit 1; fi
grep -qx 'Local server failed. Check configuration, database, build and migrations.' "$qa/negative.log"
guarded runtime "$src_net" "$src_dir" "$src_ip" "$src_marker" migrator migrate
guarded owner_sql "$src" -f - < deploy/production-grants.sql
guarded runtime "$src_net" "$src_dir" "$src_ip" "$src_marker" migrator migrate
guarded runtime "$src_net" "$src_dir" "$src_ip" "$src_marker" app check-schema
check_tables "$src" "${full_tables[@]}"
guarded manifest "$src" preserved "$qa/after-upgrade"
cmp -s "$qa/before-upgrade" "$qa/after-upgrade"
[[ "$(owner_sql "$src" -c "SELECT string_agg(name,',' ORDER BY name) FROM schema_migrations")" = '001.sql,002.sql,003.sql,004.sql,005.sql,006.sql' ]]
[[ "$(owner_sql "$src" -c "SELECT (SELECT count(*)=2 AND bool_and(NOT secure_web) FROM sessions) AND (SELECT count(*)=1 FROM auth_tokens WHERE purpose='invite' AND consumed_at IS NULL AND revoked_at IS NOT NULL AND invite_login IS NULL) AND (SELECT count(*)=1 FROM auth_tokens WHERE purpose='invite' AND consumed_at IS NOT NULL AND revoked_at IS NULL) AND (SELECT count(*)=1 FROM auth_tokens WHERE purpose='reset' AND consumed_at IS NULL AND revoked_at IS NULL) AND (SELECT count(*)=0 FROM auth_limits)")" = t ]]
echo 'Production 005 to 006 populated migration: all 15 preexisting table row counts and content digests preserved; expected invite/session transition PASS'
echo 'Synthetic data phase: authenticated local backup and simulated RPO marker'
guarded owner_sql "$src" -f - < deploy/production-data-ci/post-upgrade-seed.sql
# All 16 public tables now have fixture rows; source remains quiescent through dump.
guarded manifest "$src" full "$qa/snapshot"
monotonic() { python3 -c 'import time;print(time.monotonic_ns())'; }
snapshot_time=$(monotonic)
openssl rand 32 > "$key"
guarded role_cmd "$src" migrator pg_dump -Fc -n public --no-owner --no-acl -d life_prod > "$qa/plain.dump"
sha256sum < "$qa/plain.dump" > "$qa/plain.sha256"
guarded node deploy/production-data-ci/archive.mjs encrypt "$key" "$qa/plain.dump" "$qa/encrypted.bin"
sha256sum < "$qa/encrypted.bin" > "$qa/encrypted.sha256"
rm "$qa/plain.dump"
echo 'Synthetic encrypted snapshot generated locally (not off-host proof)'
# Simulate a source-only post-backup write, retained in the source cluster.
owner_sql "$src" -c "INSERT INTO tasks(owner_id,id,title,day,show_on_calendar) VALUES('00000000-0000-4000-8000-000000000001','90000000-0000-4000-8000-000000000001','Synthetic post-snapshot canary','2026-01-04',false)"
failure_time=$(monotonic)
# Authenticate the encrypted copy before creating/restoring a separate cluster.
[[ "$(sha256sum < "$qa/encrypted.bin")" = "$(cat "$qa/encrypted.sha256")" ]]
openssl rand 32 > "$qa/wrong-key"
cp "$qa/encrypted.bin" "$qa/tampered.bin"
python3 - "$qa/tampered.bin" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1]); data=bytearray(p.read_bytes()); data[len(data)//2]^=1; p.write_bytes(data)
PY
if node deploy/production-data-ci/archive.mjs decrypt "$qa/wrong-key" "$qa/encrypted.bin" "$qa/rejected.dump" > "$qa/negative.log" 2>&1; then exit 1; fi
[[ ! -e "$qa/rejected.dump" ]]
if node deploy/production-data-ci/archive.mjs decrypt "$key" "$qa/tampered.bin" "$qa/rejected.dump" > "$qa/negative.log" 2>&1; then exit 1; fi
[[ ! -e "$qa/rejected.dump" ]]
rm "$qa/wrong-key" "$qa/tampered.bin"
# RTO includes authenticated decryption, new cluster readiness, restore and validation.
echo 'Synthetic data phase: authenticated decryption and separate-cluster recovery'
restore_start=$(monotonic)
guarded node deploy/production-data-ci/archive.mjs decrypt "$key" "$qa/encrypted.bin" "$qa/recovered.dump"
[[ "$(sha256sum < "$qa/recovered.dump")" = "$(cat "$qa/plain.sha256")" ]]
settle
guarded start_db "$dst" "$dst_net" "$dst_vol" 172.29.45.0/24 "$dst_ip" "$dst_dir" "$dst_marker"
# Both clusters already have the bootstrap-owned public schema. Do not grant the
# migrator DATABASE CREATE or restore over the separately owned identity schema.
# Verify schema metadata and least-privilege rights before waiving only its exact
# duplicate TOC declaration (and any equivalent standard comment).
check_restore_schema() {
  [[ "$(admin_sql "$1" -c "SELECT nspowner='pg_database_owner'::regrole AND obj_description(oid,'pg_namespace')='standard public schema' AND has_schema_privilege('life_prod_migrator',oid,'USAGE') AND has_schema_privilege('life_prod_migrator',oid,'CREATE') AND NOT has_database_privilege('life_prod_migrator',current_database(),'CREATE') AND has_schema_privilege('life_prod_app',oid,'USAGE') AND has_schema_privilege('life_prod_issuer',oid,'USAGE') AND NOT has_schema_privilege('life_prod_app',oid,'CREATE') AND NOT has_schema_privilege('life_prod_issuer',oid,'CREATE') AND NOT has_database_privilege('life_prod_app',current_database(),'CREATE') AND NOT has_database_privilege('life_prod_issuer',current_database(),'CREATE') FROM pg_namespace WHERE nspname='public'")" = t ]]
}
guarded check_restore_schema "$src"
guarded check_restore_schema "$dst"
[[ "$(owner_sql "$dst" -c "SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace")" = 0 ]]
guarded role_cmd "$dst" migrator pg_restore --list < "$qa/recovered.dump" > "$qa/archive.list"
guarded python3 deploy/production-ci/restore-toc.py --verified-public-schema < "$qa/archive.list" > "$qa/restore.list"
# Private bounded tmpfs in the synthetic recovery container; only migrator runs
# pg_restore. Authenticated archive bytes remain an unchanged input stream.
restore_list=/tmp/life-data-restore.list
guarded role_cmd "$dst" migrator sh -ec 'umask 077; set -C; test ! -e "$1"; cat > "$1"' sh "$restore_list" < "$qa/restore.list"
[[ "$(role_cmd "$dst" migrator sha256sum "$restore_list" | cut -d' ' -f1)" = "$(sha256sum < "$qa/restore.list" | cut -d' ' -f1)" ]]
guarded role_cmd "$dst" migrator sh -ec 'test -s "$1"; test "$(stat -c %a "$1")" = 600; pg_restore --use-list="$1" --exit-on-error --single-transaction --no-owner --no-acl -d life_prod; rm -f -- "$1"' sh "$restore_list" < "$qa/recovered.dump"
guarded check_restore_schema "$dst"
rm "$qa/recovered.dump" "$qa/archive.list" "$qa/restore.list"
guarded owner_sql "$dst" -f - < deploy/production-grants.sql
guarded runtime "$dst_net" "$dst_dir" "$dst_ip" "$dst_marker" app check-schema
check_tables "$dst" "${full_tables[@]}"
guarded manifest "$dst" full "$qa/restored"
cmp -s "$qa/snapshot" "$qa/restored"
[[ "$(owner_sql "$src" -c "SELECT count(*) FROM tasks WHERE id='90000000-0000-4000-8000-000000000001'")" = 1 &&
   "$(owner_sql "$dst" -c "SELECT count(*) FROM tasks WHERE id='90000000-0000-4000-8000-000000000001'")" = 0 ]]
[[ "$(admin_sql "$src" -c 'SELECT deployment_id FROM life_identity.cluster')" = "$src_marker" &&
   "$(admin_sql "$dst" -c 'SELECT deployment_id FROM life_identity.cluster')" = "$dst_marker" ]]
# Actually inspect independent container IDs, internal bridge membership, volume/cgroup and zero host ports.
docker inspect "$src" "$dst" > "$qa/containers.json"
docker network inspect "$src_net" "$dst_net" > "$qa/isolation.json"
docker volume inspect "$src_vol" "$dst_vol" > "$qa/volumes.json"
python3 - "$qa/containers.json" "$qa/isolation.json" "$qa/volumes.json" "$src_net" "$dst_net" "$src_vol" "$dst_vol" <<'PY'
import json,sys
containers,nets,vols=[json.load(open(p)) for p in sys.argv[1:4]]
assert len(containers)==len(nets)==len(vols)==2
assert len({x["Id"] for x in containers})==len({x["Id"] for x in nets})==2
for i,c in enumerate(containers):
    net=sys.argv[4+i]; vol=sys.argv[6+i]; host=c["HostConfig"]
    assert set(c["NetworkSettings"]["Networks"])=={net}
    assert host["ReadonlyRootfs"] and not host["Privileged"] and not host.get("PortBindings")
    assert host["Memory"]==640*1024*1024 and host["MemorySwap"]==640*1024*1024 and host["NanoCpus"]==750000000
    assert {m["Name"] for m in c["Mounts"] if m["Type"]=="volume"}=={vol}
    assert nets[i]["Name"]==net and nets[i]["Internal"] and set(nets[i]["Containers"])=={c["Id"]}
    assert vols[i]["Name"]==vol
print("Independent recovery cluster/network/volume/cgroups PASS")
PY
# Negative role access must be real SQL permission denials, not connectivity failures.
expect_denied() {
  local container=$1 role=$2 database=$3 sql=$4
  : > "$qa/db-private.log"
  if role_cmd "$container" "$role" psql -X -v ON_ERROR_STOP=1 -Atq -d "$database" -c "$sql" > "$qa/negative.log"; then
    echo 'Synthetic negative ACL unexpectedly accepted' >&2; return 1
  fi
  grep -qi 'permission denied' "$qa/db-private.log"
}
acl() {
  local container=$1
  [[ "$(admin_sql "$container" -c "SELECT NOT has_database_privilege('life_prod_app','postgres','CONNECT') AND NOT has_database_privilege('life_prod_issuer','template1','CONNECT') AND NOT has_schema_privilege('life_prod_app','public','CREATE') AND NOT has_schema_privilege('life_prod_issuer','public','CREATE') AND NOT has_table_privilege('life_prod_issuer','tasks','SELECT') AND NOT has_table_privilege('life_prod_issuer','journal_entries','SELECT') AND NOT has_table_privilege('life_prod_issuer','inbox_items','SELECT') AND NOT has_column_privilege('life_prod_issuer','users','password_hash','SELECT') AND NOT has_column_privilege('life_prod_issuer','users','active','UPDATE') AND has_column_privilege('life_prod_issuer','users','created_at','UPDATE') AND NOT EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname IN ('life_prod_issuer','life_prod_app','life_prod_migrator')) AND NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('life_prod_issuer','life_prod_app','life_prod_migrator') AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) AND NOT has_table_privilege('life_prod_migrator','life_identity.cluster','INSERT,UPDATE,DELETE,TRUNCATE')")" = t ]]
  # Positive issuer authentication first: distinguish denied fields/tables
  # below from missing CONNECT, a wrong password, or a broken server.
  [[ "$(role_cmd "$container" issuer psql -X -v ON_ERROR_STOP=1 -Atq -d life_prod -c 'SELECT current_user,current_database(),id,login,active FROM users ORDER BY id')" = "$(printf '%s\n' \
    'life_prod_issuer|life_prod|00000000-0000-4000-8000-000000000001|data_gate_a|t' \
    'life_prod_issuer|life_prod|00000000-0000-4000-8000-000000000002|data_gate_b|t')" ]]
  expect_denied "$container" issuer life_prod 'SELECT password_hash FROM users'
  expect_denied "$container" issuer life_prod 'SELECT * FROM tasks'
  expect_denied "$container" issuer life_prod 'SELECT * FROM journal_entries'
  expect_denied "$container" issuer life_prod 'SELECT * FROM inbox_items'
  expect_denied "$container" issuer life_prod 'UPDATE users SET active=false WHERE false'
  expect_denied "$container" app life_prod 'CREATE TABLE public.data_gate_forbidden(id int)'
  expect_denied "$container" migrator life_prod 'UPDATE life_identity.cluster SET deployment_id=deployment_id'
  expect_denied "$container" app postgres 'SELECT 1'
  expect_denied "$container" issuer template1 'SELECT 1'
}
echo 'Synthetic data phase: independent privileges and cross-cluster denial'
guarded acl "$src"
guarded acl "$dst"
# Every distinct synthetic credential is rejected across the two clusters in
# both directions. Each short-lived probe joins only the destination bridge;
# wrong-cluster password enters through stdin, not args, env or logs.
cross_denied() {
  local wrong_dir=$1 destination_net=$2 destination_ip=$3 role=$4
  if timeout -k 5 30 docker run --rm --name "$job" --label "$tag" --network "$destination_net" --read-only --cap-drop ALL \
    --security-opt no-new-privileges --user 999:999 --pids-limit 32 --memory 128m --memory-swap 128m --cpus .25 \
    --entrypoint sh -i "$pg_image" -ec 'IFS= read -r PGPASSWORD; export PGPASSWORD; exec psql -X -v ON_ERROR_STOP=1 -h "$1" -U "life_prod_$2" -d life_prod -c "SELECT 1"' sh "$destination_ip" "$role" \
    < "$wrong_dir/$role" > "$qa/negative.log" 2>&1; then echo 'Wrong-cluster synthetic credentials accepted'; return 1; fi
  grep -qi 'password authentication failed' "$qa/negative.log"
}
for role in admin migrator app issuer; do
  guarded cross_denied "$src_dir" "$dst_net" "$dst_ip" "$role"
  guarded cross_denied "$dst_dir" "$src_net" "$src_ip" "$role"
done
# Both isolated bridges must actually reach their own DB but not the other.
network_denial() {
  local net=$1 own_ip=$2 foreign_ip=$3
  timeout -k 5 30 docker run --rm --name "$job" --label "$tag" --network "$net" --read-only --cap-drop ALL \
    --security-opt no-new-privileges --user 1000:1000 --pids-limit 32 --memory 128m --memory-swap 128m --cpus .25 \
    --entrypoint node "$run_image" --input-type=module -e 'import {createConnection} from "node:net";const probe=host=>new Promise(resolve=>{const s=createConnection({host,port:5432});s.once("connect",()=>{s.destroy();resolve(true)});s.once("error",()=>{s.destroy();resolve(false)});s.setTimeout(3000,()=>{s.destroy();resolve(false)})});if(!await probe(process.argv[1])||await probe(process.argv[2]))process.exitCode=1;' "$own_ip" "$foreign_ip"
}
guarded network_denial "$src_net" "$src_ip" "$dst_ip"
guarded network_denial "$dst_net" "$dst_ip" "$src_ip"
restore_end=$(monotonic)
python3 - "$snapshot_time" "$failure_time" "$restore_start" "$restore_end" <<'PY'
import sys
a,b,c,d=map(int,sys.argv[1:])
assert a<=b<=c<=d
print(f"Synthetic recovery-point gap: {(b-a)/1e9:.3f}s (post-snapshot canary absent from restore and remains in source)")
print(f"Synthetic database recovery-time exercise: {(d-c)/1e9:.3f}s (decrypt, separate cluster, restore, verification)")
PY
[[ "$(docker image inspect -f '{{.Id}}' "$image")" = "$image_id" ]]
capacity 900 8 3
echo 'Distinct cluster encrypted backup/restore: all 16 tables, ACL and independent marker PASS'
if (( release_prep )); then
  [[ "$image_id" = "$LIFE_RELEASE_APP_IMAGE_ID" ]]
  printf 'RELEASE_DATA_TESTED_APP_IMAGE_ID=%s\n' "$image_id"
fi
echo 'PRODUCTION_DATA_SYNTHETIC_PASS (local ephemeral encrypted backup, not off-host proof or release)'
