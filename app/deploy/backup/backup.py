#!/usr/bin/env python3
"""Operator-only native PG18.7 public-schema backups. No VPS automation."""
import argparse
import contextlib
import hashlib
import json
import os
import pathlib
import re
import resource
import select
import stat
import subprocess
import sys
import tarfile
import tempfile
import time

ID = re.compile(r"[a-f0-9]{64}\Z")
MARKER = re.compile(r"[a-f0-9]{32}\Z")
NAME = re.compile(r"[a-z_][a-z0-9_]{0,62}\Z")
RECIPIENT = re.compile(r"age1[023456789acdefghjklmnpqrstuvwxyz]{58}\Z")
SNAPSHOT = re.compile(r"[0-9A-Fa-f-]{10,100}\Z")
MAX = 1024**3
ROLE = "life_prod_migrator"
PG = "life_prod"
DB_IMAGE = "postgres:18.7-bookworm@sha256:d010eedf02d9fddccef1645e12d6ea4154b2b412606e130bc2149740613fcbc0"
SCHEMA = "SCHEMA - public pg_database_owner"
COMMENT = "COMMENT - SCHEMA public pg_database_owner"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def execute(cmd, *, data=None, stdin=None, stdout=subprocess.PIPE, timeout=300, pass_fds=()):
    def file_limit():
        resource.setrlimit(resource.RLIMIT_FSIZE, (MAX + 2*1024*1024, MAX + 2*1024*1024))
    result = subprocess.run(cmd, input=data, stdin=stdin, stdout=stdout, stderr=subprocess.DEVNULL,
                            timeout=timeout, check=False, preexec_fn=file_limit, pass_fds=pass_fds)
    require(result.returncode == 0, "native command failed")
    return result.stdout


def local_docker():
    require(not os.environ.get("DOCKER_HOST") and not os.environ.get("DOCKER_CONTEXT"),
            "explicit Docker overrides forbidden")
    context = execute(["docker", "context", "show"]).decode().strip()
    require(context == "default", "local default Docker context required")
    info = json.loads(execute(["docker", "context", "inspect", "default"]))[0]
    require(info["Endpoints"]["docker"]["Host"] == "unix:///var/run/docker.sock",
            "local Docker Unix socket required")


def private(path, directory=False):
    p = pathlib.Path(path)
    require(p.is_absolute() and p.resolve() == p, "canonical absolute private path required")
    s = p.lstat()
    require(s.st_uid == os.getuid() and stat.S_IMODE(s.st_mode) == (0o700 if directory else 0o600)
            and (stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode)),
            "private path permissions")
    return p


@contextlib.contextmanager
def private_open(path):
    p = private(path)
    private(p.parent, True)
    fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        s = os.fstat(fd)
        require(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid() and stat.S_IMODE(s.st_mode) == 0o600,
                "private input changed")
        with os.fdopen(fd, "rb", closefd=False) as f:
            yield f
    finally:
        os.close(fd)


def write(path, data):
    with open(path, "xb") as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())


