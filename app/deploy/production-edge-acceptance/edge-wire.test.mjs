// Wire-level acceptance of the actual production edge implementation.
// Loopback-only fixtures; no real user data, cloud endpoint, Docker or VPS.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { buildEdge } from "../production-edge.mjs";

const origin = "https://life.example.test";
const host = "life.example.test";
const peer = "127.0.0.2";
const upstreamIp = "127.0.0.3";
const webPeer = "127.0.0.4";

const listen = (server, address, port) => new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(port, address, () => {
    server.removeListener("error", reject);
    resolve(server.address().port);
  });
});
const close = server => new Promise(resolve => {
  if (!server.listening) return resolve();
  server.close(() => resolve());
  server.closeAllConnections();
});
const standard = [
  "Host: " + host, "X-Forwarded-Proto: https",
  "X-Forwarded-For: 192.0.2.10", "Connection: close",
];
const post = ["Origin: " + origin, "Content-Type: application/json"];
function wire(method, route, headers, body = "") {
  return [method+" "+route+" HTTP/1.1", ...headers, "", ""].join("\r\n")+body;
}
function status(text) {
  return Number(/^HTTP\/1\.[01] (\d{3})/.exec(text)?.[1]) || 0;
}
function raw(port, initial, { localAddress = peer, timeout = 3000, trickle } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const socket = createConnection({ host: "127.0.0.1", port, localAddress });
    let text = "", interval, settled = false, ended = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      clearInterval(interval);
      socket.destroy();
      if (error && !["ECONNRESET", "EPIPE"].includes(error.code)) reject(error);
      else resolve({ status: status(text), text, elapsed: Date.now()-started, ended, socketError: error?.code });
    };
    const deadline = setTimeout(() => {
      finish(new Error("Wire request exceeded bounded deadline"));
    }, timeout);
    socket.once("connect", () => {
      socket.write(initial);
      if (trickle) interval = setInterval(() => {
        if (!socket.destroyed) socket.write(trickle);
      }, 1000);
    });
    socket.on("data", chunk => {
      text += chunk.toString("utf8");
      if (text.length > 65536) finish(new Error("Wire response exceeded bound"));
    });
    socket.once("end", () => { ended = true; });
    socket.once("close", () => finish());
    socket.once("error", finish);
  });
}
function assertGateway504(result, proof) {
  assert.equal(result.status, 504, "stalled upstream must return explicit gateway timeout");
  assert(result.ended && !result.socketError, "gateway response must close gracefully, never reset");
  assert(result.elapsed>9000 && result.elapsed<14900, "upstream header deadline must precede 15s socket idle");
  const split = result.text.indexOf("\r\n\r\n");
  assert(split>0,"gateway response headers must be complete");
  const lines=result.text.slice(0,split).split("\r\n").slice(1);
  const values=name=>lines.filter(line=>line.toLowerCase().startsWith(name+":")).map(line=>line.slice(name.length+1).trim().toLowerCase());
  assert.deepEqual(values("cache-control"),["no-store"]);
  assert.deepEqual(values("connection"),["close"]);
  const length=values("content-length"), coding=values("transfer-encoding"), body=result.text.slice(split+4);
  assert((length.length===1 && length[0]==="0" && coding.length===0 && body==="") ||
    (length.length===0 && coding.length===1 && coding[0]==="chunked" && body==="0\r\n\r\n"),
    "gateway response must have a complete, unambiguous empty body");
  assert(!result.text.includes(proof) && values("x-life-proxy").length===0,"gateway must not disclose private proof");
}
function openPartial(port, initial) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port, localAddress: peer });
    socket.once("error", reject);
    socket.once("connect", () => {
      // Detached after connect. The controlled teardown destroys all sockets.
      socket.removeListener("error", reject);
      socket.on("error", () => {});
      if (initial) socket.write(initial);
      resolve(socket);
    });
  });
}

