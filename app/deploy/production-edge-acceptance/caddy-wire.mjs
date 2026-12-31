// Fixed synthetic Caddy topology only. Not a tool for checking live sites.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHmac, X509Certificate } from "node:crypto";
import { connect } from "node:tls";

const hostname = "life.example.test";
const origin = "https://" + hostname;
const peers = new Map([
  ["172.29.43.11", "172.29.43.2"],
  ["172.29.43.12", "172.29.43.2"],
  ["fd42:43::11", "fd42:43::2"],
  ["fd42:43::12", "fd42:43::2"],
]);
const localAddress = process.env.LIFE_EDGE_CI_CLIENT;
const target = peers.get(localAddress);
assert.equal(process.env.LIFE_EDGE_CI_SYNTHETIC, "1");
assert(target, "only fixed synthetic CI client addresses are permitted");
assert.equal(process.argv.length, 2, "arbitrary target arguments are forbidden");
const ca = readFileSync("/run/life-caddy/certificate");
const cert = new X509Certificate(ca);
assert.equal(cert.checkHost(hostname), hostname);
assert.equal(cert.subject, cert.issuer, "synthetic self-signed fixture only");
assert(Date.parse(cert.validFrom)<=Date.now() && Date.parse(cert.validTo)>Date.now());
const seed = readFileSync("/run/life-caddy/canary-seed","utf8").trim();
assert(/^[a-f0-9]{64}$/.test(seed));
const marker = label => createHmac("sha256", Buffer.from(seed,"hex"))
  .update("life-edge-ci|"+localAddress+"|"+label).digest("base64url");

