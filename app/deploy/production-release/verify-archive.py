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


class ArchiveRejected(ValueError):
    """Fixed diagnostic only; no archive-controlled text is logged."""


def require(ok, code="structural-check"):
    if not ok:
        raise ArchiveRejected(code)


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


def unique_object(pairs):
    out={}
    for key,value in pairs:
        require(key not in out, "duplicate-json-key")
        out[key]=value
    return out


def invalid_json_constant(_):
    raise ArchiveRejected("invalid-json-constant")


def parse_json(raw):
    require(isinstance(raw, bytes) and 0 < len(raw) <= META_MAX, "metadata-size")
    return json.loads(raw, object_pairs_hook=unique_object, parse_constant=invalid_json_constant)


# Moby classic image store writes one V1Image JSON blob per rootfs chain
# prefix for pre-1.9 compatibility. Its content hash is verified like every
# blob; the separate legacy ID additionally commits to prefix ChainID and
# the prior V1 parent. See Moby v28.5.2 image/tarexport/save.go and
# image/v1/imagev1.go CreateID. No arbitrary unreferenced blob is accepted.
GO_CONFIG_DEFAULTS = {
    **dict.fromkeys(("AttachStderr","AttachStdin","AttachStdout","OpenStdin","StdinOnce","Tty"),False),
    **dict.fromkeys(("Domainname","Hostname","Image","User","WorkingDir"),""),
    **dict.fromkeys(("Cmd","Entrypoint","Env","Labels","OnBuild","Volumes"),None),
}
V1_FIELDS={"id","parent","comment","created","container","container_config",
           "docker_version","author","config","architecture","variant","os","Size"}


def raw_top_map(raw):
    # Preserve Go's already-serialized nested values (its struct order and
    # escaping differ from Python); only the outer keys are sorted by CreateID.
    text=raw.decode("utf-8"); decoder=json.JSONDecoder(object_pairs_hook=unique_object, parse_constant=invalid_json_constant)
    require(text.startswith("{") and text.endswith("}"), "legacy-json-layout")
    out={}; i=1
    while i<len(text)-1:
        key,end=decoder.raw_decode(text,i)
        require(isinstance(key,str) and key not in out and text[end:end+1]==":", "legacy-json-layout")
        _,end_value=decoder.raw_decode(text,end+1)
        out[key]=text[end+1:end_value]
        require(text[end_value:end_value+1] in (",","}"), "legacy-json-layout")
        if text[end_value]=="}":
            require(end_value==len(text)-1, "legacy-json-layout")
            return out
        i=end_value+1
        require(i<len(text)-1,"legacy-json-layout")
    require(text=="{}", "legacy-json-layout")
    return out


def go_config_matches(legacy, modern):
    return (isinstance(legacy,dict) and isinstance(modern,dict)
            and set(modern)<=set(legacy)
            and all(json.dumps(legacy[k],sort_keys=True)==json.dumps(v,sort_keys=True) for k,v in modern.items())
            and all(k in GO_CONFIG_DEFAULTS and type(legacy[k]) is type(GO_CONFIG_DEFAULTS[k])
                    and legacy[k]==GO_CONFIG_DEFAULTS[k] for k in set(legacy)-set(modern)))


