"""Scan only explicit synthetic CI logs for known deterministic payload canaries.

No credentials or raw log content are printed. Never run this on a real VPS.
"""
import base64
import hashlib
import hmac
from pathlib import Path
import re
import sys

assert len(sys.argv) == 2, "supply the private synthetic CI directory"
root = Path(sys.argv[1]).resolve(strict=True)
assert root.is_dir() and root.name.startswith("life-edge-acceptance-")
seedfile = root / "canary-seed"
assert seedfile.is_file() and not seedfile.is_symlink()
seed = seedfile.read_text().strip()
assert re.fullmatch(r"[a-f0-9]{64}", seed)
markers = []
for client in ("172.29.43.11", "172.29.43.12", "fd42:43::11", "fd42:43::12"):
    for label in ("password", "invite", "cookie", "proof"):
        raw = hmac.new(bytes.fromhex(seed), f"life-edge-ci|{client}|{label}".encode(), hashlib.sha256).digest()
        markers.append(base64.urlsafe_b64encode(raw).rstrip(b"="))
for file in ("caddy.log", "web.log", "edge.log"):
    path = root / file
    assert path.is_file() and not path.is_symlink() and path.stat().st_size <= 16 * 1024 * 1024
    raw = path.read_bytes()
    assert all(value not in raw for value in markers), "synthetic payload canary appeared in service log"
print("Synthetic service logs contain none of the known body/cookie/proof canaries")
