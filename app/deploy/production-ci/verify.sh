#!/bin/bash
# Hosted synthetic CI only. No server, real credentials/data, port publication or deploy.
set -euo pipefail
umask 077
[[ "$EUID" = 0 && "${GITHUB_ACTIONS:-}" = true && "${RUNNER_ENVIRONMENT:-}" = github-hosted &&
  "${GITHUB_REPOSITORY:-}" = ZencorZ/sirius-life &&
  "${LIFE_REVISION:-}" = "${GITHUB_SHA:-}" && "$LIFE_REVISION" =~ ^[a-f0-9]{40}$ ]]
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
cd "$CI_SOURCE/app"
export LIFE_PROD_SECRET_DIR="$RUNNER_TEMP/life-production-ci-$GITHUB_SHA"
export LIFE_DB_SUBNET=172.29.41.0/24 LIFE_DB_BIND=172.29.41.2
export LIFE_WEB_SUBNET=172.29.40.0/24 LIFE_WEB_BIND=172.29.40.2 LIFE_EDGE_WEB_PEER=172.29.40.3
export LIFE_EDGE_BIND=172.29.42.2 LIFE_CADDY_PEER=172.29.42.3 LIFE_WEB_ORIGIN=https://life.example.test
export LIFE_DEPLOYMENT_ID
LIFE_DEPLOYMENT_ID=$(openssl rand -hex 16)
client_net=sirius-life-ci-client
ingress=sirius-life-ingress
caddy=sirius-life-ci-caddy
wire_caddy=sirius-life-ci-wire-caddy
browser=sirius-life-ci-browser
regression=sirius-life-ci-regression
wire_client=sirius-life-ci-wire-client
builder=life-production-ci-bounded
caddy_image=caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
dc() { docker compose -p sirius-life-production -f deploy/production.compose.yaml --profile production --profile jobs "$@"; }
admin() { dc exec -T db sh -ec 'export PGPASSWORD="$(cat /run/secrets/admin)" PGUSER=life_prod_admin PGHOST=127.0.0.1; exec "$@"' sh "$@"; }
owner() { dc exec -T db sh -ec 'export PGPASSWORD="$(cat /run/secrets/migrator)" PGUSER=life_prod_migrator PGHOST=127.0.0.1; exec "$@"' sh "$@"; }
[[ -z "$(docker ps -aq --filter label=com.docker.compose.project=sirius-life-production)" ]]
for name in "$client_net" "$ingress"; do
  if docker network inspect "$name" >/dev/null 2>&1; then echo 'CI network already exists'; exit 1; fi
done
for name in "$caddy" "$wire_caddy" "$browser" "$regression" "$wire_client"; do
  if docker container inspect "$name" >/dev/null 2>&1; then echo 'CI container already exists'; exit 1; fi
done
if docker volume inspect sirius-life-production_prod_pgdata >/dev/null 2>&1; then echo 'CI volume already exists'; exit 1; fi
mkdir -m 0700 "$LIFE_PROD_SECRET_DIR"
# Fail closed on overlap with actual host routes or any Docker network.
ip -j route > "$LIFE_PROD_SECRET_DIR/routes.json"
ip -j -6 route > "$LIFE_PROD_SECRET_DIR/routes6.json"
docker network ls -q | xargs -r docker network inspect > "$LIFE_PROD_SECRET_DIR/networks.json"
python3 deploy/production-ci/networks.py "$LIFE_PROD_SECRET_DIR/routes.json" "$LIFE_PROD_SECRET_DIR/networks.json" "$LIFE_PROD_SECRET_DIR/routes6.json"
rm "$LIFE_PROD_SECRET_DIR/routes.json" "$LIFE_PROD_SECRET_DIR/routes6.json" "$LIFE_PROD_SECRET_DIR/networks.json"
ingress_created=0 client_created=0 builder_created=0 caddy_created=0 browser_created=0 regression_created=0 wire_client_created=0 wire_caddy_created=0 composition_created=0
restore_grant_pending=0
restart_control=""
cleanup() {
  local error=$?
  trap - EXIT INT TERM
  (( regression_created == 0 )) || docker rm -f "$regression" >/dev/null 2>&1 || error=1
  (( wire_client_created == 0 )) || docker rm -f "$wire_client" >/dev/null 2>&1 || error=1
  (( browser_created == 0 )) || docker rm -f "$browser" >/dev/null 2>&1 || error=1
  if [[ -n "$restart_control" ]]; then
    rm -f -- "$restart_control"/{stopped,started,.stopped.tmp,.started.tmp} || error=1
    rmdir -- "$restart_control" || error=1
  fi
  (( wire_caddy_created == 0 )) || docker rm -f "$wire_caddy" >/dev/null 2>&1 || error=1
  (( caddy_created == 0 )) || docker rm -f "$caddy" >/dev/null 2>&1 || error=1
  # A failed restore still revokes its temporary connection grant before DB stop.
  if (( restore_grant_pending )); then
    admin psql -X -v ON_ERROR_STOP=1 -d life_prod -c "REVOKE CONNECT ON DATABASE $restore FROM life_prod_migrator" >/dev/null 2>&1 || error=1
  fi
  (( composition_created == 0 )) || dc down --timeout 30 >/dev/null || error=1
  (( ingress_created == 0 )) || docker network rm "$ingress" >/dev/null || error=1
  (( client_created == 0 )) || docker network rm "$client_net" >/dev/null || error=1
  (( builder_created == 0 )) || docker buildx rm "$builder" >/dev/null || error=1
  # Synthetic secrets stay in the disposable VM. Never publish dumps or raw logs.
  exit "$error"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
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
  "$@" & local pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if ! capacity 900 8 3; then kill "$pid" 2>/dev/null || :; wait "$pid" 2>/dev/null || :; echo 'CI emergency capacity stop'; return 1; fi
    sleep 2
  done
  wait "$pid" || return "$?"
  capacity 900 8 3
}
settle
docker buildx create --driver docker-container --name "$builder" --driver-opt memory=1280m,memory-swap=1280m,cpu-period=100000,cpu-quota=75000,restart-policy=no
builder_created=1
docker buildx inspect --bootstrap "$builder" >/dev/null
[[ "$(docker inspect -f '{{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{.HostConfig.CpuQuota}} {{.HostConfig.CpuPeriod}}' buildx_buildkit_life-production-ci-bounded0)" = '1342177280 1342177280 75000 100000' ]]
for target in production production-edge browser; do
  guarded docker buildx build --builder "$builder" --platform linux/amd64 --pull --load -f deploy/Dockerfile --target "$target" -t "sirius-life-$target:$LIFE_REVISION" .
  [[ "$(docker image inspect -f '{{.Os}}/{{.Architecture}} {{.Config.User}}' "sirius-life-$target:$LIFE_REVISION")" = 'linux/amd64 node' ]]
