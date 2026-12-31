"""Inspect actual containers and confirm expected cgroup/isolation properties."""
import json,sys
actual=json.load(sys.stdin)
assert len(actual)==3
expected={
 "db":({"sirius-life-production_database":"172.29.41.2"},"999:999",640,0.75),
 "web":({"sirius-life-production_database":None,"sirius-life-production_web":"172.29.40.2"},"1000:1000",512,0.75),
 "edge":({"sirius-life-production_web":"172.29.40.3","sirius-life-ingress":"172.29.42.2"},"1000:1000",128,0.25)}
for item in actual:
 h=item["HostConfig"]; state=item["State"]; cfg=item["Config"]
 svc=cfg["Labels"]["com.docker.compose.service"]
 nets,user,mem,cpu=expected.pop(svc)
 assert cfg["User"]==user and h["ReadonlyRootfs"] and not h["Privileged"] and not h["PortBindings"]
 assert h["Memory"]==mem*1048576 and h["MemorySwap"]==h["Memory"] and h["NanoCpus"]==int(cpu*1e9) and h["PidsLimit"]==100
 assert "ALL" in h["CapDrop"] and "no-new-privileges:true" in h["SecurityOpt"]
 assert state["Running"] and not state["OOMKilled"] and state["Health"]["Status"]=="healthy"
 actual_nets=item["NetworkSettings"]["Networks"]
 assert set(actual_nets)==set(nets)
 for n,address in nets.items():
  if address: assert actual_nets[n]["IPAddress"]==address
 assert all("docker.sock" not in str(m.get("Source","")) for m in item["Mounts"])
assert not expected
print("Actual production container networks, resource caps and health PASS")
