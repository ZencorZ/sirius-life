import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { buildEdge, canonicalClientIP, edgeHeaders, edgeSettings } from "./production-edge.mjs";
const env = {
  NODE_ENV: "production", LIFE_EDGE_MODE: "private-production",
  LIFE_EDGE_BIND: "172.29.42.2", LIFE_EDGE_CADDY_PEER: "172.29.42.3",
  LIFE_EDGE_WEB_PEER: "172.29.40.3", LIFE_EDGE_WEB: "172.29.40.2",
  LIFE_WEB_ORIGIN: "https://life.example.test", LIFE_PROXY_SECRET_FILE: "/run/secrets/proof",
};
const config = edgeSettings(env);
const base = {
  rawHeaders: ["Host", "life.example.test", "X-Forwarded-Proto", "https",
    "X-Forwarded-For", "192.0.2.1"],
  remoteAddress: env.LIFE_EDGE_CADDY_PEER, method: "GET", url: "/",
};
test("edge settings deny external or shared network and implicit profiles", () => {
  for (const key of Object.keys(env)) assert.throws(() => edgeSettings({ ...env, [key]: undefined }));
  for (const bad of [
    { LIFE_EDGE_BIND: "0.0.0.0" }, { LIFE_EDGE_CADDY_PEER: "*" },
    { LIFE_EDGE_WEB: "127.0.0.1" }, { LIFE_EDGE_WEB_PEER: env.LIFE_EDGE_BIND },
    { LIFE_WEB_ORIGIN: "http://life.example.test" }, { LIFE_WEB_ORIGIN: "https://example.test:8080" },
    { LIFE_WEB_ORIGIN: "https://127.0.0.1" }, { LIFE_PROXY_SECRET_FILE: "/elsewhere/proof" },
  ]) assert.throws(() => edgeSettings({ ...env, ...bad }));
});
test("private edge permits only exact Caddy peer and public application routes", () => {
  for (const url of ["/", "/assets/index-AB12.js", "/api/tasks", "/api/inbox?archived=true", "/api/auth/csrf"])
    assert.ok(edgeHeaders({ ...base, url }, config));
  for (const url of ["https://life.example.test/", "//life.example.test/", "/health/ready", "/api/access",
    "/mcp", "/admin", "/api/admin", "/runtime.mjs", "/assets/../health/ready", "/%68ealth/ready",
    "/api/tasks#foo", "/api\\tasks"])
    assert.equal(edgeHeaders({ ...base, url }, config), undefined);
  assert.equal(edgeHeaders({ ...base, remoteAddress: "127.0.0.1" }, config), undefined);
  assert.equal(edgeHeaders({ ...base, remoteAddress: env.LIFE_EDGE_WEB_PEER }, config), undefined);
  for (const header of [
    ["Host", "other.example.test"], ["Origin", "https://other.example.test"],
    ["X-Real-IP", "192.0.2.2"], ["Forwarded", "proto=https"],
    ["X-Life-Proxy", "synthetic"], ["X-Forwarded-Host", "life.example.test"],
    ["X-Forwarded-For", "192.0.2.2"], ["X-Forwarded-Proto", "http"],
    ["Content-Length", "32769"], ["Content-Length", "1", "Transfer-Encoding", "chunked"],
    ["Cookie", "a=1", "Cookie", "a=2"], ["Cookie", "__Host-life=a; __Host-life=b"], ["X-CSRF-Token", "a", "X-CSRF-Token", "b"],
    ["X-Session-Id", "a", "X-Session-Id", "b"], ["Idempotency-Key", "a", "Idempotency-Key", "b"],
  ]) assert.equal(edgeHeaders({ ...base, rawHeaders: [...base.rawHeaders, ...header] }, config), undefined);
  const post = { ...base, method: "POST", url: "/api/tasks" };
  assert.equal(edgeHeaders(post, config), undefined);
  const search = { ...post, url: "/api/search", rawHeaders: [...base.rawHeaders,
    "Origin", env.LIFE_WEB_ORIGIN, "Content-Type", "application/json", "Content-Length", "32",
    "X-CSRF-Token", "synthetic", "X-Session-Id", "synthetic"] };
  assert.equal(edgeHeaders(search, config)["x-session-id"], "synthetic");
  assert.equal(edgeHeaders({ ...search, rawHeaders: base.rawHeaders }, config), undefined);
  for (const method of ["GET", "HEAD", "DELETE", "PUT"])
    assert.equal(edgeHeaders({ ...search, method }, config), undefined);
  for (const url of ["/api/search?query=test", "/api/search/", "/mcp", "/api/access"])
    assert.equal(edgeHeaders({ ...search, url }, config), undefined);
  const accepted = edgeHeaders({ ...post, rawHeaders: [...base.rawHeaders, "Origin", env.LIFE_WEB_ORIGIN,
    "Content-Type", "application/json", "Content-Length", "32768", "Cookie", "synthetic=1",
    "X-CSRF-Token", "synthetic", "X-Session-Id", "synthetic", "Idempotency-Key", "synthetic"] }, config);
  assert.equal(accepted["content-length"], undefined);
  assert.equal(accepted["x-csrf-token"], "synthetic");
  assert.equal(accepted["x-forwarded-for"], "192.0.2.1");
});
test("client IP must be a canonical singleton from the exact trusted peer", () => {
  assert.equal(canonicalClientIP("192.0.2.1"), "192.0.2.1");
  assert.equal(canonicalClientIP("2001:0db8:0:0:0:0:0:1"), "2001:db8::1");
  assert.equal(canonicalClientIP("::ffff:192.0.2.1"), "192.0.2.1");
  for (const ip of ["192.0.2.1,192.0.2.2", "fe80::1%eth0", "127.000.000.001", "127.0.0.1:42", ""])
    assert.equal(canonicalClientIP(ip), undefined);
});

