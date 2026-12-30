# Sourced from stage.sh with staging profile only.
verify() {
  dir=$LIFE_SECRET_DIR/delivery
  [ "$(stat -c %u:%a "$dir")" = 1000:700 ]
  run=$(openssl rand -hex 8)
  temp=$(mktemp -d "$LIFE_SECRET_DIR/qa.XXXXXXXX")
  trap 'rm -f "$temp/input" "$temp/status"' EXIT
  for suffix in a b; do
    login=qa_${run}_$suffix
    printf '%s\n' "$login" | dc run --rm -T delivery admin invite
    [ "$(stat -c %u:%a "$dir/invite.secret")" = 1000:600 ]
    [ ! -L "$dir/invite.secret" ]
    printf '%s\n' "$login" >> "$temp/input"
    cat "$dir/invite.secret" >> "$temp/input"
    printf '\n' >> "$temp/input"
    rm "$dir/invite.secret"
  done
  dc run --rm --no-deps -T browser < "$temp/input" > "$temp/status" &
  runner=$!
  limit=$(($(date +%s)+120))
  until grep -qx TERM_READY "$temp/status"; do
    kill -0 "$runner" && [ "$(date +%s)" -lt "$limit" ] || return 1
    sleep 1
  done
  id=$(dc ps -q web)
  dc stop -t 15 web
  [ "$(docker inspect -f '{{.State.ExitCode}} {{.State.OOMKilled}}' "$id")" = "0 false" ]
  docker logs --tail 1 "$id" 2>&1 | grep -qx Stopped
  sleep 2
  dc start web
  wait "$runner"
  grep -qx BROWSER_PASS "$temp/status"
  dc exec -T proxy node probe.mjs smoke
  dump=$temp/test.dump
  sh stage.sh backup "$dump"
  db=life_restore_$run
  sh stage.sh restore "$dump" "$db"
  for database in life_stage "$db"; do
    [ "$(owner psql -XAtq -d "$database" -c "SELECT count(*) FROM tasks t JOIN users u ON u.id=t.owner_id WHERE u.login='qa_${run}_a' AND t.title=u.login AND t.version=1")" = 1 ]
  done
  [ "$(admin psql -XAtq -d life_stage -c "SELECT NOT has_database_privilege('life_app','$db','CONNECT') AND NOT has_table_privilege('life_issuer','tasks','SELECT') AND NOT has_column_privilege('life_issuer','users','password_hash','SELECT')")" = t ]
  echo "Browser, TERM, replay, restore and ACL PASS. Synthetic dump in $temp, database $db"
}