done
docker buildx rm "$builder" >/dev/null
builder_created=0
if (( release_prep )); then
  tested_app_id=$(docker image inspect -f '{{.Id}}' "sirius-life-production:$LIFE_REVISION")
  tested_edge_id=$(docker image inspect -f '{{.Id}}' "sirius-life-production-edge:$LIFE_REVISION")
  tested_browser_id=$(docker image inspect -f '{{.Id}}' "sirius-life-browser:$LIFE_REVISION")
  for id in "$tested_app_id" "$tested_edge_id" "$tested_browser_id"; do [[ "$id" =~ ^sha256:[a-f0-9]{64}$ ]]; done
fi
# Fresh per-test containers prevent accumulation of several PGlite instances' WASM
# memory in one Node process. Never raise the previous 1 GiB/CPU/PIDs guard.
# Node's supported tsx import loader executes the same reviewed test files.
# Legacy embedded MCP browser suite requires msedge and web/dist; not portable here.
# It remains an explicit open gate; actual production browser tests deny public MCP.
# The previous run did not record its kernel/controller version. Require actual
# cgroup v2 on this runner rather than assuming it from the Ubuntu image label.
[[ "$(docker info -f '{{.CgroupVersion}}')" = 2 ]] || { echo 'Regression requires Docker cgroup v2' >&2; exit 1; }
run_regression() {
  local name=$1 expected=$2 file=$3 pattern=${4:-} rc=0 state log
  local test_args=()
  [[ -z "$pattern" ]] || test_args+=(--test-name-pattern "$pattern")
  test_args+=("$file")
  log="$LIFE_PROD_SECRET_DIR/regression-$name.log"
  settle
  regression_created=1
  if guarded docker run --name "$regression" --label "io.sirius-life.ci-regression=$LIFE_REVISION" \
   --network none --cgroupns private --read-only --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 --pids-limit 150 --memory 1024m --memory-swap 1024m --cpus .75 --tmpfs /tmp:rw,mode=1777,size=256m --tmpfs /life/.tools:rw,mode=1777,size=512m -e HOME=/tmp \
   --mount "type=bind,src=$CI_SOURCE/app/api,dst=/life/api,readonly" \
   --mount "type=bind,src=$CI_SOURCE/app/.dockerignore,dst=/life/.dockerignore,readonly" \
   --mount "type=bind,src=$CI_SOURCE/app/deploy/Dockerfile,dst=/life/deploy/Dockerfile,readonly" \
   --mount "type=bind,src=$CI_SOURCE/app/deploy/production-edge.test.mjs,dst=/life/deploy/production-edge.test.mjs,readonly" \
   --mount "type=bind,src=$CI_SOURCE/app/deploy/production-edge.mjs,dst=/life/deploy/production-edge.mjs,readonly" \
   --entrypoint sh "sirius-life-browser:$LIFE_REVISION" -ec '
    report() {
      rc=$?
      trap - EXIT
      set +e
      if [ -r /sys/fs/cgroup/memory.max ]; then printf "REGRESSION_CGROUP_LIMIT=%s\n" "$(cat /sys/fs/cgroup/memory.max)"; else rc=1; fi
      if [ -r /sys/fs/cgroup/memory.peak ] && peak=$(cat /sys/fs/cgroup/memory.peak); then
        printf "REGRESSION_CGROUP_PEAK=%s\n" "$peak"
        case "$peak" in ""|*[!0-9]*|0) rc=1;; esac
      else echo "REGRESSION_CGROUP_PEAK=unavailable"; rc=1
      fi
      if [ -r /sys/fs/cgroup/memory.events ]; then
        awk '\''$1=="oom" || $1=="oom_kill" || $1=="max" {print "REGRESSION_CGROUP_" $1 "=" $2}'\'' /sys/fs/cgroup/memory.events
        awk '\''$1=="oom" {a=1;ok1=($2==0)} $1=="oom_kill" {b=1;ok2=($2==0)} END{exit !(a&&b&&ok1&&ok2)}'\'' /sys/fs/cgroup/memory.events || rc=1
      else rc=1
      fi
      exit "$rc"
    }
    trap report EXIT
    test "$(cat /sys/fs/cgroup/memory.max)" = 1073741824
    test -r /sys/fs/cgroup/memory.peak
    node --max-old-space-size=256 --import tsx --test --test-reporter=tap --test-concurrency=1 "$@"
   ' sh "${test_args[@]}" > "$log" 2>&1; then
    rc=0
  else
    rc=$?
  fi
  echo "Regression $name exit $rc (expected $expected tests)"
  # Test titles/counts and actual cgroup/exit diagnostics only, no raw test payload.
  grep -E '^(ok |not ok |# (tests|pass|fail|cancelled|skipped|todo) |REGRESSION_CGROUP_|CI emergency capacity stop)' "$log" || :
  state=$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}} {{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{.HostConfig.PidsLimit}} {{.HostConfig.NanoCpus}} {{.HostConfig.CgroupnsMode}}' "$regression")
  echo "Regression container state: $state"
  if [[ "$rc" != 0 || "$state" != 'exited 0 false 1073741824 1073741824 150 750000000 private' ]]; then
    echo "Regression container failed: $name" >&2
    return 1
  fi
  grep -qx "REGRESSION_CGROUP_LIMIT=1073741824" "$log"
  grep -Eq '^REGRESSION_CGROUP_PEAK=[1-9][0-9]*$' "$log"
  grep -qx "REGRESSION_CGROUP_oom=0" "$log"
  grep -qx "REGRESSION_CGROUP_oom_kill=0" "$log"
  grep -qx "# tests $expected" "$log"
  grep -qx "# pass $expected" "$log"
  for field in fail cancelled skipped todo; do grep -qx "# $field 0" "$log"; done
  docker rm "$regression" >/dev/null
  regression_created=0
  rm "$log"
}
# Exact names on the pinned source: no absent/zero-count or skipped-case success.
run_regression api-midnight 1 api/test.ts '^midnight$'
run_regression api-tenant 1 api/test.ts '^tenant, receipts, optimistic locking and facts$'
run_regression api-auth 1 api/test.ts '^Invites, scoped sessions, CSRF, isolation, revocation, reset and throttling$'
run_regression runtime-config 1 api/runtime.test.ts '^server settings reject production, external hosts, implicit modes and missing credentials$'
run_regression runtime-live 1 api/runtime.test.ts '^liveness survives schema drift, readiness fails closed without repairing or leaking$'
run_regression runtime-static 1 api/runtime.test.ts '^secure static HTML and assets preserve the server no-store policy$'
run_regression prod-config 1 api/production.test.ts '^production admission is explicit, exact and topology/role restricted$'
run_regression prod-guards 1 api/production.test.ts '^production is closed with missing admission, writable files or a forged config$'
run_regression security-loopback 1 api/security.test.ts '^Secure staging PGlite proxy, scoped sessions, invite race, restart and lockout$'
run_regression security-private 1 api/security.test.ts '^Secure staging PGlite private proxy peer proxy, scoped sessions, invite race, restart and lockout$'
run_regression journal 1 api/journal.test.ts
run_regression inbox 1 api/inbox.test.ts
run_regression edge 6 deploy/production-edge.test.mjs
echo 'All 18 mapped local regression cases PASS'
# Additional exact reviewed raw wire suite, independent of the existing shards.
. deploy/production-ci/edge-acceptance.inc
run_edge_wire

