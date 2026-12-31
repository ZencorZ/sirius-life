#!/bin/sh
set -eu
cd "$(dirname "$0")"
: "${FINANCE_APP_ID:?full container ID required}" "${FINANCE_DB_ID:?full container ID required}"
[ "$FINANCE_APP_ID" != "$FINANCE_DB_ID" ] || exit 2
health() {
  for id in "$FINANCE_APP_ID" "$FINANCE_DB_ID"; do
    echo "$id" | grep -Eq '^[a-f0-9]{64}$' || return 1
    state=$(timeout 5 docker inspect -f '{{.State.Health.Status}} {{.RestartCount}} {{.State.StartedAt}}' "$id") || return 1
    case "$state" in healthy\ *) printf '%s\n' "$state";; *) return 1;; esac
  done
}
[ -z "${DOCKER_HOST:-}" ] && [ "$(docker context inspect --format '{{.Endpoints.docker.Host}}')" = unix:///var/run/docker.sock ] || exit 2
sh stage.sh config
baseline=$(health)
disk=$(docker info -f '{{.DockerRootDir}}')
capacity() {
  awk -v min="$1" '/^MemAvailable:/ {ok=$2>=min*1024} END {exit !ok}' /proc/meminfo &&
  df -Pk "$disk" | awk -v min="$2" 'NR==2 {ok=$4>=min*1048576} END {exit !ok}' &&
  awk -v max="$3" '$1<max {ok=1} END {exit !ok}' /proc/loadavg &&
  current=$(health) && [ "$current" = "$baseline" ]
}
capacity 2500 15 1.2
builder=life-stage-bounded
case "${1:-}" in
  build)
    [ "$(git rev-parse HEAD)" = "$LIFE_REVISION" ] && [ -z "$(git status --porcelain)" ] || exit 2
    docker buildx create --driver docker-container --name "$builder" \
      --driver-opt memory=1280m,memory-swap=1280m,cpu-period=100000,cpu-quota=75000,restart-policy=no
    trap 'docker buildx rm "$builder" || exit 1' EXIT
    work() {
      docker buildx inspect --bootstrap "$builder" >/dev/null || return 1
      [ "$(docker inspect -f '{{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{.HostConfig.CpuQuota}} {{.HostConfig.CpuPeriod}}' buildx_buildkit_life-stage-bounded0)" = '1342177280 1342177280 75000 100000' ] || return 1
      for target in staging browser; do
        docker buildx build --builder "$builder" --pull --load -f Dockerfile --target "$target" -t "sirius-life-$target:$LIFE_REVISION" .. || return 1
      done
    }
    ;;
  verify)
    trap 'sh stage.sh stop || exit 1' EXIT
    work() { exec timeout -k 10 480 sh stage.sh verify; } ;;
  *) exit 2 ;;
esac
work &
pid=$!
abort() {
  trap - INT TERM HUP
  kill "$pid" 2>/dev/null || :
  wait "$pid" 2>/dev/null || :
  exit 1
}
mode=$1
trap 'abort "$mode"' INT TERM HUP
while kill -0 "$pid" 2>/dev/null; do
  capacity 900 8 3 || abort "$mode"
  sleep 2
done
wait "$pid"
capacity 900 8 3
echo "Guard PASS"