def digest(path):
    h = hashlib.sha256()
    size = 0
    with open(path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            size += len(chunk)
            require(size <= MAX, "backup size limit")
            h.update(chunk)
    return {"size": size, "sha256": h.hexdigest()}


class Database:
    def __init__(self, cid, marker):
        require(ID.fullmatch(cid) and MARKER.fullmatch(marker), "explicit immutable container ID and marker required")
        self.cid, self.marker = cid, marker
        self.session = "life-backup-" + os.urandom(16).hex()
        info = json.loads(execute(["docker", "inspect", "--type", "container", cid]))[0]
        require(info["Id"] == cid and info["State"]["Running"] and
                info["Config"]["Image"] == DB_IMAGE and info["Config"]["User"] == "999:999"
                and not info["State"]["OOMKilled"] and info["State"].get("Health", {}).get("Status") == "healthy",
                "unexpected database container")
        image = json.loads(execute(["docker", "image", "inspect", DB_IMAGE]))[0]
        pinned = DB_IMAGE.split("@", 1)[1]
        repo_digests = {"postgres@" + pinned, "docker.io/library/postgres@" + pinned}
        require(info["Image"] == image["Id"] and bool(repo_digests.intersection(image["RepoDigests"]))
                and image["Os"] == "linux" and image["Architecture"] == "amd64", "database image identity mismatch")
        require(not info["HostConfig"]["Privileged"] and not info["HostConfig"]["PortBindings"]
                and info["HostConfig"]["NetworkMode"] not in ("host", "none"), "unsafe database container")
        networks = info["NetworkSettings"]["Networks"]
        require(len(networks) == 1, "database network must be isolated")
        self.net = next(iter(networks.values()))["NetworkID"]
        network = json.loads(execute(["docker", "network", "inspect", self.net]))[0]
        require(network["Internal"] and network["Driver"] == "bridge", "private database network required")
        self.peers = set(network["Containers"])
        volumes = [m for m in info["Mounts"] if m["Destination"] == "/var/lib/postgresql"]
        require(len(volumes) == 1 and volumes[0]["Type"] == "volume", "dedicated database volume required")
        self.volume = volumes[0]["Name"]
        require(self.sql("SELECT deployment_id FROM life_identity.cluster") == marker, "cluster marker mismatch")
        require(self.sql("SELECT current_database() || ':' || current_user || ':' || current_setting('server_version_num')") ==
                "life_prod:life_prod_migrator:180007", "unexpected native PostgreSQL or role")
        require(self.sql("""SELECT pg_get_userbyid(nspowner) || ':' || coalesce(obj_description(oid,'pg_namespace'),'')
            FROM pg_namespace WHERE nspname='public'""") == "pg_database_owner:standard public schema",
                "public schema owner/comment mismatch")
        require(self.sql("""SELECT NOT has_database_privilege(current_user,current_database(),'CREATE')
           AND has_schema_privilege(current_user,'public','CREATE')
           AND NOT has_table_privilege(current_user,'life_identity.cluster','INSERT,UPDATE,DELETE,TRUNCATE')
           AND NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND
                (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolcanlogin))
           AND NOT EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=current_user)
           AND NOT EXISTS(SELECT 1 FROM pg_database WHERE datname<>current_database() AND datallowconn
                AND has_database_privilege(current_user,datname,'CONNECT'))""") == "t",
                "role privileges mismatch")

    def command(self, *args, snapshot_session=False):
        # The timeout runs inside the database container, not solely on the host's
        # docker client. PostgreSQL server deadlines precede its termination.
        wall, transaction, idle = ("1800s", "1770s", "270s") if snapshot_session else ("240s", "230s", "225s")
        options = f"-c statement_timeout=220s -c lock_timeout=15s -c idle_in_transaction_session_timeout={idle} -c transaction_timeout={transaction}"
        return ["docker", "exec", "-i", self.cid, "sh", "-ec",
                'export PGPASSWORD="$(cat /run/secrets/migrator)" PGOPTIONS="$1" PGAPPNAME="$2"; shift 2; exec timeout -k 5s "$@"',
                "sh", options, self.session, wall, *args]

    def psql(self, *args, snapshot_session=False):
        return self.command("psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
                            "-h", "127.0.0.1", "-U", ROLE, "-d", PG, *args, snapshot_session=snapshot_session)

    def verify_sessions_ended(self):
        # Same role and unpredictable tool-specific application_name only.
        where = f"application_name='{self.session}' AND usename=current_user AND pid<>pg_backend_pid()"
        if self.sql("SELECT count(*) FROM pg_stat_activity WHERE " + where) != "0":
            # Never terminate another tool or app connection. This is only this
            # process's abandoned session, and target remains isolated regardless.
            self.sql("SELECT pg_terminate_backend(pid,5000) FROM pg_stat_activity WHERE " + where)
            require(self.sql("SELECT count(*) FROM pg_stat_activity WHERE " + where) == "0",
                    "abandoned backup backend could not be proven closed")
            raise ValueError("abandoned backup backend terminated; operation failed")

    def sql(self, query):
        return execute(self.psql("-c", query)).decode().strip()

    @contextlib.contextmanager
    def snapshot(self):
        p = subprocess.Popen(self.psql(snapshot_session=True), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        try:
            p.stdin.write(b"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT pg_export_snapshot();\n")
            p.stdin.flush()
            require(bool(select.select([p.stdout], [], [], 30)[0]), "snapshot timeout")
            snapshot = p.stdout.readline().decode().strip()
            require(SNAPSHOT.fullmatch(snapshot), "snapshot unavailable")
            yield snapshot
        finally:
            # Disconnect rolls back the read-only transaction and releases the snapshot.
            try:
                p.stdin.close()
            except BrokenPipeError:
                pass
            try:
                p.wait(timeout=10)
            except subprocess.TimeoutExpired:
                p.kill()
                p.wait()
            self.verify_sessions_ended()
            require(p.returncode == 0, "snapshot session did not finish normally")

    def fingerprint(self, snapshot=None, work=None):
        def query(sql):
            if snapshot:
                sql = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET TRANSACTION SNAPSHOT '" + snapshot + "'; " + sql + "; COMMIT;"
            return self.psql("-c", sql)
        # Ordinary migration-owned tables/indexes only. Future unsupported object types
        # (sequences, foreign tables, views, partitions etc.) must gain explicit support.
        check = execute(query("""SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
           WHERE n.nspname='public' AND (c.relkind NOT IN ('r','i') OR c.relowner <> (SELECT oid FROM pg_roles WHERE rolname=current_user))""")).decode().strip()
        require(check == "0", "unsupported public relations")
        tables = execute(query("""SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
             WHERE n.nspname='public' AND c.relkind='r' ORDER BY c.relname COLLATE "C" """)).decode().splitlines()
        require(len(tables) <= 128 and all(NAME.fullmatch(t) for t in tables), "unsupported table inventory")
        result = {}
        for table in tables:
            # COPY text escapes record delimiters, ordered JSON is canonical within the
            # same pinned PG version. Hash streamed without exposing any row contents.
            sql = f"""SET TIME ZONE 'UTC'; SET DATESTYLE='ISO,YMD'; COPY (SELECT to_jsonb(t)::text FROM public."{table}" t ORDER BY to_jsonb(t)::text COLLATE "C") TO STDOUT"""
            h = hashlib.sha256()
            count = 0
            with tempfile.TemporaryFile(dir=work) as temp:
                execute(query(sql), stdout=temp)
                temp.seek(0)
                while chunk := temp.read(1024*1024):
                    h.update(chunk)
                    count += chunk.count(b"\n")
            result[table] = {"rows": count, "sha256": h.hexdigest()}
        return result

    def dump(self, snapshot, path):
        with open(path, "xb") as f:
            execute(self.command("pg_dump", "-h", "127.0.0.1", "-U", ROLE, "-d", PG,
                                 "-Fc", "-n", "public", "--no-owner", "--no-acl", "--snapshot", snapshot), stdout=f)

    def list(self, dump):
        with open(dump, "rb") as f:
            return execute(self.command("pg_restore", "--list"), stdin=f)

    def empty_recovery(self, work):
        require(self.fingerprint(work=work) == {}, "destination public schema not empty")
        require(self.sql("""SELECT NOT EXISTS(SELECT 1 FROM pg_namespace
            WHERE nspname NOT IN ('pg_catalog','information_schema','pg_toast','public','life_identity')
              AND nspname NOT LIKE 'pg_temp_%' AND nspname NOT LIKE 'pg_toast_temp_%')
            AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public')
            AND NOT EXISTS(SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public')""") == "t",
                "destination contains unexpected schema objects")

    def restore(self, dump, listing):
        # Feed TOC into a short-lived private file in DB container, then native
        # single transaction reads authenticated dump. Cleanup exact path only.
        name = execute(self.command("mktemp", "/tmp/life-restore-XXXXXXXXXXXX")).decode().strip()
        require(re.fullmatch(r"/tmp/life-restore-[A-Za-z0-9]{12}", name), "unexpected restore list path")
        try:
            execute(self.command("sh", "-ec", 'test -f "$1"; test ! -L "$1"; test "$(stat -c %a "$1")" = 600; cat > "$1"', "sh", name), data=listing)
            with open(dump, "rb") as f:
                execute(self.command("pg_restore", "-h", "127.0.0.1", "-U", ROLE, "-d", PG,
                                     "--use-list", name, "--exit-on-error", "--single-transaction",
                                     "--no-owner", "--no-acl"), stdin=f)
        finally:
            try:
                self.verify_sessions_ended()
            finally:
                execute(self.command("rm", "-f", "--", name))


def filter_toc(raw, tables):
    require(0 < len(raw) <= 512*1024 and raw.endswith(b"\n") and all(c == 10 or 32 <= c < 127 for c in raw),
            "invalid archive inventory")
    text = raw.decode("ascii")
    require(text.count("; Selected TOC Entries:\n") == 1, "archive inventory header")
    head, body = text.split("; Selected TOC Entries:\n")
    require(all((line.startswith(";") or not line) and not re.match(r"^;\s*[0-9]+;", line)
                for line in head.splitlines()), "unexpected active or prefiltered archive header")
    counts = re.findall(r"^; +TOC Entries: ([1-9][0-9]*)$", head, re.M)
    require(len(counts) == 1 and int(counts[0]) <= 4096, "invalid archive TOC count")
    for field, regex in (("dbname", "life_prod"), ("Format", "CUSTOM"),
                         ("Dumped from database version", r"18\.7(?: \([ -~]+\))?"),
                         ("Dumped by pg_dump version", r"18\.7(?: \([ -~]+\))?")):
        values = re.findall(r"^; +" + field + r": (.+)$", head, re.M)
        require(len(values) == 1 and re.fullmatch(regex, values[0]), "archive metadata mismatch")
    schema = comment = 0
    found = {"TABLE": set(), "TABLE DATA": set()}
    ids = set()
    objects = set()
    lines = []
    for line in body.splitlines(keepends=True):
        if line.startswith(";") or line == "\n":
            require(not re.match(r"^;\s*[0-9]+;", line), "pre-filtered archive inventory")
            lines.append(line)
            continue
        m = re.fullmatch(r"([1-9][0-9]*); ([0-9]+) ([0-9]+) (.+)\n", line)
        require(m and m[1] not in ids, "invalid archive entry")
        ids.add(m[1])
        catalog, oid, desc = int(m[2]), int(m[3]), m[4]
        if desc == SCHEMA:
            require(catalog == 2615 and oid == 2200 and schema == 0, "public schema metadata")
            schema += 1
            line = ";" + line
        elif desc == COMMENT:
            require(catalog == oid == 0 and comment == 0, "public schema comment")
            comment += 1
            line = ";" + line
        else:
            require(desc not in objects, "duplicate archive object")
            objects.add(desc)
            m = re.fullmatch(r"(TABLE DATA|TABLE|INDEX) public ([a-z_][a-z0-9_]{0,62}) life_prod_migrator", desc)
            if m:
                kind, name = m.groups()
                require(catalog == (0 if kind == "TABLE DATA" else 1259) and oid > 0, "archive object metadata")
                if kind in found:
                    require(name not in found[kind], "duplicate archive table")
                    found[kind].add(name)
            else:
                m = re.fullmatch(r"(FK CONSTRAINT|CHECK CONSTRAINT|CONSTRAINT|DEFAULT) public ([a-z_][a-z0-9_]{0,62}) ([a-z_][a-z0-9_]{0,62}) life_prod_migrator", desc)
                require(m and m[2] in tables and catalog == (2604 if m[1] == "DEFAULT" else 2606) and oid > 0,
                        "unsupported archive object")
        lines.append(line)
    require(schema == 1 and len(ids) <= int(counts[0]) and found["TABLE"] == found["TABLE DATA"] == set(tables), "archive table inventory mismatch")
    return (head + "; Selected TOC Entries:\n" + "".join(lines)).encode("ascii")


def validate_manifest(m):
    require(set(m) == {"format","created","source_marker","dump","tables"} and m["format"] == 1
            and MARKER.fullmatch(m["source_marker"]) and type(m["created"]) is int and m["created"] > 0,
            "invalid manifest")
    require(type(m["tables"]) is dict and 0 < len(m["tables"]) <= 128, "invalid manifest tables")
    for n, fingerprint in m["tables"].items():
        require(NAME.fullmatch(n) and set(fingerprint) == {"rows","sha256"} and
                type(fingerprint["rows"]) is int and fingerprint["rows"] >= 0 and ID.fullmatch(fingerprint["sha256"]),
                "invalid manifest table digest")
    require(set(m["dump"]) == {"size","sha256"} and type(m["dump"]["size"]) is int and
            0 < m["dump"]["size"] <= MAX and ID.fullmatch(m["dump"]["sha256"]), "invalid manifest dump")


def backup(db, directory, work, recipient):
    require(RECIPIENT.fullmatch(recipient), "explicit native age recipient required")
    dump = work / "dump.pg"
    created = int(time.time())
    with db.snapshot() as snap:
        tables = db.fingerprint(snap, work)
        require(tables and "schema_migrations" in tables, "missing migrated schema")
        db.dump(snap, dump)
    filter_toc(db.list(dump), tables)
    manifest = {"format":1,"created":created,"source_marker":db.marker,"dump":digest(dump),"tables":tables}
    validate_manifest(manifest)
    write(work / "manifest.json", json.dumps(manifest, sort_keys=True).encode())
    archive = work / "bundle.tar"
    with tarfile.open(archive, "x", format=tarfile.USTAR_FORMAT) as tar:
        for name in ("manifest.json", "dump.pg"):
            tar.add(work / name, arcname=name, recursive=False)
    # Encrypt into same destination filesystem, then atomic no-overwrite publication.
    with tempfile.TemporaryDirectory(prefix=".pending-", dir=directory) as pending:
        encrypted = pathlib.Path(pending) / "backup.age"
        execute(["age", "-r", recipient, "-o", str(encrypted), str(archive)])
        os.chmod(encrypted, 0o600)
        require(encrypted.stat().st_size > 0, "empty encrypted bundle")
        with encrypted.open("rb") as f:
            os.fsync(f.fileno())
        final = directory / (f"life-{created}-{os.urandom(8).hex()}.tar.age")
        os.link(encrypted, final)
        fd = os.open(directory, os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    h = hashlib.sha256()
    with final.open("rb") as f:
        while chunk := f.read(1024*1024):
            h.update(chunk)
    print("BACKUP_LOCAL_ENCRYPTED", final.name, h.hexdigest())


def recover(db, source, source_marker, identity, archive, expected_sha, work):
    # No decryption/restore into source, no shared DB volume/bridge and destination
    # must have no other network peer (including running app).
    require(db.marker != source_marker and db.peers == {db.cid}, "fresh isolated recovery cluster required")
    if source:
        require(db.cid != source.cid and db.volume != source.volume and db.net != source.net, "source and target overlap")
    require(ID.fullmatch(expected_sha), "trusted ciphertext SHA256 required")
    h = hashlib.sha256()
    size = 0
    verified = work / "verified.age"
    with private_open(archive) as f, verified.open("xb") as out:
        while chunk := f.read(1024*1024):
            size += len(chunk)
            require(size <= MAX + 2*1024*1024, "encrypted archive size limit")
            h.update(chunk)
            out.write(chunk)
    require(h.hexdigest() == expected_sha, "trusted ciphertext digest mismatch")
    db.empty_recovery(work)
    temp = work / "bundle.tar"
    with private_open(identity) as key:
        execute(["age", "-d", "-i", f"/proc/self/fd/{key.fileno()}", "-o", str(temp), str(verified)],
                pass_fds=(key.fileno(),))
    # Authentication completed before extraction or DB writes. Exact fixed filenames;
    # reject symlinks, extra entries, duplicate, traversal, sparse or special members.
    require(temp.stat().st_size <= MAX + 1024*1024, "archive size limit")
    with tarfile.open(temp, "r|") as tar:
        for name in ("manifest.json", "dump.pg"):
            m = tar.next()
            require(m is not None and m.name == name, "unexpected archive entries")
            require(m.isfile() and not m.issparse() and 0 < m.size <= (65536 if m.name == "manifest.json" else MAX),
                    "unsafe archive entry")
            with tar.extractfile(m) as src, open(work / m.name, "xb") as dst:
                while chunk := src.read(1024*1024):
                    dst.write(chunk)
        require(tar.next() is None, "unexpected archive entries")
    manifest = json.loads((work / "manifest.json").read_bytes())
    validate_manifest(manifest)
    require(manifest["source_marker"] == source_marker and digest(work / "dump.pg") == manifest["dump"],
            "backup manifest mismatch")
    listing = filter_toc(db.list(work / "dump.pg"), manifest["tables"])
    # Destination marker and emptiness checked again immediately before restore.
    fresh = Database(db.cid, db.marker)
    require(fresh.net == db.net and fresh.volume == db.volume and fresh.peers == {db.cid}, "recovery target changed")
    fresh.empty_recovery(work)
    db.restore(work / "dump.pg", listing)
    require(db.fingerprint(work=work) == manifest["tables"] and db.sql("SELECT deployment_id FROM life_identity.cluster") == db.marker,
            "restored data or marker mismatch; keep isolated")
    print("RESTORE_DATA_VERIFIED_ISOLATED; GRANTS_AND_RUNTIME_CHECK_REQUIRED")


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scratch", required=True, help="private path on encrypted storage or tmpfs")
    sub = parser.add_subparsers(dest="command", required=True)
    b = sub.add_parser("backup")
    b.add_argument("--source-id", required=True)
    b.add_argument("--source-marker", required=True)
    b.add_argument("--directory", required=True)
    b.add_argument("--recipient", required=True)
    r = sub.add_parser("restore-isolated")
    g = r.add_mutually_exclusive_group(required=True)
    g.add_argument("--source-id")
    g.add_argument("--source-destroyed", action="store_true")
    for name in ("source-marker","target-id","target-marker","identity","archive","expected-sha256"):
        r.add_argument("--" + name, required=True)
    a = parser.parse_args()
    scratch = private(a.scratch, True)
    local_docker()
    require(MARKER.fullmatch(a.source_marker), "source marker required")
    source = Database(a.source_id, a.source_marker) if a.source_id else None
    with tempfile.TemporaryDirectory(prefix="life-backup-", dir=scratch) as tmp:
        work = pathlib.Path(tmp)
        if a.command == "backup":
            backup(source, private(a.directory, True), work, a.recipient)
        else:
            recover(Database(a.target_id, a.target_marker), source, a.source_marker, private(a.identity),
                    private(a.archive), a.expected_sha256, work)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("BACKUP_OR_RESTORE_FAILED; inspect only privately; never enable recovery target", file=sys.stderr)
        sys.exit(1)