# Ephemeral, separate synthetic credential material. No values emitted.
for role in admin migrator app issuer; do
  openssl rand -hex 32 > "$LIFE_PROD_SECRET_DIR/$role"
  chown root:999 "$LIFE_PROD_SECRET_DIR/$role"; chmod 0440 "$LIFE_PROD_SECRET_DIR/$role"
done
openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n' > "$LIFE_PROD_SECRET_DIR/proof"
python3 - <<'PY' > "$LIFE_PROD_SECRET_DIR/release"
import json,os
e=os.environ
print(json.dumps(dict(authorization="production-preview-v1",revision=e["LIFE_REVISION"],origin=e["LIFE_WEB_ORIGIN"],webBind=e["LIFE_WEB_BIND"],proxyPeer=e["LIFE_EDGE_WEB_PEER"],databaseHost=e["LIFE_DB_BIND"],database="life_prod",deploymentId=e["LIFE_DEPLOYMENT_ID"])))
PY
chown root:999 "$LIFE_PROD_SECRET_DIR/"{release,proof}; chmod 0440 "$LIFE_PROD_SECRET_DIR/"{release,proof}
mkdir -m 0700 "$LIFE_PROD_SECRET_DIR/delivery"; chown 1000:1000 "$LIFE_PROD_SECRET_DIR/delivery"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj /CN=life.example.test -addext subjectAltName=DNS:life.example.test -keyout "$LIFE_PROD_SECRET_DIR/tls_key" -out "$LIFE_PROD_SECRET_DIR/certificate" >/dev/null 2>&1
chown root:1000 "$LIFE_PROD_SECRET_DIR/"{tls_key,certificate}; chmod 0440 "$LIFE_PROD_SECRET_DIR/"{tls_key,certificate}
docker network create --internal --subnet 172.29.42.0/24 "$ingress" >/dev/null
ingress_created=1
docker network create --internal --subnet 172.29.43.0/24 "$client_net" >/dev/null
client_created=1
dc config -q
dc config --format json | python3 deploy/production-ci/compose-check.py
settle
composition_created=1
echo "Starting synthetic database"
guarded dc up -d --wait --wait-timeout 120 db
guarded dc run --rm --no-deps -T migrate
owner psql -X -v ON_ERROR_STOP=1 -d life_prod < deploy/production-grants.sql
guarded dc run --rm --no-deps -T migrate
guarded dc run --rm --no-deps -T check
expect_fail() {
  local name=$1; shift
  if dc run --rm --no-deps -T "$@" > "$LIFE_PROD_SECRET_DIR/negative.log" 2>&1; then
    echo "Unexpected acceptance: $name" >&2; return 1
  fi
  grep -qx 'Local server failed. Check configuration, database, build and migrations.' "$LIFE_PROD_SECRET_DIR/negative.log"
  echo "Rejected $name"
}
expect_fail invalid-role -e LIFE_PG_USER=life_prod_migrator check
expect_fail invalid-mode -e LIFE_MODE=server check
expect_fail invalid-release -e LIFE_RELEASE_FILE=/nonexistent check
expect_fail invalid-peer -e LIFE_TRUSTED_PROXY=172.29.40.4 check
expect_fail invalid-revision -e LIFE_REVISION=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa check
expect_fail invalid-database -e LIFE_PG_DATABASE=postgres check
chmod 0640 "$LIFE_PROD_SECRET_DIR/release"
expect_fail writable-release check
chmod 0440 "$LIFE_PROD_SECRET_DIR/release"
# The actual database marker must fail even with a matching altered admission.
cp -p "$LIFE_PROD_SECRET_DIR/release" "$LIFE_PROD_SECRET_DIR/original-release"
other=$(openssl rand -hex 16)
python3 - "$LIFE_PROD_SECRET_DIR/release" "$other" <<'PY'
import json,sys
p=sys.argv[1]
v=json.load(open(p))
v["deploymentId"]=sys.argv[2]
with open(p,"w") as w: json.dump(v,w)
PY
expect_fail database-marker -e LIFE_DEPLOYMENT_ID="$other" check
mv "$LIFE_PROD_SECRET_DIR/original-release" "$LIFE_PROD_SECRET_DIR/release"
guarded dc run --rm --no-deps -T check
[[ "$(admin psql -XAtq -d life_prod -f - <<'SQL'
SELECT NOT has_database_privilege('life_prod_app','postgres','CONNECT')
 AND NOT has_database_privilege('life_prod_issuer','template1','CONNECT')
 AND NOT has_schema_privilege('life_prod_app','public','CREATE')
 AND NOT has_schema_privilege('life_prod_issuer','public','CREATE')
 AND NOT has_table_privilege('life_prod_issuer','tasks','SELECT')
 AND NOT has_table_privilege('life_prod_issuer','journal_entries','SELECT')
 AND NOT has_table_privilege('life_prod_issuer','inbox_items','SELECT')
 AND NOT has_column_privilege('life_prod_issuer','users','password_hash','SELECT')
 AND NOT has_column_privilege('life_prod_issuer','users','active','UPDATE')
 AND has_column_privilege('life_prod_issuer','users','created_at','UPDATE')
 AND NOT EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname IN ('life_prod_issuer','life_prod_app','life_prod_migrator'))
 AND NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('life_prod_issuer','life_prod_app','life_prod_migrator') AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls));
