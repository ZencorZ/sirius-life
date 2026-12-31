#!/bin/bash
# Same-runner tested synthetic source images only; no VPS or deployment.
set -euo pipefail
umask 077
[[ "${GITHUB_ACTIONS:-}" = true && "${RUNNER_ENVIRONMENT:-}" = github-hosted &&
   "${GITHUB_REPOSITORY:-}" = ZencorZ/sirius-life && "${GITHUB_EVENT_NAME:-}" = push &&
   "${GITHUB_REF:-}" = refs/heads/release/production-preview-candidate &&
   "${GITHUB_WORKFLOW_REF:-}" = ZencorZ/sirius-life/.github/workflows/production-release-prep.yml@refs/heads/release/production-preview-candidate &&
   "${LIFE_REVISION:-}" = "${GITHUB_SHA:-}" && "$LIFE_REVISION" =~ ^[a-f0-9]{40}$ &&
   "${LIFE_RELEASE_PREP:-}" = 1 && "$COMBINED_SHA" =~ ^[a-f0-9]{40}$ && "$COMBINED_TREE" =~ ^[a-f0-9]{40}$ &&
   "$COMBINED_RUN" =~ ^[0-9]+$ && "$COMBINED_ATTEMPT" =~ ^[0-9]+$ && "$INCLUDE_QA_BROWSER" =~ ^[01]$ ]]