test("actual production edge wire acceptance", { timeout: 95000 }, async t => {
  const proof = randomBytes(32).toString("base64url");
  const observed = [];
  const upstream = createServer(async (req, res) => {
    let count = 0;
    for await (const chunk of req) count += chunk.length;
    observed.push({
      headers: req.headers, raw: req.rawHeaders, path: req.url,
      source: req.socket.remoteAddress, count,
    });
    // Stall only an intentionally marked synthetic request.
    if (["/api/tasks?stall=yes", "/api/tasks?stall=yes&probe=2"].includes(req.url)) return;
    // A buggy downstream may accidentally emit a private header. The
    // edge must filter it before returning anything to the client.
    res.writeHead(200, {
      "Content-Type": "text/plain", "Content-Length": "2",
      "X-Life-Proxy": proof, "X-Private-QA": "synthetic",
      "Cache-Control": "no-store",
    });
    res.end("OK");
  });
  const edge = buildEdge({ caddyPeer: peer, web: upstreamIp, webPeer, origin, proof });
  // Fixed port 8080 is part of the production edge's contract. This
  // fixture uses another loopback address, and fails rather than touching
  // an existing listener or killing another process if it is occupied.
  await listen(upstream, upstreamIp, 8080);
  t.after(() => close(upstream));
  const port = await listen(edge, "127.0.0.1", 0);
  t.after(() => close(edge));

  await t.test("actual forwarding, exact peer and canonical addresses", async () => {
    for (const [sent, canonical] of [
      ["192.0.2.10", "192.0.2.10"],
      ["2001:0db8:0:0:0:0:0:1", "2001:db8::1"],
      ["::ffff:192.0.2.22", "192.0.2.22"],
    ]) {
      const headers = standard.map(v => v.startsWith("X-Forwarded-For:") ? "X-Forwarded-For: "+sent : v);
      const before = observed.length;
      const r = await raw(port, wire("GET", "/", headers));
      assert.equal(r.status, 200);
      assert.equal(observed.length, before+1);
      const actual = observed.at(-1);
      assert.equal(actual.source, webPeer);
      assert.equal(actual.headers["x-forwarded-for"], canonical);
      assert.equal(actual.headers["x-forwarded-proto"], "https");
      assert(actual.headers["x-life-proxy"] === proof, "private upstream proof mismatch");
      assert(!r.text.toLowerCase().includes("x-life-proxy:"));
      assert(!r.text.includes(proof));
      assert(!r.text.toLowerCase().includes("x-private-qa:"));
    }
    const before = observed.length;
    const wrong = await raw(port, wire("GET","/",standard), {localAddress:"127.0.0.5"});
    assert.equal(wrong.status,403);
    assert.equal(observed.length,before);
  });

  await t.test("duplicate, invalid and forbidden requests never reach the backend", async () => {
    const denied = [
      ["duplicate Host",wire("GET","/",[...standard,"Host: evil.example.test"])],
      ["duplicate Origin",wire("POST","/api/tasks",[...standard,...post,"Origin: https://evil.example.test","Content-Length: 2"],"{}")],
      ["duplicate Cookie",wire("GET","/",[...standard,"Cookie: __Host-life=a","Cookie: __Host-life=b"])],
      ["coalesced Cookie",wire("GET","/",[...standard,"Cookie: __Host-life=a; __Host-life=b"])],
      ["duplicate CSRF",wire("POST","/api/tasks",[...standard,...post,"X-CSRF-Token: a","X-CSRF-Token: b","Content-Length: 2"],"{}")],
      ["duplicate Session",wire("GET","/api/tasks",[...standard,"X-Session-Id: a","X-Session-Id: b"])],
      ["duplicate Idempotency",wire("POST","/api/tasks",[...standard,...post,"Idempotency-Key: a","Idempotency-Key: b","Content-Length: 2"],"{}")],
      ["duplicate XFF",wire("GET","/",[...standard,"X-Forwarded-For: 192.0.2.20"])],
      ["duplicate XFP",wire("GET","/",[...standard,"X-Forwarded-Proto: http"])],
      ["forwarding list",wire("GET","/",standard.map(v=>v.startsWith("X-Forwarded-For:")?"X-Forwarded-For: 192.0.2.20, 192.0.2.21":v))],
      ["zone-scoped address",wire("GET","/",standard.map(v=>v.startsWith("X-Forwarded-For:")?"X-Forwarded-For: fe80::1%eth0":v))],
      ["client-injected proof",wire("GET","/",[...standard,"X-Life-Proxy: "+proof])],
      ["unapproved Forwarded",wire("GET","/",[...standard,"Forwarded: for=192.0.2.1"])],
      ["unapproved Real-IP",wire("GET","/",[...standard,"X-Real-IP: 192.0.2.1"])],
      ["unapproved forwarded host",wire("GET","/",[...standard,"X-Forwarded-Host: evil.example.test"])],
      ["missing Origin",wire("POST","/api/tasks",[...standard,"Content-Length: 2"],"{}")],
      ["absolute request target",wire("GET","https://life.example.test/",standard)],
      ["network-path target",wire("GET","//life.example.test/",standard)],
      ["public health path",wire("GET","/health/ready",standard)],
      ["public MCP path",wire("GET","/mcp",standard)],
      ["public dev access",wire("GET","/api/access",standard)],
      ["public admin",wire("GET","/api/admin",standard)],
      ["encoded health path",wire("GET","/%68ealth/ready",standard)],
      ["conflicting framing",wire("POST","/api/tasks",[...standard,...post,"Content-Length: 2","Transfer-Encoding: chunked"],"2\r\n{}\r\n0\r\n\r\n")],
      ["conflicting Content-Length",wire("POST","/api/tasks",[...standard,...post,"Content-Length: 2","Content-Length: 3"],"{}")],
      ["unsupported Transfer-Encoding",wire("POST","/api/tasks",[...standard,...post,"Transfer-Encoding: gzip, chunked"],"2\r\n{}\r\n0\r\n\r\n")],
      ["oversized header",wire("GET","/",[...standard,"X-Padding: "+"x".repeat(18000)])],
      ["oversized declared body",wire("POST","/api/tasks",[...standard,...post,"Content-Length: 32769"],"")],
      ["GET with body",wire("GET","/",[...standard,"Content-Length: 2"],"{}")],
    ];
    for (const [label,request] of denied) {
      const before = observed.length;
      const r = await raw(port,request);
      assert([400,403,413,431].includes(r.status),label+" returned "+r.status);
      assert.equal(observed.length,before,label+" reached backend");
    }
    // A streamed body over the cap may be disconnected by the edge
    // before the 413 status is delivered; it must not be forwarded.
    const oversized = "x".repeat(32769), before = observed.length;
    const r = await raw(port,wire("POST","/api/inbox",[...standard,...post,"Transfer-Encoding: chunked"],oversized.length.toString(16)+"\r\n"+oversized+"\r\n0\r\n\r\n"));
    assert([0,413].includes(r.status));
    assert.equal(observed.length,before);
    // The limit boundary is real and the upstream body is normalized.
    const body = "x".repeat(32768);
    const ok = await raw(port,wire("POST","/api/inbox",[...standard,...post,"Transfer-Encoding: chunked"],body.length.toString(16)+"\r\n"+body+"\r\n0\r\n\r\n"));
    assert.equal(ok.status,200);
    assert.equal(observed.at(-1).count,32768);
    assert.equal(observed.at(-1).headers["content-length"],"32768");
    assert.equal(observed.at(-1).headers["transfer-encoding"],undefined);
  });

  await t.test("concurrency admission and bounded sockets", async () => {
    const sockets = [];
    const before = observed.length;
    try {
      for (let i=0;i<16;i++)
        sockets.push(await openPartial(port,wire("POST","/api/tasks",[...standard,...post,"Content-Length: 2"],"{")));
      await delay(200);
      const busy = await raw(port,wire("GET","/",standard));
      assert.equal(busy.status,503);
      assert.equal(observed.length,before);
    } finally { sockets.forEach(s=>s.destroy()); }
    await delay(200);
    const healthy = await raw(port,wire("GET","/",standard));
    assert.equal(healthy.status,200);
    const idle=[];
    try {
      for(let i=0;i<33;i++) idle.push(await openPartial(port,""));
      await delay(100);
      const count = await new Promise((resolve,reject)=>edge.getConnections((err,n)=>err?reject(err):resolve(n)));
      assert(count<=32);
    } finally { idle.forEach(s=>s.destroy()); }
  });

  await t.test("slow body, incomplete headers and stalled upstream terminate within an outer deadline", async sub => {
    // The preceding cap test destroyed dozens of sockets. Ensure the
    // actual server has drained them, so a dropped-at-cap connection
    // cannot masquerade as a successful slow-request timeout.
    const drained = async () => new Promise((resolve,reject) =>
      edge.getConnections((err,n)=>err?reject(err):resolve(n===0)));
    let ready=false;
    for(let i=0;i<50;i++) {
      if(await drained()){ready=true;break;}
      await delay(50);
    }
    assert(ready,"prior cap-test sockets did not drain");
    const before = observed.length;
    const slowBody = wire("POST","/api/tasks",[...standard,...post,"Content-Length: 999"],"{");
    // A trickle defeats socket inactivity timeout; headersTimeout is
    // enforced on Node's periodic connection scan, so allow its interval.
    const slowHeader = "GET / HTTP/1.1\r\nHost: "+host+"\r\nX-Padding: ";
    const results = await Promise.all([
      raw(port,slowBody,{timeout:24500,trickle:"x"}),
      raw(port,slowHeader,{timeout:44500,trickle:"x"}),
      raw(port,wire("GET","/api/tasks?stall=yes",standard),{timeout:14900}),
      raw(port,wire("GET","/api/tasks?stall=yes&probe=2",standard),{timeout:14900}),
    ]);
    assert([0,400,408].includes(results[0].status));
    assert(results[0].elapsed>3000&&results[0].elapsed<24500,"body probe did not exercise a sustained trickle");
    assert([0,400,408].includes(results[1].status));
    assert(results[1].elapsed>3000&&results[1].elapsed<44500,"header probe did not exercise a sustained trickle");
    assertGateway504(results[2],proof);
    assertGateway504(results[3],proof);
    assert.equal(observed.length,before+2);
    assert.deepEqual(observed.slice(before).map(r=>r.path).sort(),["/api/tasks?stall=yes","/api/tasks?stall=yes&probe=2"]);
    sub.diagnostic("Observed closure times (ms): body="+results[0].elapsed+", headers="+results[1].elapsed+", upstream="+Math.max(results[2].elapsed,results[3].elapsed));
    // A rejected slow connection must not permanently consume admission.
    assert.equal((await raw(port,wire("GET","/",standard))).status,200);
  });
});
