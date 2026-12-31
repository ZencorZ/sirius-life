#!/usr/bin/env python3
"""Exact synthetic PG18.7 public-schema custom-archive list, NOT a general restore tool.

Caller must verify precreated public schema owner/comment/least privileges on source
and destination, an empty destination, and archive digest. Only redundant schema
creation (and its already-equal standard COMMENT if present) is commented out.
All data, table, index and constraint records remain byte-for-byte, in original order.
"""
import re
import sys

TABLES = {
    "auth_audit", "auth_limits", "auth_tokens", "completions", "inbox_items",
    "journal_entries", "journal_moods", "journal_proposals", "mcp_audit",
    "mcp_grants", "mcp_proposals", "receipts", "schema_migrations", "sessions",
    "task_occurrence_states", "task_series", "tasks", "users",
}
INDEXES = {"auth_limit_expiry", "inbox_queue", "journal_days", "live_invitation", "sessions_owner"}
IDENT = r"[a-z_][a-z0-9_]{0,62}"
ENTRY = re.compile(r"([1-9][0-9]*); ([0-9]+) ([0-9]+) (.+)")
OBJECT = re.compile(r"(TABLE DATA|TABLE|INDEX) public ("+IDENT+r") life_prod_migrator")
CONSTRAINT = re.compile(r"(FK CONSTRAINT|CHECK CONSTRAINT|CONSTRAINT|DEFAULT) public ("+IDENT+r") ("+IDENT+r") life_prod_migrator")
CATALOG = {"TABLE": 1259, "TABLE DATA": 0, "INDEX": 1259, "CONSTRAINT": 2606, "FK CONSTRAINT": 2606, "CHECK CONSTRAINT": 2606, "DEFAULT": 2604}

def require(ok, reason):
    if not ok:
        raise ValueError(reason)

def filter_toc(raw):
    require(0 < len(raw) <= 128*1024 and raw.endswith(b"\n"), "archive list size/termination")
    require(all(c == 10 or 32 <= c < 127 for c in raw), "non-ASCII/control character in archive list")
    text = raw.decode("ascii")
    lines = text.splitlines(keepends=True)
    require(text.count("; Selected TOC Entries:\n") == 1, "archive list selection header")
    head, _ = text.split("; Selected TOC Entries:\n", 1)
    # Exact singleton source database/format and both pinned native binary versions.
    def field(name):
        values = re.findall(r"^;[ ]+"+re.escape(name)+r": (.+)$", head, re.M)
        require(len(values) == 1, "missing or duplicate archive header field")
        return values[0]
    require(field("dbname") == "life_prod", "unexpected source database")
    require(field("Format") == "CUSTOM", "unexpected archive format")
    for name in ("Dumped from database version", "Dumped by pg_dump version"):
        require(re.fullmatch(r"18\.7(?: \([ -~]+\))?", field(name)), "unexpected archive version")
    count = field("TOC Entries")
    require(re.fullmatch(r"[1-9][0-9]*", count) and int(count) <= 512, "unexpected archive TOC count")
    ids = set()
    objects = {"TABLE": set(), "TABLE DATA": set(), "INDEX": set()}
    constraints = set()
    schema_count = comment_count = 0
    selected = False
    output = []
    for line in lines:
        if line == "; Selected TOC Entries:\n":
            selected = True
        if line.startswith(";") or line == "\n":
            require(not re.match(r"^;\s*[0-9]+;", line), "archive list contains pre-commented entry")
            output.append(line)
            continue
        require(selected, "entry before selection header")
        m = ENTRY.fullmatch(line.rstrip("\n"))
        require(m is not None, "malformed selected archive entry")
        identifier, catalog, oid, desc = m.groups()
        identifier, catalog, oid = int(identifier), int(catalog), int(oid)
        require(identifier not in ids, "duplicate archive entry ID")
        ids.add(identifier)
        if desc == "SCHEMA - public pg_database_owner":
            require(catalog == 2615 and oid == 2200 and schema_count == 0, "unexpected/duplicate public schema metadata")
            schema_count += 1
            output.append(";"+line)
            continue
        if desc == "COMMENT - SCHEMA public pg_database_owner":
            require(catalog == oid == 0 and comment_count == 0, "unexpected/duplicate public schema comment")
            comment_count += 1
            output.append(";"+line)
            continue
        m = OBJECT.fullmatch(desc)
        if m:
            kind, name = m.groups()
            require(catalog == CATALOG[kind] and oid > 0, "unexpected object catalog metadata")
            require(name in (INDEXES if kind == "INDEX" else TABLES) and name not in objects[kind], "unexpected/duplicate archive object")
            objects[kind].add(name)
        else:
            m = CONSTRAINT.fullmatch(desc)
            require(m is not None, "unexpected archive entry type, namespace or owner")
            kind, table, name = m.groups()
            require(catalog == CATALOG[kind] and oid > 0 and table in TABLES, "unexpected constraint metadata")
            key = (kind, table, name)
            require(key not in constraints, "duplicate constraint/default entry")
            constraints.add(key)
        output.append(line)
    require(schema_count == 1 and len(ids) <= int(count), "missing public schema or inconsistent entry count")
    require(objects["TABLE"] == objects["TABLE DATA"] == TABLES, "incomplete public table/data TOC")
    require(objects["INDEX"] == INDEXES, "incomplete public index TOC")
    require(any(k == "CONSTRAINT" for k, _, _ in constraints) and any(k == "FK CONSTRAINT" for k, _, _ in constraints), "missing constraints")
    # Commenting out only known preexisting schema records preserves every other byte.
    return "".join(output).encode("ascii")

if __name__ == "__main__":
    try:
        require(sys.argv[1:] == ["--verified-public-schema"], "explicit precreated public metadata verification required")
        data = sys.stdin.buffer.read(128*1024 + 1)
        filtered = filter_toc(data)
        sys.stdout.buffer.write(filtered)
    except ValueError as exc:
        # Fixed messages only; never emit TOC contents or database values.
        print("Restore TOC rejected: " + str(exc), file=sys.stderr)
        raise SystemExit(1)
