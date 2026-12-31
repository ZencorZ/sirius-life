#!/usr/bin/env python3
"""Streaming verifier for the exact production pair or separate QA browser OCI archive.

No archive members are extracted or executed. SHA-256 every OCI blob and each
uncompressed filesystem layer; verify manifest/config identity and exact tags.
"""
import argparse
import gzip
import hashlib
import json
import pathlib
import re
import tarfile

CHUNK = 1024 * 1024
META_MAX = 2 * CHUNK
META_TOTAL_MAX = 32 * CHUNK
ARCHIVE_MAX = 1500 * 1000 * 1000
UNPACK_MAX = 8 * 1024**3
BLOB_MAX = 4 * 1024**3
HEX = r"[a-f0-9]{64}"
DIGEST = re.compile(r"sha256:" + HEX)
BLOB = re.compile(r"blobs/sha256/(" + HEX + r")")
ROOT_FILES = {"manifest.json", "index.json", "oci-layout", "repositories"}
ROOT_DIRS = {"blobs", "blobs/sha256"}
MANIFEST_TYPES = {"application/vnd.oci.image.manifest.v1+json", "application/vnd.docker.distribution.manifest.v2+json"}
INDEX_TYPES = {"application/vnd.oci.image.index.v1+json", "application/vnd.docker.distribution.manifest.list.v2+json"}
CONFIG_TYPES = {"application/vnd.oci.image.config.v1+json", "application/vnd.docker.container.image.v1+json"}
GZIP_TYPES = {"application/vnd.oci.image.layer.v1.tar+gzip", "application/vnd.docker.image.rootfs.diff.tar.gzip"}
TAR_TYPES = {"application/vnd.oci.image.layer.v1.tar"}


def require(ok):
    if not ok:
        raise ValueError("archive integrity/layout rejected")


def sha_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while data := f.read(CHUNK): h.update(data)
    return h.hexdigest()


class HashReader:
    def __init__(self, src, prefix):
        self.src, self.prefix = src, prefix
        self.h, self.size = hashlib.sha256(), 0

    def read(self, n=-1):
        require(n >= 0)
        head, self.prefix = self.prefix[:n], self.prefix[n:]
        data = head + self.src.read(n - len(head))
        self.h.update(data); self.size += len(data)
        return data


def read_blob(src, size):
    prefix = src.read(2)
    reader = HashReader(src, prefix)
    compressed = prefix == b"\x1f\x8b"
    diff = hashlib.sha256(); unpacked = 0; small = bytearray() if not compressed and size <= META_MAX else None
    if compressed:
        with gzip.GzipFile(fileobj=reader, mode="rb") as gz:
            while data := gz.read(CHUNK):
                diff.update(data); unpacked += len(data); require(unpacked <= BLOB_MAX)
    else:
        while data := reader.read(CHUNK):
            diff.update(data); unpacked += len(data); require(unpacked <= BLOB_MAX)
            if small is not None: small.extend(data)
    require(reader.size == size)
    return {"sha256": reader.h.hexdigest(), "diff_id": "sha256:" + diff.hexdigest(),
            "size": size, "unpacked_size": unpacked, "gzip": compressed,
            "small": bytes(small) if small is not None else None}


def parse_json(raw):
    require(isinstance(raw, bytes) and 0 < len(raw) <= META_MAX)
    return json.loads(raw)