SQL
)" = t ]]
echo 'Production database role/migration/admission checks PASS'
echo "Starting isolated production web and edge"
guarded dc up -d --wait --wait-timeout 120 web edge
docker inspect $(dc ps -q db web edge) | python3 deploy/production-ci/inspect-check.py
if (( release_prep )); then
  [[ "$(docker inspect -f '{{.Image}}' "$(dc ps -q web)")" = "$tested_app_id" ]]
  [[ "$(docker inspect -f '{{.Image}}' "$(dc ps -q edge)")" = "$tested_edge_id" ]]
fi
# The exact backend refuses a direct local HTTP call and a fake proxy proof.
dc exec -T web node --input-type=module -e 'const r=await fetch("http://"+process.env.LIFE_BIND_HOST+":8080/health/ready",{headers:{"Host":"life.example.test","x-forwarded-proto":"https","x-forwarded-for":"192.0.2.1","x-life-proxy":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}); if(r.status!==403)process.exit(1)'
# Validate/acquire the independently pinned Caddy on the host's network; all test traffic uses private bridges.
docker pull --platform linux/amd64 "$caddy_image" >/dev/null
# Only the disposable proxy sees its synthetic TLS key. No application proof or DB mounts.
caddy_mounts=(
 --mount "type=bind,src=$CI_SOURCE/app/deploy/production-ci/Caddyfile,dst=/etc/caddy/Caddyfile,readonly"
 --mount "type=bind,src=$LIFE_PROD_SECRET_DIR/certificate,dst=/run/life-caddy/certificate,readonly"
 --mount "type=bind,src=$LIFE_PROD_SECRET_DIR/tls_key,dst=/run/life-caddy/tls_key,readonly"
 --tmpfs /data:rw,mode=1777 --tmpfs /config:rw,mode=1777
)
caddy_security=(--read-only --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 --pids-limit 64 --memory 128m --memory-swap 128m --cpus .25)
docker run --rm --network none "${caddy_security[@]}" "${caddy_mounts[@]}" --entrypoint caddy "$caddy_image" validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker run --rm --network none "${caddy_security[@]}" "${caddy_mounts[@]}" --entrypoint caddy "$caddy_image" adapt --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
docker run -d --name "$caddy" "${caddy_security[@]}" "${caddy_mounts[@]}" --network "$client_net" --ip 172.29.43.2 --network-alias life.example.test --entrypoint caddy "$caddy_image" run --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
caddy_created=1
docker network connect --ip "$LIFE_CADDY_PEER" "$ingress" "$caddy"
check_caddy_isolation "$caddy" browser "$CI_SOURCE/app/deploy/production-ci/Caddyfile"
# Actual client IP tested using hashed auth limit bucket from this separately addressed client.
input="$LIFE_PROD_SECRET_DIR/browser-input"
status="$LIFE_PROD_SECRET_DIR/browser-status"
run=$(openssl rand -hex 8)
for suffix in a b; do
  login="qa_${run}_$suffix"
  printf '%s\n' "$login" | dc run --rm --no-deps -T delivery admin invite
  f="$LIFE_PROD_SECRET_DIR/delivery/invite.secret"
  [[ "$(stat -c %u:%a "$f")" = 1000:600 && ! -L "$f" ]]
  printf '%s\n' "$login" >> "$input"
  cat "$f" >> "$input"; printf '\n' >> "$input"
  rm "$f"
