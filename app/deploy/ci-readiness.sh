#!/bin/sh
# Hosted CI only: build and docker load can leave the one-minute load average
# elevated. Wait for the unchanged guard's admission thresholds; never retry
# the actual verification or lower a resource limit.
set -eu
: "${FINANCE_APP_ID:?full synthetic container ID required}" "${FINANCE_DB_ID:?full synthetic container ID required}"
[ "$FINANCE_APP_ID" != "$FINANCE_DB_ID" ] || exit 2
fail() { printf 'CI readiness: %s\n' "$1" >&2; exit 1; }
health() {
  for id in "$FINANCE_APP_ID" "$FINANCE_DB_ID"; do
    printf '%s\n' "$id" | grep -Eq '^[a-f0-9]{64}$' || return 1
    state=$(timeout 5 docker inspect -f '{{.State.Health.Status}} {{.RestartCount}} {{.State.StartedAt}}' "$id") || return 1
    case "$state" in healthy\ *) printf '%s\n' "$state";; *) return 1;; esac
  done
}
[ -z "${DOCKER_HOST:-}" ] && [ "$(docker context inspect --format '{{.Endpoints.docker.Host}}')" = unix:///var/run/docker.sock ] || fail 'local Docker context required'
baseline=$(health) || fail 'synthetic control health unavailable'
disk=$(docker info -f '{{.DockerRootDir}}') || fail 'Docker root unavailable'
attempt=0
while :; do
  # The guard independently checks exactly the same resource thresholds.
  mem_kib=$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)
  disk_kib=$(df -Pk "$disk" | awk 'NR==2 {print $4}')
  load=$(awk '{print $1}' /proc/loadavg)
  printf 'CI readiness: MemAvailable=%s KiB, Docker free=%s KiB, load1=%s\n' "$mem_kib" "$disk_kib" "$load"
  printf '%s\n' "$mem_kib" | grep -Eq '^[0-9]+$' && [ "$mem_kib" -ge 2560000 ] || fail 'available RAM below 2500 MiB'
  printf '%s\n' "$disk_kib" | grep -Eq '^[0-9]+$' && [ "$disk_kib" -ge 15728640 ] || fail 'Docker free space below 15 GiB'
  current=$(health) && [ "$current" = "$baseline" ] || fail 'synthetic control health or identity changed'
  if printf '%s\n' "$load" | awk 'NF==1 && /^[0-9]+([.][0-9]+)?$/ && $1<1.2 {ok=1} END {exit !ok}'; then
    echo 'CI readiness PASS'
    exit 0
  fi
  [ "$attempt" -lt 60 ] || fail 'load1 did not settle below 1.2 within 300 seconds'
  attempt=$((attempt + 1))
  sleep 5
done
