import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, stat, rm, symlink, chmod, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { seal, unseal, transform } from "./archive.mjs";

test("AES-256-GCM synthetic envelope is authenticated, bounded and nonce-randomized", () => {
  const key = randomBytes(32), plain = Buffer.from("synthetic QA only");
  const a = seal(plain,key), b = seal(plain,key);
  assert.notDeepEqual(a,b);
  assert.deepEqual(unseal(a,key),plain);
  assert.throws(() => unseal(a,randomBytes(32)));
  for (const i of [0,8,20,a.length-1]) {
    const bad=Buffer.from(a); bad[i]^=1;
    assert.throws(() => unseal(bad,key));
  }
  assert.throws(() => unseal(a.subarray(0,a.length-1),key));
  assert.throws(() => seal(Buffer.alloc(0),key));
  assert.throws(() => seal(plain,Buffer.alloc(31)));
});

test("private files only; invalid archive never creates output or overwrites destination", async t => {
  const dir=await mkdtemp(join(tmpdir(),"life-data-archive-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const [key,wrong,plain,cipher,decoded,bad,failed,link,oversized]=["key","wrong","plain","cipher","decoded","bad","failed","link","oversized"].map(n=>join(dir,n));
  for (const [path,content] of [[key,randomBytes(32)],[wrong,randomBytes(32)],[plain,Buffer.from("synthetic-rows")]])
    await writeFile(path,content,{mode:0o600,flag:"wx"});
  await transform("encrypt",key,plain,cipher);
  await transform("decrypt",key,cipher,decoded);
  assert.deepEqual(await readFile(decoded),await readFile(plain));
  assert.equal((await stat(cipher)).mode&0o777,0o600);
  assert.equal((await stat(decoded)).mode&0o777,0o600);
  await assert.rejects(transform("decrypt",wrong,cipher,failed));
  await assert.rejects(stat(failed),{code:"ENOENT"});
  const bytes=await readFile(cipher); bytes[20]^=1;
  await writeFile(bad,bytes,{mode:0o600,flag:"wx"});
  await assert.rejects(transform("decrypt",key,bad,failed));
  await assert.rejects(stat(failed),{code:"ENOENT"});
  await assert.rejects(transform("decrypt",key,cipher,decoded),{code:"EEXIST"});
  await symlink(plain,link);
  await assert.rejects(transform("encrypt",key,link,failed));
  await chmod(plain,0o644);
  await assert.rejects(transform("encrypt",key,plain,failed));
  await assert.rejects(stat(failed),{code:"ENOENT"});
  await writeFile(oversized,Buffer.alloc(1),{mode:0o600,flag:"wx"});
  await truncate(oversized,64*1024*1024+1);
  await assert.rejects(transform("encrypt",key,oversized,failed));
  await assert.rejects(stat(failed),{code:"ENOENT"});
});