done
settle
# Fresh synthetic handshake directory contains only two fixed marker files.
# Mount that directory read-only to browser; nothing from its parent is mounted.
control_dir="$LIFE_PROD_SECRET_DIR/restart-control"
mkdir -m 0755 "$control_dir"
restart_control="$control_dir"
[[ "$(stat -c %u:%a "$restart_control")" = '0:755' && ! -L "$restart_control" ]]
publish_restart_marker() {
  local name="$1" value="$2" tmp
  case "$name:$value" in stopped:STOPPED|started:STARTED) ;; *) return 1;; esac
  tmp="$restart_control/.$name.tmp"
  (set -C; printf '%s\n' "$value" > "$tmp")
  chmod 0444 "$tmp"
  # Atomic no-clobber publication in the private CI-only directory.
  ln -T -- "$tmp" "$restart_control/$name"
  rm -- "$tmp"
}
browser_created=1
docker run --name "$browser" --network "$client_net" --ip 172.29.43.10 --read-only --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 --group-add 1000 --pids-limit 150 --memory 768m --memory-swap 768m --cpus .75 --shm-size 128m --tmpfs /tmp:rw,noexec,nosuid,nodev,size=128m -e HOME=/tmp \
 --mount "type=bind,src=$CI_SOURCE/app/deploy/production-ci/browser.mjs,dst=/life/deploy/production-browser-ci.mjs,readonly" \
 --mount "type=bind,src=$LIFE_PROD_SECRET_DIR/certificate,dst=/run/life-caddy/certificate,readonly" \
 --mount "type=bind,src=$restart_control,dst=/run/life-restart-control,readonly" \
 --entrypoint node -i "sirius-life-browser:$LIFE_REVISION" deploy/production-browser-ci.mjs < "$input" > "$status" 2>&1 &
runner=$!
# Only explicit actual HTTP gateway errors may establish outage after the
# bounded edge source fix. Transport failures are diagnostics, not success.
restart_down='^PROD_RESTART_DOWN status=(502|503|504) transport=none$'
restart_direct_down='^PROD_RESTART_DIRECT_DOWN status=(502|503|504) transport=none$'
browser_diagnostics() {
  # Only bounded status/byte counts, presence/exact-policy flags, known TLS codes,
  # and fixed stage labels; never raw headers, body, tokens or exception messages.
  grep -E '^QA probe [a-z0-9-]+ status=[0-9]{1,3} bytes=[0-9]+ hsts=[01] cache=(no-store|public-max-age-0|missing|other) csp=[01] cookie=[01] proof=[01] cors=[01]$|^QA tls error [a-z0-9-]+ code=[A-Z0-9_]+$|^QA failed at [a-zA-Z0-9 _-]+$|^QA register i=[01] posts=[0-9] responses=[0-9] status=[0-9]{1,3} csrf=[0-9]{1,3} me=[0-9]{1,3} failures=[0-9] transport=(none|reset|closed|empty|http2|timeout|aborted|failed|other) cookie=[01] session=[01] alert=(none|rate|rejected|network|session|other|unavailable)$|^PROD_TLS_PROBES_PASS$|^PROD_RESTART_READY$|^PROD_RESTART_DIRECT_BASELINE_PASS$|^PROD_RESTART_UP status=200$|^QA restart gateway policy client=(browser|direct) empty=[01] cache=[01] safe=[01]$|^QA restart read phase=(down|up) status=[0-9]{1,3} transport=(none|connection-reset|connection-closed|empty-response|http2-protocol|client-timeout|client-abort|unknown-network|other|inconsistent) elapsed_ms=[0-9]{1,5}$|^QA restart direct phase=(baseline|down) status=[0-9]{1,3} transport=(none|connection-reset|connection-aborted|client-timeout|invalid-response|unknown-network) elapsed_ms=[0-9]{1,5}$|'"$restart_down|$restart_direct_down" "$status" >&2 || :
}
registration_db_diagnostic() {
  # This is the disposable synthetic database only. Never print account names,
  # tokens, rows, raw SQL errors or credentials; the failed gate stays failed.
  [[ "$run" =~ ^[a-f0-9]{16}$ ]] || return 0
  local suffix result login sql
  for suffix in a b; do
    login="qa_${run}_$suffix"
    sql="SELECT CASE WHEN EXISTS(SELECT 1 FROM users WHERE login='$login') THEN 1 ELSE 0 END, CASE WHEN EXISTS(SELECT 1 FROM auth_tokens WHERE invite_login='$login' AND purpose='invite' AND consumed_at IS NOT NULL) THEN 1 ELSE 0 END, CASE WHEN EXISTS(SELECT 1 FROM sessions s JOIN users u ON u.id=s.user_id WHERE u.login='$login' AND s.secure_web) THEN 1 ELSE 0 END"
    if result=$(timeout -k 2 6 docker compose -p sirius-life-production -f deploy/production.compose.yaml --profile production --profile jobs exec -T db sh -ec 'export PGPASSWORD="$(cat /run/secrets/migrator)"; export PGOPTIONS="-c default_transaction_read_only=on"; exec psql -h 127.0.0.1 -U life_prod_migrator -d life_prod -XAtq -v ON_ERROR_STOP=1 -c "$1"' sh "$sql" 2>/dev/null) && [[ "$result" =~ ^([01])\|([01])\|([01])$ ]]; then
      printf 'QA registration DB slot=%s account=%s consumed=%s session=%s\n' "$suffix" "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" >&2
    else
      printf 'QA registration DB slot=%s unavailable\n' "$suffix" >&2
    fi
  done
}
browser_failure() {
  browser_diagnostics
  registration_db_diagnostic
  for container in "$caddy" "$browser"; do
    docker inspect -f 'QA container {{.Name}} state={{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}}' "$container" >&2 || :
  done
}
limit=$((SECONDS+150))
until grep -qx PROD_RESTART_READY "$status"; do
  capacity 900 8 3 && kill -0 "$runner" 2>/dev/null && (( SECONDS < limit )) || { echo 'Production browser gate failed before restart'; browser_failure; exit 1; }
  sleep 1
