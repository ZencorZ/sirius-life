"""Actual synthetic database only, invoked by guarded hosted harness."""
import os
import pathlib
import subprocess
import sys
import time
from backup import Database, require

cid, marker, scratch = sys.argv[1:]
db = Database(cid, marker)
work = pathlib.Path(scratch)
require(db.sql("SELECT current_setting('application_name')") == db.session, "native application_name mismatch")
require(db.sql("""SELECT string_agg(name || '=' || setting, ',' ORDER BY name)
    FROM pg_settings WHERE name IN ('statement_timeout','lock_timeout','idle_in_transaction_session_timeout','transaction_timeout')""") ==
    "idle_in_transaction_session_timeout=225000,lock_timeout=15000,statement_timeout=220000,transaction_timeout=230000",
    "native PostgreSQL deadlines mismatch")
# Test actual short native deadlines without altering runtime source or the
# production values asserted above. A host timeout is only a fail-safe; it
# must never be treated as passing either native expiration.
where = f"application_name='{db.session}' AND usename=current_user AND pid<>pg_backend_pid()"
statement = db.psql("-c", "SELECT pg_sleep(30)")
old = "-c statement_timeout=220s"
matches = [i for i, arg in enumerate(statement) if old in arg]
require(len(matches) == 1 and statement[matches[0]].count(old) == 1, "native statement timeout routing changed")
statement[matches[0]] = statement[matches[0]].replace(old, "-c statement_timeout=800ms")
started = time.monotonic()
expired = subprocess.run(statement, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=12, check=False)
elapsed = time.monotonic() - started
require(expired.returncode != 0 and not expired.stdout and
        b"canceling statement due to statement timeout" in expired.stderr and
        0.6 <= elapsed < 8, "actual PostgreSQL statement deadline not proven")
require(db.sql("SELECT count(*) FROM pg_stat_activity WHERE " + where) == "0", "statement timeout backend remains")
db.verify_sessions_ended()

# Execute the same exact in-container command wrapper, replacing ONLY its
# synthetic wall-time argument. Record the actual child PID before exec and
# independently prove it is gone after GNU timeout's exit 124.
pidfile = "/tmp/life-native-timeout-" + os.urandom(16).hex()
wall = db.command("sh", "-ec", 'umask 077; set -C; printf "%s\n" "$$" > "$1"; exec sleep 30', "sh", pidfile)
require(wall.count("240s") == 1, "native container timeout routing changed")
wall[wall.index("240s")] = "2s"
try:
    started = time.monotonic()
    expired = subprocess.run(wall, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=12, check=False)
    elapsed = time.monotonic() - started
    require(expired.returncode == 124 and not expired.stdout and 1.5 <= elapsed < 9,
            "actual in-container timeout not proven")
    checked = subprocess.run(db.command("sh", "-ec",
        'test -f "$1"; p=$(cat "$1"); case "$p" in ""|*[!0-9]*) exit 2;; esac; test ! -e "/proc/$p"',
        "sh", pidfile), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=12, check=False)
    require(checked.returncode == 0, "native timeout child still exists or PID proof missing")
    require(db.sql("SELECT count(*) FROM pg_stat_activity WHERE " + where) == "0", "native timeout session remains")
    db.verify_sessions_ended()
finally:
    cleanup = subprocess.run(db.command("rm", "-f", "--", pidfile), stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, timeout=12, check=False)
    require(cleanup.returncode == 0, "native timeout marker cleanup failed")

with db.snapshot() as snap:
    before = db.fingerprint(snap, work)
    # A separate native transaction commits while exported snapshot is alive.
    db.sql("UPDATE settings_fixture SET settings=settings || '{\"snapshot_probe\":true}'::jsonb")
    require(db.fingerprint(snap, work) == before, "exported snapshot changed")
require(db.fingerprint(work=work) != before, "committed change invisible")
# Explicit appname tagging and actual cleanup of one abandoned same-role backend.
proc = subprocess.Popen(db.psql("-c", "SELECT pg_sleep(30)"), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    where = f"application_name='{db.session}' AND usename=current_user AND pid<>pg_backend_pid()"
    for _ in range(50):
        if db.sql("SELECT count(*) FROM pg_stat_activity WHERE " + where) == "1":
            break
        time.sleep(0.1)
    else:
        raise ValueError("actual orphan backend not visible")
    try:
        db.verify_sessions_ended()
    except ValueError as exc:
        require(str(exc) == "abandoned backup backend terminated; operation failed", "unexpected cleanup failure")
    else:
        raise ValueError("abandoned backend unexpectedly accepted")
    require(db.sql("SELECT count(*) FROM pg_stat_activity WHERE " + where) == "0", "abandoned backend remains")
    require(proc.wait(timeout=10) != 0, "terminated backend client unexpectedly succeeded")
finally:
    if proc.poll() is None:
        proc.kill()
        proc.wait()
