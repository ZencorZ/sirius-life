#!/bin/bash
# Hosted synthetic proxy outage diagnostic only; not a release gate. No real data, deployment or ports.
set -euo pipefail
umask 077
[[ "$EUID" = 0 && "${GITHUB_ACTIONS:-}" = true && "${RUNNER_ENVIRONMENT:-}" = github-hosted &&
  "${GITHUB_REPOSITORY:-}" = ZencorZ/sirius-life && "${GITHUB_EVENT_NAME:-}" = push &&
  "${GITHUB_REF:-}" = refs/heads/diagnostic/production-proxy-outage &&
  "${LIFE_REVISION:-}" = "${GITHUB_SHA:-}" && "$LIFE_REVISION" =~ ^[a-f0-9]{40}$ ]]
[[ -z "${DOCKER_HOST:-}" && "$(docker context inspect --format '{{.Endpoints.docker.Host}}')" = unix:///var/run/docker.sock ]]
cd "$CI_SOURCE/app"
export LIFE_PROD_SECRET_DIR="$RUNNER_TEMP/life-production-diagnostic-$GITHUB_SHA"
export LIFE_DB_SUBNET=172.29.41.0/24 LIFE_DB_BIND=172.29.41.2
export LIFE_WEB_SUBNET=172.29.40.0/24 LIFE_WEB_BIND=172.29.40.2 LIFE_EDGE_WEB_PEER=172.29.40.3
export LIFE_EDGE_BIND=172.29.42.2 LIFE_CADDY_PEER=172.29.42.3 LIFE_WEB_ORIGIN=https://life.example.test
export LIFE_DEPLOYMENT_ID
LIFE_DEPLOYMENT_ID=$(openssl rand -hex 16)
client_net=sirius-life-ci-client
ingress=sirius-life-ingress
caddy=sirius-life-ci-caddy
client=sirius-life-ci-diagnostic-client
peer=sirius-life-ci-diagnostic-peer
builder=life-production-ci-bounded
caddy_image=caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
dc() { docker compose -p sirius-life-production -f deploy/production.compose.yaml --profile production --profile jobs "$@"; }
admin() { dc exec -T db sh -ec 'export PGPASSWORD="$(cat /run/secrets/admin)" PGUSER=life_prod_admin PGHOST=127.0.0.1; exec "$@"' sh "$@"; }
owner() { dc exec -T db sh -ec 'export PGPASSWORD="$(cat /run/secrets/migrator)" PGUSER=life_prod_migrator PGHOST=127.0.0.1; exec "$@"' sh "$@"; }
[[ -z "$(docker ps -aq --filter label=com.docker.compose.project=sirius-life-production)" ]]
for name in "$client_net" "$ingress"; do
  if docker network inspect "$name" >/dev/null 2>&1; then echo 'CI network already exists'; exit 1; fi
done
for name in "$caddy" "$client" "$peer"; do
  if docker container inspect "$name" >/dev/null 2>&1; then echo 'CI container already exists'; exit 1; fi
done
if docker volume inspect sirius-life-production_prod_pgdata >/dev/null 2>&1; then echo 'CI volume already exists'; exit 1; fi
mkdir -m 0700 "$LIFE_PROD_SECRET_DIR"
# Fail closed on overlap with actual host routes or any Docker network.
ip -j route > "$LIFE_PROD_SECRET_DIR/routes.json"
docker network ls -q | xargs -r docker network inspect > "$LIFE_PROD_SECRET_DIR/networks.json"
python3 deploy/production-ci/networks.py "$LIFE_PROD_SECRET_DIR/routes.json" "$LIFE_PROD_SECRET_DIR/networks.json"
rm "$LIFE_PROD_SECRET_DIR/routes.json" "$LIFE_PROD_SECRET_DIR/networks.json"
ingress_created=0 client_created=0 builder_created=0 caddy_created=0 client_container_created=0 composition_created=0
restart_control=""
cleanup() {
  local error=$?
  trap - EXIT INT TERM
  (( client_container_created == 0 )) || docker rm -f "$client" >/dev/null 2>&1 || error=1
  if docker container inspect "$peer" >/dev/null 2>&1; then
    [[ "$(docker inspect -f '{{index .Config.Labels "io.sirius-life.diagnostic"}}' "$peer")" = "$GITHUB_SHA" ]] && docker rm -f "$peer" >/dev/null || error=1
  fi
  if [[ -n "$restart_control" ]]; then
    rm -f -- "$restart_control"/{stopped,started,.stopped.tmp,.started.tmp} || error=1
    rmdir -- "$restart_control" || error=1
  fi
  (( caddy_created == 0 )) || docker rm -f "$caddy" >/dev/null 2>&1 || error=1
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
for target in production production-edge; do
  guarded docker buildx build --builder "$builder" --platform linux/amd64 --pull --load -f deploy/Dockerfile --target "$target" -t "sirius-life-$target:$LIFE_REVISION" .
  [[ "$(docker image inspect -f '{{.Os}}/{{.Architecture}} {{.Config.User}}' "sirius-life-$target:$LIFE_REVISION")" = 'linux/amd64 node' ]]
done
docker buildx rm "$builder" >/dev/null
builder_created=0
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
echo 'Diagnostic positive DB role/migration/admission checks PASS (not full gate)'
echo "Starting isolated production web and edge"
guarded dc up -d --wait --wait-timeout 120 web edge
docker inspect $(dc ps -q db web edge) | python3 deploy/production-ci/inspect-check.py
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
docker run --rm --network none "${caddy_security[@]}" "${caddy_mounts[@]}" --entrypoint caddy "$caddy_image" adapt --config /etc/caddy/Caddyfile --adapter caddyfile > "$LIFE_PROD_SECRET_DIR/caddy-adapt.json"
python3 deploy/production-diagnostic/snapshot.py caddy-config "$LIFE_PROD_SECRET_DIR/caddy-adapt.json"
rm "$LIFE_PROD_SECRET_DIR/caddy-adapt.json"
docker run -d --name "$caddy" "${caddy_security[@]}" "${caddy_mounts[@]}" --network "$client_net" --ip 172.29.43.2 --network-alias life.example.test --entrypoint caddy "$caddy_image" run --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
caddy_created=1
docker network connect --ip "$LIFE_CADDY_PEER" "$ingress" "$caddy"
# Actual isolated trace client (Node only; no browser suite or release artifact).
node_image=node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
docker pull --platform linux/amd64 "$node_image" >/dev/null
control_dir="$LIFE_PROD_SECRET_DIR/restart-control"
mkdir -m 0755 "$control_dir"
restart_control="$control_dir"
[[ "$(stat -c %u:%a "$restart_control")" = '0:755' && ! -L "$restart_control" ]]
publish_marker() {
  local name="$1" value="$2" tmp
  case "$name:$value" in stopped:STOPPED|started:STARTED) ;; *) return 1;; esac
  tmp="$restart_control/.$name.tmp"
  (set -C; printf '%s\n' "$value" > "$tmp")
  chmod 0444 "$tmp"
  ln -T -- "$tmp" "$restart_control/$name"
  rm -- "$tmp"
}
input="$LIFE_PROD_SECRET_DIR/diagnostic-input"
status="$LIFE_PROD_SECRET_DIR/diagnostic-status"
run=$(openssl rand -hex 8)
login="qa_${run}_a"
printf '%s\n' "$login" | dc run --rm --no-deps -T delivery admin invite
f="$LIFE_PROD_SECRET_DIR/delivery/invite.secret"
[[ "$(stat -c %u:%a "$f")" = 1000:600 && ! -L "$f" ]]
printf '%s\n' "$login" > "$input"; cat "$f" >> "$input"; printf '\n' >> "$input"; rm "$f"
settle
client_container_created=1
docker run --name "$client" --network "$client_net" --ip 172.29.43.10 --read-only --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 --pids-limit 150 --memory 768m --memory-swap 768m --cpus .75 --tmpfs /tmp:rw,noexec,nosuid,nodev,size=128m \
 --mount "type=bind,src=$CI_SOURCE/app/deploy/production-diagnostic/probe.mjs,dst=/probe.mjs,readonly" \
 --mount "type=bind,src=$LIFE_PROD_SECRET_DIR/certificate,dst=/run/diagnostic/certificate,readonly" \
 --mount "type=bind,src=$restart_control,dst=/run/diagnostic/control,readonly" \
 --entrypoint node -i "$node_image" /probe.mjs client < "$input" > "$status" 2>&1 &
client_pid=$!
phase_report() {
  local file="$1"
  grep -E '^DIAG PROBE phase=(baseline|down|recovery) leg=(https-root|https-auth|caddy-listener|edge-tcp|edge-http|web-tcp) status=[0-9]{1,3} result=(http|connected|reset|refused|aborted|network-timeout|unreachable|dns|other|invalid-response|client-timeout) elapsed_ms=[0-9]{1,5} tcp_ms=-?[0-9]{1,5} tls_ms=-?[0-9]{1,5} headers_ms=-?[0-9]{1,5}$|^DIAG CLIENT_(READY|DOWN_COMPLETE|RECOVERY_COMPLETE)$|^DIAG failed at [a-z ]+$|^DIAG PROXY_ENV role=(client|peer) http=[01] https=[01] all=[01] node=[01]$' "$file" || :
}
await_client() {
  local marker="$1" seconds="$2" limit
  limit=$((SECONDS+seconds))
  until grep -qx "$marker" "$status"; do
    capacity 900 8 3 && kill -0 "$client_pid" 2>/dev/null && (( SECONDS < limit )) || { echo 'DIAG client marker unavailable'; phase_report "$status"; return 1; }
    sleep 1
  done
}
web_id=$(dc ps -q web); edge_id=$(dc ps -q edge); caddy_id=$(docker inspect -f '{{.Id}}' "$caddy")
[[ -n "$web_id" && -n "$edge_id" && -n "$caddy_id" ]]
trace_snapshot() {
  local phase="$1" role id
  docker inspect "$caddy_id" "$edge_id" "$web_id" > "$LIFE_PROD_SECRET_DIR/$phase.inspect"
  python3 deploy/production-diagnostic/snapshot.py snapshot "$phase" "$LIFE_PROD_SECRET_DIR/baseline.inspect" "$LIFE_PROD_SECRET_DIR/$phase.inspect"
  for role in caddy edge; do
    id="$caddy_id"; if [[ "$role" = edge ]]; then id="$edge_id"; fi
    if timeout 6 docker exec "$id" cat /proc/net/route > "$LIFE_PROD_SECRET_DIR/$phase.$role.routes" 2>/dev/null &&
      timeout 6 docker exec "$id" cat /sys/fs/cgroup/cpu.stat > "$LIFE_PROD_SECRET_DIR/$phase.$role.cpu" 2>/dev/null; then
      python3 deploy/production-diagnostic/snapshot.py route-cpu "$phase" "$role" "$LIFE_PROD_SECRET_DIR/$phase.$role.routes" "$LIFE_PROD_SECRET_DIR/$phase.$role.cpu"
    else
      echo "DIAG ROUTE_CPU phase=$phase role=$role unavailable"
      [[ "$phase" != baseline ]]
    fi
  done
}
peer_trace() {
  local phase="$1" file="$LIFE_PROD_SECRET_DIR/$1.peer" rc=0
  # Only the disposable Caddy's isolated network namespace, not host namespaces.
  timeout 32 docker run --rm --name "$peer" --label "io.sirius-life.diagnostic=$GITHUB_SHA" --network "container:$caddy" --read-only --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 --pids-limit 32 --memory 64m --memory-swap 64m --cpus .1 \
    --mount "type=bind,src=$CI_SOURCE/app/deploy/production-diagnostic/probe.mjs,dst=/probe.mjs,readonly" \
    --entrypoint node "$node_image" /probe.mjs peer "$phase" > "$file" 2>&1 || rc=$?
  phase_report "$file"
  [[ "$rc" = 0 ]]
}
edge_tcp_trace() {
  local phase="$1" file="$LIFE_PROD_SECRET_DIR/$1.edge-tcp" rc=0
  timeout 12 docker exec -i "$edge_id" node --input-type=module - "$phase" > "$file" 2>&1 <<'JS' || rc=$?
import {connect} from 'node:net';
const phase=process.argv[2];if(!['baseline','down','recovery'].includes(phase))process.exit(1);
const start=performance.now();let done=false;const allowed=new Map([['ECONNRESET','reset'],['ECONNREFUSED','refused'],['ETIMEDOUT','network-timeout'],['EHOSTUNREACH','unreachable'],['ENETUNREACH','unreachable']]);
const socket=connect({host:process.env.LIFE_EDGE_WEB,port:8080,localAddress:process.env.LIFE_EDGE_WEB_PEER});
function finish(result){if(done)return;done=true;clearTimeout(timer);socket.destroy();const t=Math.round(performance.now()-start);console.log(`DIAG PROBE phase=${phase} leg=web-tcp status=0 result=${result} elapsed_ms=${t} tcp_ms=${result==='connected'?t:-1} tls_ms=-1 headers_ms=-1`);if(phase==='baseline'&&result!=='connected')process.exitCode=1;}
const timer=setTimeout(()=>finish('client-timeout'),8000);socket.once('connect',()=>finish('connected'));socket.once('error',e=>finish(allowed.get(e?.code)??'other'));
JS
  phase_report "$file"
  [[ "$rc" = 0 ]]
}
await_client 'DIAG CLIENT_READY' 150
[[ "$(docker inspect -f '{{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{.HostConfig.NanoCpus}} {{.HostConfig.PidsLimit}} {{.HostConfig.ReadonlyRootfs}} {{.HostConfig.Privileged}} {{.Config.User}}' "$client")" = '805306368 805306368 750000000 150 true false 1000:1000' ]]
[[ "$(docker inspect -f '{{len .NetworkSettings.Networks}} {{(index .NetworkSettings.Networks "sirius-life-ci-client").IPAddress}}' "$client")" = '1 172.29.43.10' ]]
# Proxy variables are logged as booleans only, never their values.
for role in caddy edge; do
  id="$caddy_id"; if [[ "$role" = edge ]]; then id="$edge_id"; fi
  timeout 6 docker exec "$id" sh -ec 'flag(){ if [ -n "$1" ];then printf 1;else printf 0;fi; }; printf "DIAG PROXY_ENV role=%s http=%s https=%s all=%s node=%s\n" "$1" "$(flag "${HTTP_PROXY:-${http_proxy:-}}")" "$(flag "${HTTPS_PROXY:-${https_proxy:-}}")" "$(flag "${ALL_PROXY:-${all_proxy:-}}")" "$(flag "${NODE_USE_ENV_PROXY:-}")"' sh "$role"
done
trace_snapshot baseline
peer_trace baseline
edge_tcp_trace baseline
capacity 900 8 3
# Actual same web process stopped normally; no edge/Caddy recreation.
dc stop -t 15 web
[[ "$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}' "$web_id")" = 'exited 0 false' ]]
docker logs --tail 1 "$web_id" 2>&1 | grep -qx Stopped
trace_snapshot down
publish_marker stopped STOPPED
peer_trace down & peer_pid=$!
edge_tcp_trace down & edge_pid=$!
# All three independent legs run while the exact web process remains stopped.
await_client 'DIAG CLIENT_DOWN_COMPLETE' 40
peer_rc=0; edge_rc=0
wait "$peer_pid" || peer_rc=$?; wait "$edge_pid" || edge_rc=$?
echo "DIAG NAMESPACE_COMMANDS peer_exit=$peer_rc edge_exit=$edge_rc"
# Preserve actual down observations even if restarting later fails.
phase_report "$status"
trace_snapshot down-after
docker logs "$caddy" > "$LIFE_PROD_SECRET_DIR/caddy-down.log" 2>&1
python3 deploy/production-diagnostic/snapshot.py caddy-logs down "$LIFE_PROD_SECRET_DIR/caddy-down.log"
# An unavailable namespace is a diagnostic observation; still capture HTTPS and recovery.
[[ "$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}' "$web_id")" = 'exited 0 false' ]]
capacity 900 8 3
dc start web
[[ "$(dc ps -q web)" = "$web_id" && "$(dc ps -q edge)" = "$edge_id" ]]
[[ "$(docker inspect -f '{{.State.Running}} {{.State.OOMKilled}}' "$web_id")" = 'true false' ]]
publish_marker started STARTED
await_client 'DIAG CLIENT_RECOVERY_COMPLETE' 90
wait "$client_pid"
trace_snapshot recovery
peer_trace recovery
edge_tcp_trace recovery
phase_report "$status"
# Only aggregate Caddy proxy error status counts, never request/log payloads.
docker logs "$caddy" > "$LIFE_PROD_SECRET_DIR/caddy.log" 2>&1
python3 deploy/production-diagnostic/snapshot.py caddy-logs recovery "$LIFE_PROD_SECRET_DIR/caddy.log"
capacity 900 8 3
echo 'DIAGNOSTIC_CAPTURE_COMPLETE (NOT release, acceptance, or outage PASS)'