[[ -z "${DOCKER_HOST:-}" && "$(docker context inspect --format '{{.Endpoints.docker.Host}}')" = unix:///var/run/docker.sock ]]
[[ "$CI_SOURCE" = "$RUNNER_TEMP"/life-release-* && "$CI_OUTPUT" = "$RUNNER_TEMP"/life-release-output-* &&
   "$CI_PROOF" = "$RUNNER_TEMP"/life-release-proof-* && ! -e "$CI_OUTPUT" && -f "$CI_PROOF" && ! -L "$CI_PROOF" ]]
[[ "$(git -C "$CI_SOURCE" rev-parse HEAD)" = "$LIFE_REVISION" && "$(git -C "$CI_SOURCE" rev-parse HEAD^)" = "$PREVIOUS_RELEASE_SHA" &&
   "$(git -C "$CI_SOURCE" rev-parse "$PREVIOUS_RELEASE_SHA^{tree}")" = "$PREVIOUS_RELEASE_TREE" &&
   "$(git -C "$CI_SOURCE" rev-parse HEAD^^)" = "$COMBINED_SHA" &&
   "$(git -C "$CI_SOURCE" rev-parse "$COMBINED_SHA^{tree}")" = "$COMBINED_TREE" && -z "$(git -C "$CI_SOURCE" status --porcelain)" ]]
source_tree=$(git -C "$CI_SOURCE" rev-parse 'HEAD^{tree}')
app="sirius-life-production:$LIFE_REVISION"; edge="sirius-life-production-edge:$LIFE_REVISION"; browser="sirius-life-browser:$LIFE_REVISION"
for id in "$RELEASE_TESTED_APP_IMAGE_ID" "$RELEASE_TESTED_EDGE_IMAGE_ID" "$RELEASE_TESTED_BROWSER_IMAGE_ID" "$RELEASE_DATA_TESTED_APP_IMAGE_ID"; do [[ "$id" =~ ^sha256:[a-f0-9]{64}$ ]]; done
[[ "$RELEASE_TESTED_APP_IMAGE_ID" = "$RELEASE_DATA_TESTED_APP_IMAGE_ID" ]]
check_ids() {
  [[ "$(docker image inspect -f '{{.Id}} {{.Os}}/{{.Architecture}} {{.Config.User}}' "$app")" = "$RELEASE_TESTED_APP_IMAGE_ID linux/amd64 node" &&
     "$(docker image inspect -f '{{.Id}} {{.Os}}/{{.Architecture}} {{.Config.User}}' "$edge")" = "$RELEASE_TESTED_EDGE_IMAGE_ID linux/amd64 node" &&
     "$(docker image inspect -f '{{.Id}} {{.Os}}/{{.Architecture}} {{.Config.User}}' "$browser")" = "$RELEASE_TESTED_BROWSER_IMAGE_ID linux/amd64 node" ]]
}
check_ids
mkdir -m 0700 "$CI_OUTPUT"
# Retain the original admission/emergency thresholds while saving/validating.
disk=$(docker info -f '{{.DockerRootDir}}')
capacity() {
  awk -v min="$1" '/^MemAvailable:/ {ok=$2>=min*1024} END {exit !ok}' /proc/meminfo &&
    sudo df -Pk "$disk" | awk -v min="$2" 'NR==2 {ok=$4>=min*1048576} END {exit !ok}' &&
    df -Pk "$CI_OUTPUT" | awk -v min="$2" 'NR==2 {ok=$4>=min*1048576} END {exit !ok}' &&
    awk -v max="$3" '$1<max {ok=1} END {exit !ok}' /proc/loadavg
}
settle() {
  for i in {0..60}; do
    awk '/^MemAvailable:/ {ok=$2>=2560000} END {exit !ok}' /proc/meminfo
    sudo df -Pk "$disk" | awk 'NR==2 {ok=$4>=15728640} END {exit !ok}'
    df -Pk "$CI_OUTPUT" | awk 'NR==2 {ok=$4>=15728640} END {exit !ok}'
    if capacity 2500 15 1.2; then return; fi
    (( i < 60 )) || return 1
    sleep 5
  done
}
guarded() {
  "$@" & local pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if ! capacity 900 8 3; then kill "$pid" 2>/dev/null || :; wait "$pid" 2>/dev/null || :; echo 'Release packaging emergency capacity stop'; return 1; fi
    sleep 2
  done
  wait "$pid" || return "$?"
  capacity 900 8 3
}
write_archive() {
  local output="$1"; shift
  docker image save "$@" | gzip -n -1 > "$output"
  gzip -t "$output"
}
write_metadata() {
  local dir="$1" kind="$2"; shift 2
  # Only public run proof and image metadata are copied; no test logs or secret dirs.
  cp -- "$CI_PROOF" "$dir/COMBINED_RUN.json"
  printf 'kind=%s\nsource_revision=%s\nsource_tree=%s\nreviewed_combined_revision=%s\nreviewed_combined_tree=%s\nreviewed_combined_run=%s\nreviewed_combined_attempt=%s\nexport_workflow_run=%s\nexport_workflow_attempt=%s\nplatform=linux/amd64\nqa=prior-combined-pass-and-current-production-shape-plus-same-image-data-synthetic-only\n' \
    "$kind" "$LIFE_REVISION" "$source_tree" "$COMBINED_SHA" "$COMBINED_TREE" "$COMBINED_RUN" "$COMBINED_ATTEMPT" "$GITHUB_RUN_ID" "$GITHUB_RUN_ATTEMPT" > "$dir/MANIFEST.txt"
  for item in "$@"; do printf 'image=%s\n' "$item" >> "$dir/MANIFEST.txt"; done
  (cd "$dir" && sha256sum life-images.tar.gz LAYERS.json MANIFEST.txt COMBINED_RUN.json > SHA256SUMS && sha256sum -c SHA256SUMS >/dev/null)
}
compare_live_layers() {
  local dir="$1"; shift
  local name
  for name in "$@"; do
    docker image inspect -f '{{json .RootFS.Layers}}' "$name" | python3 -c 'import json,sys; live=json.load(sys.stdin); expected=json.load(open(sys.argv[1]))["images"][sys.argv[2]]["layers"]; assert live==[layer["diff_id"] for layer in expected]' "$dir/LAYERS.json" "$name"
  done
}
settle
prod="$CI_OUTPUT/production"; mkdir -m 0700 "$prod"
guarded write_archive "$prod/life-images.tar.gz" "$app" "$edge"
guarded python3 "$CI_SOURCE/app/deploy/production-release/verify-archive.py" "$prod/life-images.tar.gz" --kind production --image "$app=$RELEASE_TESTED_APP_IMAGE_ID" --image "$edge=$RELEASE_TESTED_EDGE_IMAGE_ID" > "$prod/LAYERS.json"
compare_live_layers "$prod" "$app" "$edge"
write_metadata "$prod" production "$app=$RELEASE_TESTED_APP_IMAGE_ID" "$edge=$RELEASE_TESTED_EDGE_IMAGE_ID"
if [[ "$INCLUDE_QA_BROWSER" = 1 ]]; then
  settle
  qa="$CI_OUTPUT/qa-browser"; mkdir -m 0700 "$qa"
  guarded write_archive "$qa/life-images.tar.gz" "$browser"
  guarded python3 "$CI_SOURCE/app/deploy/production-release/verify-archive.py" "$qa/life-images.tar.gz" --kind qa-browser --image "$browser=$RELEASE_TESTED_BROWSER_IMAGE_ID" > "$qa/LAYERS.json"
  compare_live_layers "$qa" "$browser"
  write_metadata "$qa" qa-browser "$browser=$RELEASE_TESTED_BROWSER_IMAGE_ID"
fi
# Validate actual Docker loader behavior on this disposable runner. We do
# not claim this is an independent clean target: layers may remain cached.
# Only remove exact workflow-owned tags, no force/prune or other resources.
check_ids
owned=( "$app" "$edge" )
if [[ "$INCLUDE_QA_BROWSER" = 1 ]]; then owned+=( "$browser" ); fi
exact_single_tag() {
  local name="$1"
  docker image inspect -f '{{json .RepoTags}}' "$name" |
    python3 -c 'import json,sys; assert json.load(sys.stdin)==[sys.argv[1]]' "$name"
}
list_tags() {
  docker image ls --format '{{.Repository}}:{{.Tag}}' | awk '$0 !~ /<none>/' | LC_ALL=C sort -u
}
# No live synthetic runtime/data containers may be associated with these images.
# Capture observer status before checking empty output.
for name in "${owned[@]}"; do
  exact_single_tag "$name"
  users=$(docker ps -aq --filter "ancestor=$name")
  [[ -z "$users" ]]
done
before_tags=$(list_tags)
for name in "${owned[@]}"; do
  case "$name" in
    "$app") expected="$RELEASE_TESTED_APP_IMAGE_ID" ;;
    "$edge") expected="$RELEASE_TESTED_EDGE_IMAGE_ID" ;;
    "$browser") expected="$RELEASE_TESTED_BROWSER_IMAGE_ID" ;;
    *) exit 1 ;;
  esac
  [[ "$(docker image inspect -f '{{.Id}}' "$name")" = "$expected" ]]
  exact_single_tag "$name"
  docker image rm --no-prune "$name" >/dev/null