def legacy_compatibility(blobs, extra, configs):
    # Only the observed complete classic representation, not an arbitrary
    # subset of optional orphan metadata. A modern OCI graph remains strict.
    require(0<len(extra)<=min(256,sum(len(c["rootfs"]["diff_ids"]) for c in configs.values())),
            "legacy-blob-count")
    ids={}
    for digest in extra:
        blob=blobs[digest]
        require(not blob["gzip"] and blob["small"] is not None and blob["size"]<=64*1024, "legacy-blob-type")
        obj=parse_json(blob["small"])
        require(isinstance(obj,dict) and {"id","created","container_config","os"}<=set(obj)<=V1_FIELDS,
                "legacy-schema")
        ident=obj["id"]; parent=obj.get("parent","")
        require(isinstance(ident,str) and re.fullmatch(HEX,ident) and ident not in ids
                and isinstance(parent,str) and (not parent or re.fullmatch(HEX,parent))
                and obj["os"]=="linux", "legacy-id-shape")
        ids[ident]=(digest,obj,raw_top_map(blob["small"]))
    consumed=set()
    for cfg in configs.values():
        diff_ids=cfg["rootfs"]["diff_ids"]; chain=""; parent=""
        for pos,diff in enumerate(diff_ids):
            chain=diff if not chain else "sha256:"+hashlib.sha256((chain+" "+diff).encode()).hexdigest()
            leaf=pos==len(diff_ids)-1; matches=[]
            for ident,(digest,obj,fields) in ids.items():
                if obj.get("parent","")!=parent: continue
                if not leaf:
                    expected={"id","created","container_config","os"} | ({"parent"} if parent else set())
                    if set(obj)!=expected or obj["created"]!="1970-01-01T00:00:00Z" or not go_config_matches(obj["container_config"],GO_CONFIG_DEFAULTS):
                        continue
                else:
                    if not {"architecture","config"}<=set(obj) or obj["architecture"]!=cfg["architecture"]:
                        continue
                    if not go_config_matches(obj["config"],cfg["config"]):
                        continue
                    if not go_config_matches(obj["container_config"],cfg.get("container_config",{})):
                        continue
                    if any(obj.get(k)!=cfg.get(k) for k in V1_FIELDS-{"id","parent","config","container_config"}):
                        continue
                # Moby assigns OS after CreateID on intermediate prefixes;
                # the leaf already has its original V1Image OS.
                fields=fields.copy(); fields.pop("id")
                if not leaf: fields.pop("os")
                if parent: fields["parent"]=json.dumps("sha256:"+parent)
                else: require("parent" not in fields,"legacy-root-parent")
                fields["layer_id"]=json.dumps(chain)
                canonical="{"+",".join(json.dumps(k)+":"+v for k,v in sorted(fields.items()))+"}"
                if hashlib.sha256(canonical.encode()).hexdigest()==ident: matches.append((ident,digest))
            require(len(matches)==1,"legacy-chain-binding")
            parent,digest=matches[0]; consumed.add(digest)
    require(consumed==extra,"legacy-unmapped-blob")
    return len(consumed)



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
            require(name not in seen and not name.startswith("/") and ".." not in name.split("/"),"tar-member-name")
            seen.add(name)
            if member.isdir():
                require(name in ROOT_DIRS and member.size == 0,"tar-directory")
                continue
            require(member.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not member.issparse(),"tar-file-type")
            require(0 < member.size <= BLOB_MAX)
            total += member.size; require(total <= UNPACK_MAX)
            src = tar.extractfile(member); require(src is not None)
            if name in ROOT_FILES:
                require(member.size <= META_MAX)
                data = src.read(member.size+1); require(len(data) == member.size)
                meta[name] = parse_json(data)
            else:
                match = BLOB.fullmatch(name); require(match is not None,"tar-file-allowlist")
                blob = read_blob(src, member.size); require(blob["sha256"] == match.group(1),"blob-sha256")
                unpacked_total += blob["unpacked_size"]; require(unpacked_total <= UNPACK_MAX)
                small_total += len(blob["small"] or b""); require(small_total <= META_TOTAL_MAX)
                blobs["sha256:" + match.group(1)] = blob
    require({"manifest.json", "index.json", "oci-layout"} <= set(meta),"missing-oci-layout")
    require(meta["oci-layout"] == {"imageLayoutVersion": "1.0.0"})
    used = set()

    def descriptor(desc, types):
        require(isinstance(desc, dict) and desc.get("mediaType") in types,"descriptor-media-type")
        digest = desc.get("digest"); require(isinstance(digest,str) and DIGEST.fullmatch(digest) and digest in blobs,"descriptor-blob")
        blob = blobs[digest]
        require(type(desc.get("size")) is int and desc["size"] == blob["size"],"descriptor-size")
        used.add(digest)
        return digest, blob

    oci_by_config = {}; configs={}; layer_sources={}; index_annotations={}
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
        require(cfg.get("os") == "linux" and cfg.get("architecture") == "amd64","image-platform")
        require(cfg.get("config", {}).get("User") == "node")
        rootfs = cfg.get("rootfs", {}); diff_ids = rootfs.get("diff_ids", [])
        require(rootfs.get("type") == "layers" and isinstance(diff_ids,list) and diff_ids)
        layers = obj.get("layers", []); require(isinstance(layers,list) and len(layers) == len(diff_ids))
        result=[]
        configs[config_digest]=cfg
        layer_sources[config_digest]=dict(zip(diff_ids,layers))
        for desc_layer, diff_id in zip(layers,diff_ids):
            layer_digest, layer = descriptor(desc_layer, GZIP_TYPES | TAR_TYPES)
            require(layer["gzip"] == (desc_layer["mediaType"] in GZIP_TYPES),"layer-compression")
            require(isinstance(diff_id,str) and DIGEST.fullmatch(diff_id) and layer["diff_id"] == diff_id,"layer-diffid")
            result.append({"blob_digest":layer_digest,"bytes":layer["size"],"diff_id":diff_id,
                           "unpacked_bytes":layer["unpacked_size"],"media_type":desc_layer["mediaType"]})
        oci_by_config[config_digest]={"manifest_digest":digest,"image_id":config_digest,"platform":"linux/amd64","layers":result,"entrypoint":cfg.get("config",{}).get("Entrypoint")}

        return config_digest

    index=meta["index.json"]; require(index.get("schemaVersion") == 2)
    manifests=index.get("manifests", []);require(isinstance(manifests,list) and len(manifests)==len(names))
    for d in manifests:
        config_digest=visit(d)
        index_annotations[config_digest]=d.get("annotations",{})
    require(set(oci_by_config)==set(expected.values()), "oci-image-identities")
    extra=set(blobs)-used
    legacy_count=legacy_compatibility(blobs, extra, configs) if extra else 0
    docker=meta["manifest.json"];require(isinstance(docker,list) and len(docker)==len(names))
    results={}
    for item in docker:
        tags=item.get("RepoTags",[]);require(isinstance(tags,list) and len(tags)==1 and tags[0] in expected)
        tag=tags[0];require(tag not in results, "docker-duplicate-tag")
        cfg_path=item.get("Config", "");m=BLOB.fullmatch(cfg_path);require(m is not None)
        config_digest="sha256:"+m.group(1);require(config_digest==expected[tag])
        record=oci_by_config[config_digest];paths=item.get("Layers",[])
        if legacy_count:
            require(index_annotations[config_digest]=={"io.containerd.image.name":"docker.io/library/"+tag,"org.opencontainers.image.ref.name":tag.split(":")[1]}, "classic-index-tag")
            require(item.get("LayerSources")==layer_sources[config_digest]
                    and all(not layer["gzip"] for layer in (blobs[x["blob_digest"]] for x in record["layers"])),
                    "classic-layer-sources")
        require(isinstance(paths,list) and paths==["blobs/sha256/"+layer["blob_digest"][7:] for layer in record["layers"]])
        entrypoint=["node", {"sirius-life-production-edge":"production-edge.mjs","sirius-life-production":"runtime.mjs","sirius-life-browser":"deploy/browser.mjs"}[tag.split(":")[0]]]
        require(record["entrypoint"]==entrypoint,"image-entrypoint")
        results[tag]=record
    require(set(results)==set(expected))
    if legacy_count: require("repositories" in meta,"classic-repositories-missing")
    if "repositories" in meta:
        repos=meta["repositories"]
        require(isinstance(repos,dict))
        normalized={name.removeprefix("docker.io/library/"):value for name,value in repos.items()}
        require(len(normalized)==len(repos) and set(normalized)=={t.split(":")[0] for t in expected})
        for tag in expected:
            name,rev=tag.split(":");require(isinstance(normalized[name],dict) and set(normalized[name])=={rev}, "repositories-tags")
            if legacy_count: require(normalized[name][rev]==results[tag]["layers"][-1]["diff_id"][7:],"classic-repositories-layer")
    return {"kind":kind,"archive_sha256":archive_digest,"archive_bytes":size,"platform":"linux/amd64","legacy_compatibility_blobs":legacy_count,"images":results}


def main():
    parser=argparse.ArgumentParser();parser.add_argument("archive");parser.add_argument("--kind",choices=("production","qa-browser"),default="production");parser.add_argument("--image",action="append",required=True)
    args=parser.parse_args();pairs=[item.split("=",1) for item in args.image];require(len(pairs)==(2 if args.kind=="production" else 1) and all(len(p)==2 for p in pairs))
    result=verify(args.archive, dict(pairs),args.kind);print(json.dumps(result,sort_keys=True,separators=(",",":")))


if __name__ == "__main__":
    try: main()
    except ArchiveRejected as exc:
        print("Archive integrity/layout rejected; category="+str(exc)+" (raw contents withheld)",file=__import__('sys').stderr)
        raise SystemExit(1)
    except (ValueError,TypeError,KeyError,AttributeError,OSError,EOFError,tarfile.TarError):
        print("Archive integrity/layout rejected; category=parse-or-io (raw contents withheld)",file=__import__('sys').stderr)
        raise SystemExit(1)
