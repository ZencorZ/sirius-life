"""Check all fixed synthetic subnets against actual runner routes + Docker network ranges."""
import ipaddress, json, sys
ranges = [ipaddress.ip_network(f"172.29.{i}.0/24") for i in (40,41,42,43)]
ranges.append(ipaddress.ip_network("fd42:43::/64"))
routes = json.load(open(sys.argv[1])) + json.load(open(sys.argv[3]))
networks = json.load(open(sys.argv[2]))
others = []
for r in routes:
    dst = r.get("dst")
    if dst and dst != "default":
        others.append(ipaddress.ip_network(dst, strict=False))
for n in networks:
    for c in n.get("IPAM", {}).get("Config", []) or []:
        if c.get("Subnet"):
            others.append(ipaddress.ip_network(c["Subnet"], strict=False))
assert all(not a.overlaps(b) for a in ranges for b in others if a.version == b.version)
print("Synthetic networks do not overlap host/Docker routes")