done
after_remove=$(list_tags)
expected_after=$(printf '%s\n' "$before_tags" | python3 -c 'import sys; owned=set(sys.argv[1:]); tags=set(sys.stdin.read().splitlines()); assert owned<=tags; print("\n".join(sorted(tags-owned)))' "${owned[@]}")
[[ "$after_remove" = "$expected_after" ]]
for name in "${owned[@]}"; do
  if docker image inspect "$name" >/dev/null 2>&1; then echo 'Release tag still present before load'; exit 1; fi
done
settle
guarded timeout -k 10 180 docker image load --input "$prod/life-images.tar.gz" >/dev/null
if [[ "$INCLUDE_QA_BROWSER" = 1 ]]; then
  settle
  guarded timeout -k 10 180 docker image load --input "$qa/life-images.tar.gz" >/dev/null
fi
[[ "$(list_tags)" = "$before_tags" ]]
check_ids
for name in "${owned[@]}"; do
  exact_single_tag "$name"
  case "$name" in
    "$app") entry='["node","runtime.mjs"]' ;;
    "$edge") entry='["node","production-edge.mjs"]' ;;
    "$browser") entry='["node","deploy/browser.mjs"]' ;;
    *) exit 1 ;;
  esac
  [[ "$(docker image inspect -f '{{json .Config.Entrypoint}}' "$name")" = "$entry" ]]
done
compare_live_layers "$prod" "$app" "$edge"
if [[ "$INCLUDE_QA_BROWSER" = 1 ]]; then compare_live_layers "$qa" "$browser"; fi
# Verify archive bytes remain unchanged after Docker consumes them.
(cd "$prod" && sha256sum -c SHA256SUMS >/dev/null)
if [[ "$INCLUDE_QA_BROWSER" = 1 ]]; then (cd "$qa" && sha256sum -c SHA256SUMS >/dev/null); fi
echo 'DOCKER_LOAD_ROUNDTRIP_EXACT_IDS_PASS (same disposable runner; not independent target)'
capacity 900 8 3
[[ -z "$(git -C "$CI_SOURCE" status --porcelain)" ]]
cat "$prod/MANIFEST.txt" "$prod/SHA256SUMS" >> "$GITHUB_STEP_SUMMARY"
if [[ "$INCLUDE_QA_BROWSER" = 1 ]]; then cat "$qa/MANIFEST.txt" "$qa/SHA256SUMS" >> "$GITHUB_STEP_SUMMARY"; fi
echo 'SAME_TESTED_IMAGE_ARCHIVES_VERIFIED (synthetic release preparation only, no deployment)'