def verify(path, expected, kind="production"):
    names = {"sirius-life-production", "sirius-life-production-edge"} if kind=="production" else {"sirius-life-browser"}
    require(kind in ("production","qa-browser"))
    require(len(expected) == len(names) and len(set(expected.values())) == len(names))
    for tag, digest in expected.items():
        require(re.fullmatch(r"sirius-life-(?:production|production-edge|browser):" + r"[a-f0-9]{40}", tag))
        require(DIGEST.fullmatch(digest))
    require({tag.split(":")[0] for tag in expected} == names)
    require(len({tag.split(":")[1] for tag in expected}) == 1)
    path = pathlib.Path(path)
    require(path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= ARCHIVE_MAX)
    size = path.stat().st_size
    archive_digest = sha_file(path)
    seen, meta, blobs = set(), {}, {}
    total, unpacked_total, small_total = 0, 0, 0
    with tarfile.open(path, "r|gz") as tar:
        for member in tar:
            name = member.name.rstrip("/")
            require(name not in seen and not name.startswith("/") and ".." not in name.split("/"))
            seen.add(name)
            if member.isdir():
                require(name in ROOT_DIRS and member.size == 0)
                continue
            require(member.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not member.issparse())
            require(0 < member.size <= BLOB_MAX)
            total += member.size; require(total <= UNPACK_MAX)
            src = tar.extractfile(member); require(src is not None)
            if name in ROOT_FILES:
                require(member.size <= META_MAX)
                data = src.read(member.size+1); require(len(data) == member.size)
                meta[name] = parse_json(data)
            else:
                match = BLOB.fullmatch(name); require(match is not None)
                blob = read_blob(src, member.size); require(blob["sha256"] == match.group(1))
                unpacked_total += blob["unpacked_size"]; require(unpacked_total <= UNPACK_MAX)
                small_total += len(blob["small"] or b""); require(small_total <= META_TOTAL_MAX)
                blobs["sha256:" + match.group(1)] = blob
    require({"manifest.json", "index.json", "oci-layout"} <= set(meta))
    require(meta["oci-layout"] == {"imageLayoutVersion": "1.0.0"})
    used = set()

    def descriptor(desc, types):
        require(isinstance(desc, dict) and desc.get("mediaType") in types)
        digest = desc.get("digest"); require(isinstance(digest,str) and DIGEST.fullmatch(digest) and digest in blobs)
        blob = blobs[digest]
        require(type(desc.get("size")) is int and desc["size"] == blob["size"])
        used.add(digest)
        return digest, blob

    oci_by_config = {}
    def visit(desc, depth=0):
        require(depth <= 2)
        media = desc.get("mediaType")
        digest, blob = descriptor(desc, MANIFEST_TYPES | INDEX_TYPES)
        require(not blob["gzip"]); obj = parse_json(blob["small"])
        require(obj.get("schemaVersion") == 2)
        if media in INDEX_TYPES:
            children = obj.get("manifests", [])
            # Single-platform Docker --load outputs only; no extra/attestation image.
            require(isinstance(children,list) and len(children) == 1)
            return visit(children[0], depth+1)
        config_digest, cfg_blob = descriptor(obj.get("config", {}), CONFIG_TYPES)
        require(config_digest not in oci_by_config and not cfg_blob["gzip"])
        cfg = parse_json(cfg_blob["small"])
        require(cfg.get("os") == "linux" and cfg.get("architecture") == "amd64")
        require(cfg.get("config", {}).get("User") == "node")
        rootfs = cfg.get("rootfs", {}); diff_ids = rootfs.get("diff_ids", [])
        require(rootfs.get("type") == "layers" and isinstance(diff_ids,list) and diff_ids)
        layers = obj.get("layers", []); require(isinstance(layers,list) and len(layers) == len(diff_ids))
        result=[]
        for desc_layer, diff_id in zip(layers,diff_ids):
            layer_digest, layer = descriptor(desc_layer, GZIP_TYPES | TAR_TYPES)
            require(layer["gzip"] == (desc_layer["mediaType"] in GZIP_TYPES))
            require(isinstance(diff_id,str) and DIGEST.fullmatch(diff_id) and layer["diff_id"] == diff_id)
            result.append({"blob_digest":layer_digest,"bytes":layer["size"],"diff_id":diff_id,
                           "unpacked_bytes":layer["unpacked_size"],"media_type":desc_layer["mediaType"]})
        oci_by_config[config_digest]={"manifest_digest":digest,"image_id":config_digest,"platform":"linux/amd64","layers":result,"entrypoint":cfg.get("config",{}).get("Entrypoint")}

    index=meta["index.json"]; require(index.get("schemaVersion") == 2)
    manifests=index.get("manifests", []);require(isinstance(manifests,list) and len(manifests)==len(names))
    for d in manifests: visit(d)
    require(set(oci_by_config)==set(expected.values()) and used==set(blobs))
    docker=meta["manifest.json"];require(isinstance(docker,list) and len(docker)==len(names))
    results={}
    for item in docker:
        tags=item.get("RepoTags",[]);require(isinstance(tags,list) and len(tags)==1 and tags[0] in expected)
        tag=tags[0];require(tag not in results)
        cfg_path=item.get("Config", "");m=BLOB.fullmatch(cfg_path);require(m is not None)
        config_digest="sha256:"+m.group(1);require(config_digest==expected[tag])
        record=oci_by_config[config_digest];paths=item.get("Layers",[])
        require(isinstance(paths,list) and paths==["blobs/sha256/"+layer["blob_digest"][7:] for layer in record["layers"]])
        entrypoint=["node", {"sirius-life-production-edge":"production-edge.mjs","sirius-life-production":"runtime.mjs","sirius-life-browser":"deploy/browser.mjs"}[tag.split(":")[0]]]
        require(record["entrypoint"]==entrypoint)
        results[tag]=record
    require(set(results)==set(expected))
    if "repositories" in meta:
        repos=meta["repositories"]
        require(isinstance(repos,dict))
        normalized={name.removeprefix("docker.io/library/"):value for name,value in repos.items()}
        require(len(normalized)==len(repos) and set(normalized)=={t.split(":")[0] for t in expected})
        for tag in expected:
            name,rev=tag.split(":");require(isinstance(normalized[name],dict) and set(normalized[name])=={rev})
    return {"kind":kind,"archive_sha256":archive_digest,"archive_bytes":size,"platform":"linux/amd64","images":results}


def main():
    parser=argparse.ArgumentParser();parser.add_argument("archive");parser.add_argument("--kind",choices=("production","qa-browser"),default="production");parser.add_argument("--image",action="append",required=True)
    args=parser.parse_args();pairs=[item.split("=",1) for item in args.image];require(len(pairs)==(2 if args.kind=="production" else 1) and all(len(p)==2 for p in pairs))
    result=verify(args.archive, dict(pairs),args.kind);print(json.dumps(result,sort_keys=True,separators=(",",":")))


if __name__ == "__main__":
    try: main()
    except (ValueError,TypeError,KeyError,AttributeError,OSError,EOFError,tarfile.TarError):
        print("Archive integrity/layout rejected (raw contents withheld)",file=__import__('sys').stderr)
        raise SystemExit(1)
