// Real HTTPS via isolated Caddy and edge. Synthetic only, no raw error or credentials in logs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { X509Certificate, createHash, randomBytes, randomUUID } from "node:crypto";
import { request } from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
const origin="https://life.example.test";
const ca=readFileSync("/run/life-caddy/certificate");
const certificate=new X509Certificate(ca);
assert.equal(certificate.checkHost("life.example.test"),"life.example.test");
assert(Date.parse(certificate.validFrom)<=Date.now() && Date.now()<Date.parse(certificate.validTo));
const pin=createHash("sha256").update(certificate.publicKey.export({type:"spki",format:"der"})).digest("base64");
const input=readFileSync(0,"utf8").trim().split("\n");
assert(input.length===4 && /^qa_[a-f0-9]{16}_a$/.test(input[0]) && /^qa_[a-f0-9]{16}_b$/.test(input[2]) && /^[A-Za-z0-9_-]{43}$/.test(input[1]) && /^[A-Za-z0-9_-]{43}$/.test(input[3]));
let step="tls start",browser;
function probe(path="/",options={},body) {
 return new Promise((resolve,reject)=>{
  const req=request(origin+path,{ca,timeout:5000,...options},res=>{
   let bytes=0;
   res.on("data",chunk=>{bytes+=chunk.length;if(bytes>65536)req.destroy(Error("Probe response exceeds bound"));});
   res.once("end",()=>resolve({status:res.statusCode,headers:res.headers,bytes}));
  });
  req.once("error",reject);req.once("timeout",()=>req.destroy());req.end(body);
 });
}
try {
 let root;
 for(let i=0;i<30;i++) {
  root=await probe().catch(()=>null);
  if(root?.status===200) break;
  await delay(500);
 }
 assert.equal(root?.status,200);
 assert.equal(root.headers["strict-transport-security"],"max-age=31536000");
 assert.equal(root.headers["cache-control"],"no-store");
 assert.equal(root.headers["content-security-policy"],"frame-ancestors 'none'");
 assert(!root.headers["x-life-proxy"] && !root.headers["access-control-allow-origin"]);
 for(const path of ["/health/live","/health/ready","/admin","/api/admin","/api/access","/mcp"])
  assert.equal((await probe(path)).status,404);
 // Distinguish invalid TLS SNI from a valid TLS connection with an unmatched Host.
 // Caddy may give an unmatched host an empty HTTP 200 instead of a site-local 403.
 // In every case it must not provide the Life body, backend CSP, cookies or proof.
 await assert.rejects(probe("/",{servername:"wrong.example.test"}));
 for(const path of ["/","/api/auth/me"]) {
  const wrong=await probe(path,{servername:"life.example.test",headers:{host:"wrong.example.test"}});
  assert([403,421].includes(wrong.status)||(wrong.status===200 && wrong.bytes===0));
  assert(!wrong.headers["set-cookie"] && !wrong.headers["content-security-policy"] && !wrong.headers["x-life-proxy"] && !wrong.headers["access-control-allow-origin"]);
 }
 assert.equal((await probe("/",{headers:{origin:"https://wrong.example.test"}})).status,403);
 for(const headers of [{},{origin:"https://wrong.example.test"}])
  assert.equal((await probe("/api/auth/login",{method:"POST",headers:{"content-type":"application/json",...headers}},"{}")).status,403);
 assert.equal((await probe("/",{headers:{cookie:"__Host-life=a; __Host-life=b"}})).status,403);
 const excessive="x".repeat(33000);
 assert([403,413].includes((await probe("/api/auth/login",{method:"POST",headers:{origin,"content-type":"application/json","content-length":Buffer.byteLength(excessive)}},excessive)).status));
 const spoof=await probe("/",{headers:{"x-forwarded-host":"wrong.example.test","x-forwarded-for":"192.0.2.123","x-forwarded-proto":"http","x-life-proxy":"fake","forwarded":"for=192.0.2.123","x-real-ip":"192.0.2.123"}});
 assert.equal(spoof.status,200);assert(!spoof.headers["x-life-proxy"]);
 step="browser launch";
 browser=await chromium.launch({args:["--ignore-certificate-errors-spki-list="+pin]});
 async function make(i) {
  const page=await browser.newPage();
  page.setDefaultTimeout(20000);
  await page.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  await page.goto(origin);
  const login=input[2*i],token=input[2*i+1],password=randomBytes(32).toString("base64url");
  async function call(path,body,options={}) {
   return page.evaluate(async({path,body,options})=>{
    const headers={...options.headers};
    if(options.sid)headers["x-session-id"]=options.sid;
    if(body!==undefined){
      headers["content-type"]="application/json";
      if(options.csrf!==false)headers["x-csrf-token"]=(await(await fetch("/api/auth/csrf")).json()).token;
      if(options.key)headers["idempotency-key"]=options.key;
    }
    const r=await fetch(path,{method:body===undefined?"GET":"POST",headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(6000)});
    return {status:r.status,body:r.ok && r.status!==204 && r.headers.get("content-type")?.includes("json")?await r.json():null};
   },{path,body,options});
  }
  if(i===0){
   step="invite negatives";
   assert.equal((await call("/api/auth/register",{login:"uninvited_qa",password,token:randomBytes(32).toString("base64url")},{headers:{"x-forwarded-for":"192.0.2.123"}})).status,400);
   assert.equal((await call("/api/auth/register",{login:"wrong_qa",password,token})).status,400);
   assert.equal((await call("/api/auth/register",{login,password,token},{csrf:false})).status,403);
  }
  step="register "+i;
  await page.getByText("По приглашению").click();
  await page.getByLabel("Код приглашения").fill(token);
  const click=name=>page.getByRole("button",{name,exact:true}).click();
  await page.getByLabel("Логин").fill(login);
  await page.getByLabel("Пароль",{exact:true}).fill(password);
  await click("Создать аккаунт");
  await page.getByText(login+" · Сеансы").waitFor();
  await click("Выйти");
  await page.getByLabel("Логин").fill(login);
  await page.getByLabel("Пароль",{exact:true}).fill(password);
  await click("Войти");
  await page.getByText(login+" · Сеансы").waitFor();
  const me=await call("/api/auth/me");
  assert.equal(me.status,200);assert.equal(me.body.login,login);assert.equal(me.body.showAccess,false);
  const cookie=(await page.context().cookies()).find(c=>c.name==="__Host-life");
  assert(cookie?.secure && cookie.httpOnly && cookie.sameSite==="Strict" && cookie.path==="/" && cookie.domain==="life.example.test");
  // An old dev cookie carrying the exact opaque current value must not authenticate.
  if(i===0){
    const isolated=await browser.newPage();await isolated.context().addCookies([{name:"life_local",value:cookie.value,url:origin}]);
    await isolated.goto(origin);
    assert.equal(await isolated.evaluate(async()=> (await fetch("/api/auth/me")).status),401);
    await isolated.close();
    assert.equal((await call("/api/auth/register",{login,password,token})).status,400);
  }
  return {page,cookie,sid:me.body.sid, call:(path,body,options={})=>call(path,body,{sid:me.body.sid,...options})};
 }
 const a=await make(0),b=await make(1);
 step="task journal inbox isolation";
 const task={action:"create",title:"Synthetic production QA",day:"2026-01-02",show_on_calendar:true};
 const key=randomUUID();
 assert.equal((await a.call("/api/tasks",task,{key,csrf:false})).status,403);
 assert.equal((await a.call("/api/tasks",task,{key})).status,200);
 const tasks=(await a.call("/api/tasks")).body;assert.equal(tasks.length,1);
 assert.deepEqual((await b.call("/api/tasks")).body,[]);
 assert.equal((await b.call("/api/tasks",{action:"delete",id:tasks[0].id,version:tasks[0].version},{key:randomUUID()})).status,404);
 const journal={action:"create",day:"2026-01-02",text:"Synthetic QA diary",key:randomUUID(),mark:{mood:4,moodVersion:0}};
 assert.equal((await a.call("/api/journal",journal)).status,200);
 const diary=(await a.call("/api/journal")).body;
 assert.equal(diary.entries.length,1);assert.equal(diary.marks[0].mood,4);
 assert.deepEqual((await b.call("/api/journal")).body.entries,[]);
 assert.equal((await b.call("/api/journal",{action:"edit",id:diary.entries[0].id,day:journal.day,version:1,key:randomUUID(),text:"denied"})).status,404);
 const inbox={action:"create",text:"Synthetic QA inbox",key:randomUUID()};
 const added=await a.call("/api/inbox",inbox);assert.equal(added.status,200);
 assert.equal((await a.call("/api/inbox",inbox)).body.id,added.body.id);
 assert.deepEqual((await b.call("/api/inbox")).body,[]);
 assert.equal((await b.call("/api/inbox",{action:"route_task",id:added.body.id,version:1,key:randomUUID(),day:journal.day,title:"denied",show_on_calendar:true})).status,404);
 step="session revoke";
 assert.equal((await b.call("/api/auth/logout-all",{})).status,204);
 await b.page.context().addCookies([b.cookie]);
 assert.equal((await b.call("/api/tasks")).status,401);
 step="native restart and replay";
 console.log("PROD_RESTART_READY");
 let down=false,up=false;
 for(let i=0;i<180;i++){
  const r=await a.call("/api/tasks",task,{key}).catch(()=>null);
  if(!r || [502,503,504].includes(r.status))down=true;
  else{assert.equal(r.status,200);if(down){up=true;break;}}
  await delay(200);
 }
 assert(down&&up);
 assert.equal((await a.call("/api/tasks")).body.length,1);
 assert.equal((await a.call("/api/journal")).body.entries.length,1);
 assert.equal((await a.call("/api/inbox")).body.length,1);
 console.log("PRODUCTION_BROWSER_PASS");
} catch {
 console.error("QA failed at "+step);
 process.exitCode=1;
} finally { await browser?.close(); }
