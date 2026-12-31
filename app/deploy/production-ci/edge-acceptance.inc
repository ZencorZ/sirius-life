# Synthetic-only functions sourced by the existing isolated shape driver.
# No target or external network access; all raw helper sources remain reviewed.
run_edge_wire() {
  local log="$LIFE_PROD_SECRET_DIR/edge-wire-local.log" rc=0 state image_id
  image_id=$(docker image inspect -f '{{.Id}}' "sirius-life-browser:$LIFE_REVISION")
  settle
  regression_created=1
  if guarded timeout -k 10 125 docker run --pull never --name "$regression" --label "io.sirius-life.ci-regression=$LIFE_REVISION" \
    --network none --read-only --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 \
    --pids-limit 100 --memory 512m --memory-swap 512m --cpus .75 --tmpfs /tmp:rw,noexec,nosuid,nodev,size=32m \
    -e NODE_USE_ENV_PROXY=0 -e HOME=/tmp \
    --mount "type=bind,src=$CI_SOURCE/app/deploy/production-edge.mjs,dst=/life/deploy/production-edge.mjs,readonly" \
    --mount "type=bind,src=$CI_SOURCE/app/deploy/production-edge-acceptance,dst=/life/deploy/production-edge-acceptance,readonly" \
    --entrypoint node "sirius-life-browser:$LIFE_REVISION" --test --test-reporter=tap deploy/production-edge-acceptance/edge-wire.test.mjs > "$log" 2>&1; then
    rc=0
  else
    rc=$?
  fi
  state=$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}} {{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{.HostConfig.PidsLimit}} {{.HostConfig.NanoCpus}} {{.HostConfig.NetworkMode}}' "$regression")
  echo "Isolated actual edge wire container state: $state"
  if [[ "$rc" != 0 || "$state" != 'exited 0 false 536870912 536870912 100 750000000 none' ]]; then
    echo 'Isolated actual edge wire gate failed' >&2
    return 1
  fi
  [[ "$(docker inspect -f '{{.Image}}' "$regression")" = "$image_id" &&
     "$(docker image inspect -f '{{.Id}}' "sirius-life-browser:$LIFE_REVISION")" = "$image_id" ]]
  grep -qx '# tests 5' "$log"
  grep -qx '# pass 5' "$log"
  for field in fail cancelled skipped todo; do grep -qx "# $field 0" "$log"; done
  grep -E 'Observed closure times \(ms\): body=[0-9]+, headers=[0-9]+, upstream=[0-9]+$' "$log"
  docker rm "$regression" >/dev/null
  regression_created=0
  rm "$log"
  echo 'Actual production edge loopback wire/limits gate PASS (no external network)'
}
check_caddy_isolation() {
  local name="$1" mode="$2" expected_config="$3" image_id expected_edge
  image_id=$(docker image inspect -f '{{.Id}}' "$caddy_image")
  expected_edge=$(docker inspect -f '{{.Id}}' "$(dc ps -q edge)")
  docker inspect "$name" > "$LIFE_PROD_SECRET_DIR/caddy-inspect.json"
  docker network inspect "$client_net" "$ingress" > "$LIFE_PROD_SECRET_DIR/caddy-networks.json"
  python3 - "$LIFE_PROD_SECRET_DIR/caddy-inspect.json" "$LIFE_PROD_SECRET_DIR/caddy-networks.json" "$client_net" "$ingress" "$caddy_image" "$image_id" "$mode" "$expected_config" "$expected_edge" <<'PY'
import json,sys
c,=json.load(open(sys.argv[1])); nets=json.load(open(sys.argv[2]))
client,ingress,image,image_id,mode,expected_config,expected_edge=sys.argv[3:]
assert mode in ("browser","wire")
h=c["HostConfig"]; cfg=c["Config"]; state=c["State"]; n=c["NetworkSettings"]["Networks"]
assert cfg["Image"]==image and c["Image"]==image_id
assert set(n)=={client,ingress}
assert n[client]["IPAddress"]=="172.29.43.2" and n[client]["GlobalIPv6Address"]==("fd42:43::2" if mode=="wire" else "")
assert "life.example.test" in n[client]["Aliases"]
assert n[ingress]["IPAddress"]=="172.29.42.3"
assert h["ReadonlyRootfs"] and not h["Privileged"] and not h.get("PortBindings")
assert cfg["User"]=="1000:1000" and "ALL" in h["CapDrop"] and "no-new-privileges" in str(h["SecurityOpt"])
assert h["Memory"]==128*1048576 and h["MemorySwap"]==h["Memory"] and h["NanoCpus"]==250000000 and h["PidsLimit"]==64
assert state["Running"] and not state["OOMKilled"]
binds={m["Destination"] for m in c["Mounts"] if m["Type"]=="bind"}
assert binds=={"/etc/caddy/Caddyfile","/run/life-caddy/certificate","/run/life-caddy/tls_key"}
assert all(not m["RW"] for m in c["Mounts"] if m["Type"]=="bind")
assert next(m["Source"] for m in c["Mounts"] if m["Destination"]=="/etc/caddy/Caddyfile")==expected_config
assert len(nets)==2
by_name={net["Name"]:net for net in nets}
assert by_name[client]["Internal"] and by_name[client]["EnableIPv6"]==(mode=="wire") and by_name[ingress]["Internal"]
assert {x["Subnet"] for x in by_name[client]["IPAM"]["Config"]}==({"172.29.43.0/24","fd42:43::/64"} if mode=="wire" else {"172.29.43.0/24"})
# Before either client phase starts the fresh client network contains only this Caddy.
assert set(by_name[client]["Containers"])=={c["Id"]}
assert set(by_name[ingress]["Containers"])=={c["Id"],expected_edge}
print("Disposable Caddy "+mode+" private ingress isolation PASS")
PY
  rm "$LIFE_PROD_SECRET_DIR/caddy-inspect.json" "$LIFE_PROD_SECRET_DIR/caddy-networks.json"
}
run_caddy_wire() {
  local wire_dir="$RUNNER_TEMP/life-edge-acceptance-$LIFE_REVISION" start addr code state log image_id
  image_id=$(docker image inspect -f '{{.Id}}' "sirius-life-production:$LIFE_REVISION")
  # The first precondition checks the exact 15-minute registration buckets.
  mkdir -m 0700 "$wire_dir"
  openssl rand -hex 32 > "$wire_dir/canary-seed"
  chown root:1000 "$wire_dir/canary-seed"; chmod 0440 "$wire_dir/canary-seed"
  settle
  [[ "$(admin psql -X -v ON_ERROR_STOP=1 -Atq -d life_prod -f - < deploy/production-edge-acceptance/check-buckets-before.sql)" = t ]]
  start=$SECONDS
  for addr in 172.29.43.11 172.29.43.12 fd42:43::11 fd42:43::12; do
    (( SECONDS-start < 900 )) && capacity 900 8 3
    local address_arg
    case "$addr" in 172.*) address_arg=--ip;; fd42:*) address_arg=--ip6;; *) return 2;; esac
    log="$wire_dir/client.log"
    # Exact private client bridge only. Mount the public certificate and synthetic
    # canary seed, never application proof, DB credentials, private TLS key or invites.
    docker create --pull never --name "$wire_client" --label "io.sirius-life.ci-wire=$LIFE_REVISION" \
      --network "$client_net" "$address_arg" "$addr" --read-only --cap-drop ALL --security-opt no-new-privileges \
      --user 1000:1000 --pids-limit 64 --memory 128m --memory-swap 128m --cpus .25 \
      --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m -e HOME=/tmp \
      -e LIFE_EDGE_CI_SYNTHETIC=1 -e LIFE_EDGE_CI_CLIENT="$addr" \
      --mount "type=bind,src=$CI_SOURCE/app/deploy/production-edge-acceptance/caddy-wire.mjs,dst=/life/caddy-wire.mjs,readonly" \
      --mount "type=bind,src=$LIFE_PROD_SECRET_DIR/certificate,dst=/run/life-caddy/certificate,readonly" \
      --mount "type=bind,src=$wire_dir/canary-seed,dst=/run/life-caddy/canary-seed,readonly" \
      --entrypoint node "sirius-life-production:$LIFE_REVISION" /life/caddy-wire.mjs >/dev/null
    wire_client_created=1
    docker start "$wire_client" >/dev/null
    docker inspect "$wire_client" > "$wire_dir/client-inspect.json"
    python3 - "$wire_dir/client-inspect.json" "$client_net" "$addr" <<'PY'
