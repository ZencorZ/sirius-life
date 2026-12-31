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
function parse(raw) {
  if(!raw.length) return {status:0,headers:new Map(),body:Buffer.alloc(0)};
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
  return {status,headers,body:decodeBody(raw.subarray(sep+4),headers)};
}
function rawTLS(initial,{servername=hostname,timeout=5000,trickle}={}) {
  return new Promise((resolve,reject)=>{
    const started=Date.now();
    const socket=connect({host:target,port:443,localAddress,servername,ca,rejectUnauthorized:true,ALPNProtocols:["http/1.1"]});
    let settled=false, secure=false, t, chunks=[], size=0;
    const finish=(error)=>{
      if(settled)return;
      settled=true;clearTimeout(deadline);clearInterval(t);socket.destroy();
      if(!secure) return reject(error || new Error("synthetic TLS never established"));
      if(error && !["ECONNRESET","EPIPE"].includes(error.code)) return reject(error);
      try{resolve({...parse(Buffer.concat(chunks,size)),elapsed:Date.now()-started});}catch(e){reject(e);}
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
  assert(!r.headers.has("set-cookie") && !r.headers.has("x-life-proxy"));
}
let stage="synthetic TLS";
try {
  const positive=await rawTLS(wire("GET","/",standard));
  assert.equal(positive.status,200);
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
    const body=i===variants.length-1?payload.padEnd(32769,"x"):payload;
    const r=await rawTLS(wire("POST","/api/auth/register",variants[i],body));
    deny(r,[0,400,403,413,431,502]);
  }
  // Body framing with unsupported transfer coding or incomplete chunk-size.
  const chunked=clean.filter(h=>!h.startsWith("Content-Length:"));
  deny(await rawTLS(wire("POST","/api/auth/register",[...chunked,"Transfer-Encoding: gzip, chunked"],"2\r\n{}\r\n0\r\n\r\n")));
  deny(await rawTLS(wire("POST","/api/auth/register",[...chunked,"Transfer-Encoding: chunked"],"invalid\r\n")));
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
  deny(head,[0,400,408,431,502]);
  deny(body,[0,400,408,413,502,504]);
  assert(head.elapsed>1000&&head.elapsed<44500&&body.elapsed>1000&&body.elapsed<24500,"probe did not exercise a sustained ingress trickle");
  assert.equal((await rawTLS(wire("GET","/",standard))).status,200);
  // No values, headers, response body, seed, cookies or invite are printed.
  console.log("SYNTHETIC_CADDY_WIRE_PASS");
} catch {
  console.error("Synthetic Caddy wire gate failed at "+stage);
  process.exitCode=1;
}
