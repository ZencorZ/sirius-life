"""Fail closed on the resolved production model; no credentials printed."""
import json, sys
m=json.load(sys.stdin)
assert m["name"]=="sirius-life-production"
s=m["services"]
assert set(s)=={"web","db","edge","migrate","check","delivery"}
assert set(m["networks"])=={"database","web","ingress"}
assert m["networks"]["database"]["internal"] and m["networks"]["web"]["internal"]
assert m["networks"]["ingress"]["external"] and m["networks"]["ingress"]["name"]=="sirius-life-ingress"
assert set(m["volumes"])=={"prod_pgdata"}
expected={"db":({"database"},{"admin","app","issuer","migrator"},"999:999"),
 "web":({"database","web"},{"app","proof","release"},"1000:1000"),
 "edge":({"web","ingress"},{"proof"},"1000:1000"),
 "migrate":({"database"},{"migrator","release"},"1000:1000"),
 "check":({"database"},{"app","release"},"1000:1000"),
 "delivery":({"database"},{"issuer","release"},"1000:1000")}
for k,v in s.items():
    nets,secrets,user=expected[k]
    assert set(v["networks"])==nets and set(x["source"] for x in v["secrets"])==secrets and v["user"]==user
    assert v["read_only"] and "ALL" in v["cap_drop"] and "no-new-privileges:true" in v["security_opt"]
    assert int(v["mem_limit"])>0 and int(v["mem_limit"])==int(v["memswap_limit"]) and float(v["cpus"])>0 and int(v["pids_limit"])>0
    assert not any(v.get(q) for q in ("privileged","cap_add","devices","ports","build","network_mode","pid","ipc","uts"))
    allowed={"db":{"/var/lib/postgresql","/docker-entrypoint-initdb.d/10-life.sql"},"delivery":{"/delivery"}}.get(k,set())
    assert {q["target"] for q in v.get("volumes",[])}==allowed
    assert all("docker.sock" not in str(q.get("source","")) for q in v.get("volumes",[]))
    assert "LIFE_PG_PASSWORD" not in v.get("environment",{})
assert s["db"]["image"].endswith("@sha256:d010eedf02d9fddccef1645e12d6ea4154b2b412606e130bc2149740613fcbc0")
print("Production Compose model isolation PASS")