done
grep -qx PROD_RESTART_DIRECT_BASELINE_PASS "$status"
id=$(dc ps -q web)
edge_id=$(dc ps -q edge)
[[ -n "$edge_id" ]]
dc stop -t 15 web
[[ "$(docker inspect -f '{{.State.ExitCode}} {{.State.OOMKilled}}' "$id")" = '0 false' ]]
docker logs --tail 1 "$id" 2>&1 | grep -qx Stopped
[[ "$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}' "$id")" = 'exited 0 false' ]]
publish_restart_marker stopped STOPPED
# Hold the actual stopped state until the authenticated browser confirms a
# gateway outage; no timing race with an assumed two-second sample window.
limit=$((SECONDS+35))
until grep -Eq "$restart_down" "$status"; do
  capacity 900 8 3 && kill -0 "$runner" 2>/dev/null && (( SECONDS < limit )) || { echo 'Production browser did not observe gateway outage'; browser_failure; exit 1; }
  sleep 1
done
grep -Eq "$restart_direct_down" "$status"
[[ "$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}' "$id")" = 'exited 0 false' ]]
if grep -qx 'PROD_RESTART_UP status=200' "$status"; then echo 'Unexpected recovery before web start'; browser_failure; exit 1; fi
sleep 2
if grep -qx 'PROD_RESTART_UP status=200' "$status"; then echo 'Unexpected recovery before web start'; browser_failure; exit 1; fi
dc start web
[[ "$(dc ps -q web)" = "$id" ]]
[[ "$(docker inspect -f '{{.State.Running}} {{.State.OOMKilled}}' "$id")" = 'true false' ]]
publish_restart_marker started STARTED
limit=$((SECONDS+90))
while kill -0 "$runner" 2>/dev/null; do
  capacity 900 8 3 && (( SECONDS < limit )) || { echo 'Production browser recovery exceeded bounds'; browser_failure; exit 1; }
  sleep 1
done
if ! wait "$runner"; then
  browser_failure
  exit 1
fi
browser_diagnostics
grep -qx PROD_TLS_PROBES_PASS "$status"
grep -qx PROD_RESTART_DIRECT_BASELINE_PASS "$status"
grep -Eq "$restart_direct_down" "$status"
grep -Eq "$restart_down" "$status"
grep -qx 'PROD_RESTART_UP status=200' "$status"
grep -qx PRODUCTION_BROWSER_PASS "$status"
[[ "$(dc ps -q web)" = "$id" && "$(dc ps -q edge)" = "$edge_id" ]]
[[ "$(docker inspect -f '{{.State.Running}} {{.State.OOMKilled}}' "$id")" = 'true false' ]]
# Keep both health checks inside the same existing 90-second recovery budget.
until [[ "$(docker inspect -f '{{.State.Health.Status}}' "$id")" = healthy && "$(docker inspect -f '{{.State.Health.Status}}' "$edge_id")" = healthy ]]; do
  capacity 900 8 3 && (( SECONDS < limit )) || { echo 'Production web/edge health did not recover within bounds'; browser_failure; exit 1; }
  sleep 1
done
capacity 900 8 3 && (( SECONDS < limit )) || { echo 'Production recovery exceeded bounds'; browser_failure; exit 1; }
# Browser's exact previously verified production-site-only IPv4 proxy is finished.
# Keep the proof/invite log evidence privately before removing the owned phase.
[[ "$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}' "$browser")" = 'exited 0 false' ]]
if (( release_prep )); then
  [[ "$(docker inspect -f '{{.Image}}' "$browser")" = "$tested_browser_id" ]]