const standard = ["Host: "+hostname, "Connection: close"];
function wire(method, path, headers, body="") {
  return [method+" "+path+" HTTP/1.1",...headers,"",""].join("\r\n")+body;
}
function decodeBody(body, headers) {
  if (!headers.get("transfer-encoding")?.some(v => v.toLowerCase()==="chunked")) return body;
  let p=0, pieces=[];
  for (;;) {
    const end=body.indexOf("\r\n",p);
    assert(end>=p,"incomplete chunk size");
    const sizeText=body.subarray(p,end).toString("ascii").split(";")[0];
    assert(/^[a-fA-F0-9]+$/.test(sizeText));
    const size=Number.parseInt(sizeText,16);
    p=end+2;
    if(size===0) return Buffer.concat(pieces);
    assert(p+size+2<=body.length && body.subarray(p+size,p+size+2).toString()==="\r\n");
    pieces.push(body.subarray(p,p+size)); p+=size+2;
  }
}
function parse(raw,{allowTruncated431=false}={}) {
  if(!raw.length) return {status:0,headers:new Map(),body:Buffer.alloc(0),responses:0,truncated431:false};
  const sep=raw.indexOf("\r\n\r\n");
  assert(sep>=0,"incomplete HTTP response");
  const [line,...fields]=raw.subarray(0,sep).toString("latin1").split("\r\n");
  const status=Number(/^HTTP\/1\.[01] (\d{3})/.exec(line)?.[1]);
  assert(Number.isInteger(status)&&status>=200&&status<=599);
  const headers=new Map();
  for(const field of fields) {
    const i=field.indexOf(":");
    assert(i>0);
    const k=field.slice(0,i).toLowerCase(), v=field.slice(i+1).trim();
    headers.set(k,[...(headers.get(k)||[]),v]);
  }
  const rawBody=raw.subarray(sep+4);
  // Native Caddy/edge can close a rejected oversized-header connection
  // after complete 431 headers but before the empty chunk terminator.
  // This narrow denial-only exception is never valid for success, a body
  // with bytes, missing headers, a client timeout or another test case.
  const truncated431=allowTruncated431&&status===431&&rawBody.length===0&&
    headers.get("transfer-encoding")?.length===1&&headers.get("transfer-encoding")[0].toLowerCase()==="chunked"&&
    !headers.has("content-length")&&headers.get("connection")?.length===1&&headers.get("connection")[0].toLowerCase()==="close";
  return {status,headers,body:truncated431?Buffer.alloc(0):decodeBody(rawBody,headers),responses:[...raw.toString("latin1").matchAll(/HTTP\/1\.[01] [2-5][0-9]{2}\b/g)].length,truncated431};
}
function rawTLS(initial,{servername=hostname,timeout=5000,trickle,allowTruncated431=false}={}) {
  return new Promise((resolve,reject)=>{
    const started=Date.now();
    const socket=connect({host:target,port:443,localAddress,servername,ca,rejectUnauthorized:true,ALPNProtocols:["http/1.1"]});
    let settled=false, secure=false, t, chunks=[], size=0;
    const finish=(error)=>{
      if(settled)return;
      settled=true;clearTimeout(deadline);clearInterval(t);socket.destroy();
      if(!secure) return reject(error || new Error("synthetic TLS never established"));
      if(error && !["ECONNRESET","EPIPE"].includes(error.code)) return reject(error);
      try{resolve({...parse(Buffer.concat(chunks,size),{allowTruncated431}),elapsed:Date.now()-started});}catch(e){reject(e);}
    };
    const deadline=setTimeout(()=>finish(new Error("synthetic Caddy wire timeout")),timeout);
    socket.once("secureConnect",()=>{
      if(!socket.authorized) return finish(new Error("synthetic cert/SNI verification failed"));
      secure=true;
      socket.write(initial);
      if(trickle)t=setInterval(()=>{if(!socket.destroyed)socket.write(trickle);},1000);
    });
    socket.on("data",chunk=>{
      size+=chunk.length;
      if(size>65536)return finish(new Error("synthetic probe response exceeded bound"));
      chunks.push(chunk);
    });
    socket.once("close",()=>finish());
    socket.once("error",finish);
  });
}
function deny(r,allowed=[400,403,413,431,502]) {
  assert(allowed.includes(r.status),"malformed synthetic request not rejected: "+r.status);
  assert.equal(r.responses,r.status===0?0:1,"unexpected additional response");
  assert(!r.headers.has("set-cookie") && !r.headers.has("x-life-proxy") && !r.headers.has("access-control-allow-origin"));
}
// Only fixed labels, numeric status/byte/time and header-presence flags.
function reportCase(label,r) {
  console.log("QA wire case="+label+" status="+r.status+" bytes="+r.body.length+" responses="+r.responses+" truncated431="+Number(r.truncated431)+" cookie="+Number(r.headers.has("set-cookie"))+" proof="+Number(r.headers.has("x-life-proxy"))+" cors="+Number(r.headers.has("access-control-allow-origin"))+" csp="+Number(r.headers.has("content-security-policy"))+" elapsed_ms="+r.elapsed);
  return r;
}
function timedBodyDeny(r) {
  // Caddy 2.11.9 can explicitly return 499 on canceled incoming bodies.
  // This is a timed incomplete body, never an accepted registration or a
  // client-side outer timeout. A 499 must be empty and carry no auth data.
  deny(r,[0,400,408,413,499,502,504]);
  if(r.status===499||r.status===504)assert(r.body.length===0&&!r.headers.has("content-security-policy"));
  assert(r.elapsed>1000&&r.elapsed<24500,"incomplete body did not exercise bounded ingress timeout");
}
let stage="synthetic TLS";
try {
  // A normal HTTP/1.1 client may request persistence; the Life-only site
  // deliberately closes after the complete successful response.
  const positive=await rawTLS(wire("GET","/",["Host: "+hostname]));
  assert.equal(positive.status,200);assert.equal(positive.responses,1);
  assert.deepEqual(positive.headers.get("connection")?.map(x=>x.toLowerCase()),["close"]);
  assert.deepEqual(positive.headers.get("cache-control"),["no-store"]);
  assert.equal(positive.headers.get("strict-transport-security")?.[0],"max-age=31536000");
  assert.equal(positive.headers.get("content-security-policy")?.[0],"frame-ancestors 'none'");
  await assert.rejects(rawTLS(wire("GET","/",standard),{servername:"wrong.example.test"}));
  const wrong=await rawTLS(wire("GET","/api/auth/me",["Host: wrong.example.test","Connection: close"]));
  assert([403,421].includes(wrong.status)||(wrong.status===200&&wrong.body.length===0));
  assert(!wrong.headers.has("set-cookie")&&!wrong.headers.has("content-security-policy")&&!wrong.headers.has("x-life-proxy"));

  stage="synthetic CSRF baseline";
  const csrf=await rawTLS(wire("GET","/api/auth/csrf",standard));
  assert.equal(csrf.status,200);
  const token=JSON.parse(csrf.body.toString("utf8")).token;
  assert(typeof token==="string"&&token.length>10&&token.length<1024);
  const cookieLine=csrf.headers.get("set-cookie")?.find(v=>v.startsWith("__Host-life-csrf="));
  assert(cookieLine);
  assert(/;\s*Path=\//i.test(cookieLine)&&/;\s*Secure\b/i.test(cookieLine)&&/;\s*HttpOnly\b/i.test(cookieLine));
  assert(/;\s*SameSite=Strict\b/i.test(cookieLine)&&!(/;\s*Domain=/i.test(cookieLine)));
  const cookie=cookieLine.split(";")[0];
  const payload=JSON.stringify({
    login: "qa_edge_"+marker("login").replace(/[^a-zA-Z0-9_]/g,"").slice(0,18).toLowerCase(),
    password: marker("password"), token:marker("invite"),
  });
  const clean=[...standard,"Origin: "+origin,"Content-Type: application/json","Content-Length: "+Buffer.byteLength(payload),
    "Cookie: "+cookie+"; life-qa="+marker("cookie"),"X-CSRF-Token: "+token];
  // One and only one attempt is intentionally allowed to reach registration.
  // Its invalid invite must be denied, and the DB auth bucket must record the
  // actual unique source address, never the spoofed 192.0.2.123.
  const baseline=await rawTLS(wire("POST","/api/auth/register",[
    ...clean, "Forwarded: for=192.0.2.123;proto=http","X-Real-IP: 192.0.2.123",
    "X-Forwarded-For: 192.0.2.123","X-Forwarded-Host: evil.example.test",
    "X-Forwarded-Proto: http", "X-Life-Proxy: "+marker("proof"),
  ],payload));
  deny(baseline,[400]);
  stage="malformed headers";
  const labels=["duplicate-origin","duplicate-host","duplicate-cookie-field","duplicate-cookie-name","duplicate-csrf","duplicate-session","duplicate-idempotency","conflicting-content-length","conflicting-transfer-encoding","oversized-header","oversized-body"];
  const variants=[
    [...clean,"Origin: https://evil.example.test"],
    [...clean,"Host: evil.example.test"],
    [...clean,"Cookie: "+cookie],
    clean.map(h=>h.startsWith("Cookie:")?h+"; "+cookie:h),
    [...clean,"X-CSRF-Token: duplicate"],
    [...clean,"X-Session-Id: a","X-Session-Id: b"],
    [...clean,"Idempotency-Key: a","Idempotency-Key: b"],
    [...clean,"Content-Length: "+(Buffer.byteLength(payload)+1)],
    [...clean,"Transfer-Encoding: chunked"],
    [...clean,"X-Padding: "+"x".repeat(18000)],
    clean.map(h=>h.startsWith("Content-Length:")?"Content-Length: 32769":h),
  ];
  for (let i=0;i<variants.length;i++) {
    // Send full over-cap body; the early rejection may close the connection.
    // Finish the invalid chunk-size line so this is a parser test, not a
    // partial upload. The original unterminated body is tested separately.
    const body=i===variants.length-1?payload.padEnd(32769,"x"):i===8?payload+"\r\n":payload;
    stage="malformed "+labels[i];
    const r=reportCase(labels[i],await rawTLS(wire("POST","/api/auth/register",variants[i],body),{allowTruncated431:i===9}));
    deny(r,[0,400,403,413,431,502]);
  }
  const chunked=clean.filter(h=>!h.startsWith("Content-Length:"));
  stage="unsupported transfer coding";
  // Caddy's HTTP/1 parser returns 501 for an unsupported transfer coding.
  deny(reportCase("unsupported-coding",await rawTLS(wire("POST","/api/auth/register",[...chunked,"Transfer-Encoding: gzip, chunked"],"2\r\n{}\r\n0\r\n\r\n"))),[400,403,413,431,501,502]);
  stage="complete invalid chunk";
  deny(reportCase("complete-invalid-chunk",await rawTLS(wire("POST","/api/auth/register",[...chunked,"Transfer-Encoding: chunked"],"invalid\r\n"))));
  stage="well-framed CL TE ambiguity";
  // Go's HTTP/1 parser may normalize CL+TE by honoring chunk framing and
  // stripping CL. Never accept an authorized registration or a smuggled
  // second request: the first lacks CSRF and requests ordinary HTTP/1.1
  // persistence (no Connection: close). RFC 9112 requires closure after
  // CL+TE regardless; the appended valid request must get no second response
  // or DB hit.
  const ambiguous=clean.filter(h=>!h.startsWith("X-CSRF-Token:")&&!h.startsWith("Connection:")).concat("Transfer-Encoding: chunked");
  const framed=Buffer.byteLength(payload).toString(16)+"\r\n"+payload+"\r\n0\r\n\r\n";
  const conflict=reportCase("well-framed-conflict",await rawTLS(wire("POST","/api/auth/register",ambiguous,framed)+wire("POST","/api/auth/register",clean,payload)));
  deny(conflict,[400,403]);assert.equal(conflict.responses,1);
  assert.deepEqual(conflict.headers.get("connection")?.map(x=>x.toLowerCase()),["close"]);
  const length=conflict.headers.get("content-length");
  if(length)assert.deepEqual(length,[String(conflict.body.length)]);
  stage="HTTP1 zero conflicting framing";
  const legacy=ambiguous.concat("Connection: keep-alive");
  const legacyFirst=wire("POST","/api/auth/register",legacy,framed).replace(" HTTP/1.1\r\n"," HTTP/1.0\r\n");
  const legacyConflict=reportCase("http10-conflict",await rawTLS(legacyFirst+wire("POST","/api/auth/register",clean,payload)));
  deny(legacyConflict,[0,400,403,413,431,501,502]);
  if(legacyConflict.status!==0){
    assert.equal(legacyConflict.responses,1);
    // HTTP/1.0 defaults to close unless explicitly kept alive; no response
    // is allowed to negotiate another persistent request here.
    assert(!legacyConflict.headers.get("connection")?.some(x=>x.toLowerCase()!=="close"));
    const legacyLength=legacyConflict.headers.get("content-length");
    if(legacyLength)assert.deepEqual(legacyLength,[String(legacyConflict.body.length)]);
  }
  stage="incomplete conflicting body";
  timedBodyDeny(reportCase("incomplete-conflict",await rawTLS(wire("POST","/api/auth/register",variants[8],payload),{timeout:24500})));
  stage="slow ingress";
  // Hold a partial header/body and continuously trickle bytes. These are
  // not simple idle connection tests. Otherwise an idle timeout is enough.
  // A hard test deadline is a failure, never counted as a server rejection.
  const slowHeader="GET / HTTP/1.1\r\nHost: "+hostname+"\r\nX-Padding: ";
  const slowBody=wire("POST","/api/auth/register",clean.map(h=>h.startsWith("Content-Length:")?"Content-Length: 999":h),"{");
  const [head,body]=await Promise.all([
    rawTLS(slowHeader,{timeout:44500,trickle:"x"}),
    rawTLS(slowBody,{timeout:24500,trickle:"x"}),
  ]);
  reportCase("slow-header",head);reportCase("slow-body",body);
  deny(head,[0,400,408,431,502]);
  timedBodyDeny(body);
  assert(head.elapsed>1000&&head.elapsed<44500,"probe did not exercise a sustained ingress trickle");
  assert.equal((await rawTLS(wire("GET","/",standard))).status,200);
  // No values, headers, response body, seed, cookies or invite are printed.
  console.log("SYNTHETIC_CADDY_WIRE_PASS");
} catch(error) {
  const category=error?.message==="synthetic Caddy wire timeout"?"timeout":error?.message==="incomplete HTTP response"?"incomplete-response":error?.message==="synthetic TLS never established"?"tls":"other";
  console.error("Synthetic Caddy wire error category="+category);
  console.error("Synthetic Caddy wire gate failed at "+stage);
  process.exitCode=1;
}