test("production edge image includes only its reviewed runtime script in the deny-all Docker context", () => {
  const ignore = readFileSync(new URL("../.dockerignore", import.meta.url), "utf8").split(/\r?\n/);
  const dock = readFileSync(new URL("./Dockerfile", import.meta.url), "utf8");
  assert.equal(ignore[0], "**");
  assert.deepEqual(ignore.filter((line) => line.startsWith("!deploy/")),
    ["!deploy/proxy.mjs", "!deploy/probe.mjs", "!deploy/browser.mjs", "!deploy/production-edge.mjs"]);
  assert.match(dock, /FROM base AS production-edge\s+COPY deploy\/production-edge[.]mjs [.]\//);
  assert.ok(!ignore.includes("!deploy/production-edge.test.mjs"));
  assert.ok(!ignore.includes("!deploy/**"));
});

// Actual wire exercise on isolated loopback only; buildEdge receives a synthetic
// configuration directly. Its production settings/peer validation are tested above.
const wire = { backend: "127.0.0.77", edge: "127.0.0.78", edgePeer: "127.0.0.79", client: "127.0.0.80" };
const proof = "a".repeat(43);
async function wireFixture(t, handler) {
  const backend = createServer(handler);
  const edge = buildEdge({ web: wire.backend, webPeer: wire.edgePeer, caddyPeer: wire.client,
    origin: env.LIFE_WEB_ORIGIN, proof });
  t.after(async () => {
    edge.closeAllConnections(); backend.closeAllConnections();
    await Promise.all([edge, backend].map(server => new Promise(resolve => server.close(() => resolve()))));
  });
  backend.listen(8080, wire.backend); await once(backend, "listening");
  edge.listen(0, wire.edge); await once(edge, "listening");
  return async function call(path, { method="GET", headers={}, body, limit=18000 } = {}) {
    const start=performance.now();
    return new Promise(resolve => {
      let complete=false, response, chunks=[], timer;
      function finish(result) {
        if (complete) return; complete=true; clearTimeout(timer);
        resolve({ ...result, elapsed: Math.round(performance.now()-start) });
      }
      const client=request({ host:wire.edge, port:edge.address().port, localAddress:wire.client,
        agent:false, path, method, headers:{ Host:"life.example.test", "X-Forwarded-Proto":"https",
          "X-Forwarded-For":"192.0.2.1", ...headers } }, res => {
        response=res;
        res.on("data",chunk=>chunks.push(chunk));
        res.once("end",()=>finish({ status:res.statusCode, headers:res.headers, body:Buffer.concat(chunks).toString(), complete:res.complete }));
        res.once("aborted",()=>finish({ status:res.statusCode, complete:false, transport:"aborted" }));
        res.once("error",()=>finish({ status:res.statusCode, complete:false, transport:"response-error" }));
      });
      client.once("error",()=>finish({ status:response?.statusCode??0, complete:false, transport:"connection-error" }));
      timer=setTimeout(()=>{finish({status:response?.statusCode??0,complete:false,transport:"client-timeout"});client.destroy();},limit);
      client.end(body);
    });
  };
}
function assertEmptyGateway(r,status) {
  assert.equal(r.status,status);assert.equal(r.complete,true);assert.equal(r.body,"");
  assert.equal(r.headers["cache-control"],"no-store");assert.equal(r.headers.connection,"close");
  assert.equal(r.headers["x-life-proxy"],undefined);assert.equal(r.headers["set-cookie"],undefined);
}
test("edge wire bounds concurrent upstream header stalls before client idle and releases capacity", { timeout:30000 }, async t => {
  let mode="stall", arrivals=0, postCount=0;
  const call=await wireFixture(t,async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    assert.equal(req.headers["x-life-proxy"],proof);
    assert.equal(req.headers.host,"life.example.test");assert.equal(req.headers["x-forwarded-for"],"192.0.2.1");
    if(req.method==="POST"){postCount++;assert.equal(Buffer.concat(chunks).toString(),'{"synthetic":true}');}
    arrivals++;
    if(mode==="stall")return;
    res.writeHead(200,{"content-type":"application/json","cache-control":"no-store","x-life-proxy":"must-not-leak"});res.end('{"ok":true}');
  });
  const auth={Cookie:"__Host-life=synthetic", "X-Session-Id":"synthetic-sid"};
  const body='{"synthetic":true}';
  // 16 bounded in-flight requests including real wire POST (inert fixture;
  // no mutation or retry), all exact allowed peer/routes. The next is refused.
  const pending=Array.from({length:16},(_,i)=>i===0?call("/api/tasks",{method:"POST",body,headers:{...auth,Origin:env.LIFE_WEB_ORIGIN,"Content-Type":"application/json","Content-Length":Buffer.byteLength(body),"X-CSRF-Token":"synthetic","Idempotency-Key":"synthetic"}}):i%2?call("/",{}):call("/api/tasks",{headers:auth}));
  const readyBy=performance.now()+4000;
  while(arrivals<16&&performance.now()<readyBy)await delay(20);
  assert.equal(arrivals,16);assert.equal(postCount,1);
  const overload=await call("/api/tasks",{headers:auth});assertEmptyGateway(overload,503);assert(overload.elapsed<3000);
  const results=await Promise.all(pending);
  for(const r of results){assertEmptyGateway(r,504);assert(r.elapsed>=11000&&r.elapsed<15000,`header deadline outside expected bound: ${r.elapsed} ms`);}
  assert.equal(arrivals,16);assert.equal(postCount,1);
  mode="ready";
  const recovered=await Promise.all(Array.from({length:16},()=>call("/api/tasks",{headers:auth})));
  for(const r of recovered){assert.equal(r.status,200);assert.equal(r.complete,true);assert.equal(r.body,'{"ok":true}');assert.equal(r.headers["x-life-proxy"],undefined);}
  assert.equal(arrivals,32);assert.equal(postCount,1);
});
test("edge wire upstream reset yields empty 502 and truncated success is never completed", { timeout:10000 }, async t=>{
  let mode="reset",arrivals=0,stalledClosed=0;
  const call=await wireFixture(t,(req,res)=>{
    arrivals++;assert.equal(req.headers["x-life-proxy"],proof);
    if(mode==="stall"){res.once("close",()=>stalledClosed++);return;}
    if(mode==="reset"){req.socket.destroy();return;}
    if(mode==="partial"){res.writeHead(200,{"content-type":"application/json","content-length":"20"});res.flushHeaders();res.write('{"partial":');setTimeout(()=>req.socket.destroy(),50);return;}
    res.writeHead(200,{"cache-control":"no-store"});res.end("ok");
  });
  const rejected=await call("/health/ready");assert.equal(rejected.status,403);assert.equal(arrivals,0);
  const reset=await call("/");assertEmptyGateway(reset,502);assert(reset.elapsed<3000);
  mode="partial";const partial=await call("/api/tasks");assert.equal(partial.status,200);assert.equal(partial.complete,false);assert.notEqual(partial.transport,"client-timeout");
  // Error/close races must not decrement active twice. Fill all slots again,
  // deliberately cancel the clients before the header deadline, and prove
  // the upstream sockets close and all 16 slots are recoverable exactly once.
  mode="stall";const pending=Array.from({length:16},()=>call("/",{limit:3000}));
  const readyBy=performance.now()+2000;while(arrivals<18&&performance.now()<readyBy)await delay(20);
  assert.equal(arrivals,18);assertEmptyGateway(await call("/"),503);
  for(const r of await Promise.all(pending)){assert.equal(r.complete,false);assert.equal(r.transport,"client-timeout");}
  const closedBy=performance.now()+2000;while(stalledClosed<16&&performance.now()<closedBy)await delay(20);
  assert.equal(stalledClosed,16);
  mode="ready";const recovered=await Promise.all(Array.from({length:16},()=>call("/")));
  for(const r of recovered){assert.equal(r.status,200);assert.equal(r.complete,true);assert.equal(r.body,"ok");}
  assert.equal(arrivals,34);
});