fi
browser_container_id=$(docker inspect -f '{{.Id}}' "$browser")
browser_caddy_id=$(docker inspect -f '{{.Id}}' "$caddy")
browser_net_id=$(docker network inspect -f '{{.Id}}' "$client_net")
docker rm "$browser" >/dev/null
browser_created=0
docker stop -t 10 "$caddy" >/dev/null
[[ "$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}' "$caddy")" = 'exited 0 false' ]]
docker logs "$caddy" > "$LIFE_PROD_SECRET_DIR/caddy-browser.log" 2>&1
docker rm "$caddy" >/dev/null
caddy_created=0
docker network rm "$client_net" >/dev/null
client_created=0
old_browser=$(docker ps -aq --no-trunc --filter "id=$browser_container_id")
old_caddy=$(docker ps -aq --no-trunc --filter "id=$browser_caddy_id")
old_net=$(docker network ls -q --no-trunc --filter "id=$browser_net_id")
[[ -z "$old_browser" && -z "$old_caddy" && -z "$old_net" ]]
# Ingress still contains exactly the same private edge; no overlapping proxy peers.
expected_edge_id=$(docker inspect -f '{{.Id}}' "$edge_id")
docker network inspect "$ingress" | python3 -c 'import json,sys; n,=json.load(sys.stdin); assert set(n["Containers"])=={sys.argv[1]}' "$expected_edge_id"
[[ "$(dc ps -q web)" = "$id" && "$(dc ps -q edge)" = "$edge_id" ]]
echo 'Finished IPv4 production-shape browser phase; original client network and proxy removed'
# Start a distinct disposable wire-only listener with the exact strict globals
# and original dual-stack fixture. It is not the shared production site config.
settle
docker network create --internal --ipv6 --subnet 172.29.43.0/24 --subnet fd42:43::/64 "$client_net" >/dev/null
client_created=1
[[ "$(docker network inspect -f '{{.Id}}' "$client_net")" != "$browser_net_id" ]]
wire_caddy_mounts=(--mount "type=bind,src=$CI_SOURCE/app/deploy/production-ci/Caddyfile.wire,dst=/etc/caddy/Caddyfile,readonly" "${caddy_mounts[@]:2}")
docker run --rm --network none "${caddy_security[@]}" "${wire_caddy_mounts[@]}" --entrypoint caddy "$caddy_image" validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker run --rm --network none "${caddy_security[@]}" "${wire_caddy_mounts[@]}" --entrypoint caddy "$caddy_image" adapt --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
docker run -d --name "$wire_caddy" "${caddy_security[@]}" "${wire_caddy_mounts[@]}" --network "$client_net" --ip 172.29.43.2 --ip6 fd42:43::2 --network-alias life.example.test --entrypoint caddy "$caddy_image" run --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
wire_caddy_created=1
[[ "$(docker inspect -f '{{.Id}}' "$wire_caddy")" != "$browser_caddy_id" ]]
docker network connect --ip "$LIFE_CADDY_PEER" "$ingress" "$wire_caddy"
check_caddy_isolation "$wire_caddy" wire "$CI_SOURCE/app/deploy/production-ci/Caddyfile.wire"
# Four distinct raw synthetic clients run sequentially within one auth window.
# Keep the existing proof/invite scan across BOTH proxy phases and services.
run_caddy_wire
cat "$LIFE_PROD_SECRET_DIR/caddy-browser.log" > "$LIFE_PROD_SECRET_DIR/caddy.log"
docker logs "$wire_caddy" >> "$LIFE_PROD_SECRET_DIR/caddy.log" 2>&1
rm "$LIFE_PROD_SECRET_DIR/caddy-browser.log"
docker logs "$(dc ps -q web)" > "$LIFE_PROD_SECRET_DIR/web.log" 2>&1
docker logs "$(dc ps -q edge)" > "$LIFE_PROD_SECRET_DIR/edge.log" 2>&1
python3 - "$LIFE_PROD_SECRET_DIR" <<'PYLOG'
from pathlib import Path
import sys
p=Path(sys.argv[1])
tokens=(p/"browser-input").read_text().splitlines()[1::2]
tokens += [(p/"proof").read_text().strip()]
for f in ("caddy.log","web.log","edge.log"):
    content=(p/f).read_text(errors="replace")
    assert all(t not in content for t in tokens), "synthetic credential appeared in log"
print("No synthetic proof/invite leaked to proxy/backend logs")
PYLOG
rm "$input" "$status" "$LIFE_PROD_SECRET_DIR/"{caddy,web,edge}.log
bucket=$(printf '%s' 'register:ip:172.29.43.10' | sha256sum | cut -d ' ' -f1)
spoof=$(printf '%s' 'register:ip:192.0.2.123' | sha256sum | cut -d ' ' -f1)
[[ "$(admin psql -XAtq -d life_prod -c "SELECT EXISTS(SELECT 1 FROM auth_limits WHERE bucket='$bucket') AND NOT EXISTS(SELECT 1 FROM auth_limits WHERE bucket='$spoof')")" = t ]]
echo 'Actual Caddy TLS, browser, tenant separation, proxy IP, TERM and replay PASS'
# Interim restore isolation: independent DATABASE with no app/issuer CONNECT on the
# synthetic cluster. A distinct cluster, encrypted off-host copy, RPO/RTO remain mandatory.
temp="$LIFE_PROD_SECRET_DIR/test.dump"
restore="life_restore_$run"
[[ "$restore" =~ ^life_restore_[a-f0-9]{16}$ ]]
# PostgreSQL initdb/template0 already creates and owns public. Verify that both
# copies have the same default metadata before excluding only redundant archive
# SCHEMA/standard COMMENT entries; migrator must NEVER gain database CREATE.
public_schema="SELECT nspowner::regrole::text='pg_database_owner' AND obj_description(oid,'pg_namespace')='standard public schema' AND has_schema_privilege('life_prod_migrator','public','USAGE') AND has_schema_privilege('life_prod_migrator','public','CREATE') AND NOT has_database_privilege('life_prod_migrator',current_database(),'CREATE') FROM pg_namespace WHERE nspname='public'"
verify_public() {
  [[ "$(admin psql -XAtq -v ON_ERROR_STOP=1 -d "$1" -c "$public_schema")" = t ]]
}
verify_public life_prod
owner pg_dump -Fc -n public --no-owner --no-acl -d life_prod > "$temp"
sha256sum "$temp" > "$temp.sha256"; sha256sum -c "$temp.sha256" >/dev/null
admin createdb -T template0 "$restore"
restore_grant_pending=1
admin psql -X -v ON_ERROR_STOP=1 -d "$restore" -c "REVOKE ALL ON DATABASE $restore FROM PUBLIC; GRANT CONNECT ON DATABASE $restore TO life_prod_migrator; REVOKE ALL ON SCHEMA public FROM PUBLIC; GRANT USAGE,CREATE ON SCHEMA public TO life_prod_migrator"
verify_public "$restore"
[[ "$(admin psql -XAtq -v ON_ERROR_STOP=1 -d "$restore" -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'")" = 0 ]]
restore_acl="SELECT NOT has_database_privilege('life_prod_app','$restore','CONNECT') AND NOT has_database_privilege('life_prod_issuer','$restore','CONNECT')"
[[ "$(admin psql -XAtq -v ON_ERROR_STOP=1 -d life_prod -c "$restore_acl")" = t ]]
owner pg_restore --list < "$temp" > "$temp.list"
python3 deploy/production-ci/restore-toc.py --verified-public-schema < "$temp.list" > "$temp.use-list"
container_list="/tmp/life-restore-$run.toc"
# Only the small validated TOC goes in the synthetic DB container's existing
# private tmpfs; no credential/volume mount, privileges or source schema change.
dc exec -T db sh -ec 'umask 077; set -C; cat > "$1"; test -f "$1"; test ! -L "$1"; test "$(stat -c %u:%a "$1")" = 999:600' sh "$container_list" < "$temp.use-list"
sha256sum -c "$temp.sha256" >/dev/null
if ! owner pg_restore --use-list="$container_list" --exit-on-error --single-transaction --no-owner --no-acl -d "$restore" < "$temp" 2> "$temp.restore-private.log"; then
  echo 'Restore of validated application TOC failed; no data or raw PostgreSQL errors emitted' >&2
  # Only bounded, known failure categories; raw restore diagnostics stay private.
  grep -q 'ERROR:  permission denied' "$temp.restore-private.log" && echo 'Restore category: permission denied' >&2 || :
  grep -q 'ERROR:  .*already exists' "$temp.restore-private.log" && echo 'Restore category: object already exists' >&2 || :
  exit 1
fi
dc exec -T db rm -- "$container_list"
verify_public life_prod
verify_public "$restore"
# Compare application table/constraint/index metadata as well as data below.
# No schema, constraint, index, row or value is emitted to public CI logs.
catalog_sql="SELECT line FROM (
 SELECT 'TABLE:'||tablename AS line FROM pg_tables WHERE schemaname='public'
 UNION ALL SELECT 'CONSTRAINT:'||c.relname||':'||k.conname||':'||pg_get_constraintdef(k.oid,true)
 FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
 UNION ALL SELECT 'INDEX:'||indexname||':'||indexdef FROM pg_indexes WHERE schemaname='public'
 ) AS catalog ORDER BY line COLLATE \"C\""