import json,ipaddress,sys
c,=json.load(open(sys.argv[1])); net,addr=sys.argv[2:]
h=c["HostConfig"]; cfg=c["Config"]; n=c["NetworkSettings"]["Networks"]
assert set(n)=={net}
field="IPAddress" if ipaddress.ip_address(addr).version==4 else "GlobalIPv6Address"
assert ipaddress.ip_address(n[net][field])==ipaddress.ip_address(addr)
assert h["ReadonlyRootfs"] and not h["Privileged"] and not h.get("PortBindings")
assert cfg["User"]=="1000:1000" and "ALL" in h["CapDrop"] and "no-new-privileges" in str(h["SecurityOpt"])
assert h["Memory"]==128*1048576 and h["MemorySwap"]==h["Memory"] and h["NanoCpus"]==250000000 and h["PidsLimit"]==64
assert c["State"]["Running"] and not c["State"]["OOMKilled"]
assert {m["Destination"] for m in c["Mounts"] if m["Type"]=="bind"}=={"/life/caddy-wire.mjs","/run/life-caddy/certificate","/run/life-caddy/canary-seed"}
assert all(not m["RW"] for m in c["Mounts"] if m["Type"]=="bind")
PY
    rm "$wire_dir/client-inspect.json"
    code=1
    if code=$(guarded timeout -k 5 150 docker wait "$wire_client"); then :; else code=1; fi
    docker logs "$wire_client" > "$log" 2>&1
    state=$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}' "$wire_client")
    [[ "$(docker inspect -f '{{.Image}}' "$wire_client")" = "$image_id" &&
       "$(docker image inspect -f '{{.Id}}' "sirius-life-production:$LIFE_REVISION")" = "$image_id" ]]
    # Fixed safe case diagnostics only; never raw client logs or payloads.
    grep -E '^QA wire case=[a-z0-9-]+ status=[0-9]{1,3} bytes=[0-9]{1,5} responses=[0-9]{1,3} truncated431=[01] cookie=[01] proof=[01] cors=[01] csp=[01] elapsed_ms=[0-9]{1,5}$' "$log" || :
    if [[ "$code" != 0 || "$state" != 'exited 0 false' ]] || ! grep -qx 'SYNTHETIC_CADDY_WIRE_PASS' "$log"; then
      grep -E '^Synthetic Caddy wire gate failed at [a-zA-Z0-9 _-]+$|^Synthetic Caddy wire error category=(timeout|incomplete-response|tls|other)$' "$log" >&2 || :
      echo 'Actual synthetic Caddy wire client failed' >&2
      return 1
    fi
    # The helper's success plus its exact source-IP binding and the later DB
    # bucket assertion establish distinguishable actual IPv4/IPv6 clients.
    echo "Synthetic Caddy wire client $addr PASS"
    docker rm "$wire_client" >/dev/null
    wire_client_created=0
    rm "$log"
  done
  (( SECONDS-start < 900 ))
  [[ "$(admin psql -X -v ON_ERROR_STOP=1 -Atq -d life_prod -f - < deploy/production-edge-acceptance/check-buckets.sql)" = t ]]
  echo 'Four distinct real IPv4/IPv6 registration IP buckets exactly one hit each; spoof bucket absent PASS'
  docker logs "$wire_caddy" > "$wire_dir/caddy.log" 2>&1
  docker logs "$(dc ps -q web)" > "$wire_dir/web.log" 2>&1
  docker logs "$(dc ps -q edge)" > "$wire_dir/edge.log" 2>&1
  python3 deploy/production-edge-acceptance/check-canaries.py "$wire_dir"
  rm "$wire_dir/"{caddy,web,edge}.log "$wire_dir/canary-seed"
  # The separate existing browser proof/invite log scanner still follows.
  echo 'Actual synthetic Caddy dual-stack raw ingress, rate-limit and log canary gate PASS'
}