source_catalog=$(owner psql -XAtq -v ON_ERROR_STOP=1 -d life_prod -c "$catalog_sql" | sha256sum)
restore_catalog=$(owner psql -XAtq -v ON_ERROR_STOP=1 -d "$restore" -c "$catalog_sql" | sha256sum)
[[ "$source_catalog" = "$restore_catalog" ]]
# Eight core table count and content digests; no row values emitted.
for table in users sessions tasks receipts journal_entries journal_moods inbox_items schema_migrations; do
  count="SELECT count(*) FROM public.$table"
  sql="SELECT to_jsonb(t)::text FROM public.$table t ORDER BY to_jsonb(t)::text"
  source_count=$(owner psql -XAtq -v ON_ERROR_STOP=1 -d life_prod -c "$count")
  restore_count=$(owner psql -XAtq -v ON_ERROR_STOP=1 -d "$restore" -c "$count")
  [[ "$source_count" =~ ^[0-9]+$ && "$source_count" = "$restore_count" ]]
  source_hash=$(owner psql -XAtq -v ON_ERROR_STOP=1 -d life_prod -c "$sql" | sha256sum)
  restored_hash=$(owner psql -XAtq -v ON_ERROR_STOP=1 -d "$restore" -c "$sql" | sha256sum)
  [[ "$source_hash" = "$restored_hash" ]]
done
[[ "$(admin psql -XAtq -v ON_ERROR_STOP=1 -d life_prod -c "$restore_acl")" = t ]]
# End the migrator's temporary restore-only connection grant, returning the
# source role to its original single-database isolation. Retain the synthetic DB.
admin psql -X -v ON_ERROR_STOP=1 -d life_prod -c "REVOKE CONNECT ON DATABASE $restore FROM life_prod_migrator"
[[ "$(admin psql -XAtq -v ON_ERROR_STOP=1 -d life_prod -c "$restore_acl AND NOT has_database_privilege('life_prod_migrator','$restore','CONNECT')")" = t ]]
restore_grant_pending=0
echo 'Synthetic same-cluster independent DB restore: eight tables, application catalog and ACL PASS'

capacity 900 8 3
if (( release_prep )); then
  [[ "$(docker inspect -f '{{.Image}}' "$(dc ps -q web)")" = "$tested_app_id" ]]
  [[ "$(docker inspect -f '{{.Image}}' "$(dc ps -q edge)")" = "$tested_edge_id" ]]
  [[ "$(docker image inspect -f '{{.Id}}' "sirius-life-production:$LIFE_REVISION")" = "$tested_app_id" ]]
  [[ "$(docker image inspect -f '{{.Id}}' "sirius-life-production-edge:$LIFE_REVISION")" = "$tested_edge_id" ]]
  [[ "$(docker image inspect -f '{{.Id}}' "sirius-life-browser:$LIFE_REVISION")" = "$tested_browser_id" ]]
  printf 'RELEASE_TESTED_APP_IMAGE_ID=%s\nRELEASE_TESTED_EDGE_IMAGE_ID=%s\nRELEASE_TESTED_BROWSER_IMAGE_ID=%s\n' "$tested_app_id" "$tested_edge_id" "$tested_browser_id"
fi
echo 'PRODUCTION_SHAPE_SMOKE_PASS (not full acceptance; no release artifact)'
