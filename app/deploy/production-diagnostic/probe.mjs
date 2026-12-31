// Hosted synthetic topology only. No raw headers, body, credentials or URLs logged.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { request as https } from "node:https";
import { request as http } from "node:http";
import { connect } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
const origin="https://life.example.test";
const recognized=new Map([["ECONNRESET","reset"],["ECONNREFUSED","refused"],["ECONNABORTED","aborted"],["ETIMEDOUT","network-timeout"],["EHOSTUNREACH","unreachable"],["ENETUNREACH","unreachable"],["ENOTFOUND","dns"],["EAI_AGAIN","dns"]]);
let stage="initialize",serial=0;
function report(phase,leg,r){console.log(`DIAG PROBE phase=${phase} leg=${leg} status=${r.status} result=${r.result} elapsed_ms=${r.elapsed} tcp_ms=${r.tcp} tls_ms=${r.tls} headers_ms=${r.headers}`);}
function timedRequest(secure,path,headers,body,limit){
 const started=performance.now();let tcp=-1,tls=-1,head=-1,seen=false,timer,done=false;
 const elapsed=()=>Math.round(performance.now()-started);
 return new Promise(resolve=>{
  function finish(r){if(done)return;done=true;clearTimeout(timer);resolve({...r,elapsed:elapsed(),tcp,tls,headers:head});}
  const secretSafe=secure?{ca:readFileSync("/run/diagnostic/certificate"),servername:"life.example.test",rejectUnauthorized:true}:{localAddress:"172.29.42.3"};
  const options={...secretSafe,agent:false,method:body===undefined?"GET":"POST",headers};
  const url=secure?origin+path:"http://172.29.42.2:8081"+path;
  const req=(secure?https:http)(url,options,res=>{
   seen=true;head=elapsed();let bytes=0;const chunks=[];
   const invalid=()=>finish({status:0,result:"invalid-response",body:null});
   res.on("data",chunk=>{bytes+=chunk.length;if(bytes>65536){invalid();req.destroy();}else chunks.push(chunk);});
   res.once("aborted",invalid);res.once("error",invalid);
   res.once("end",()=>{let parsed=null;try{if(res.headers["content-type"]?.includes("application/json")&&bytes)parsed=JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{invalid();return;}finish({status:res.statusCode,result:"http",body:parsed,cookies:res.headers["set-cookie"]??[],cache:res.headers["cache-control"]==="no-store"});});
  });
  req.once("socket",socket=>{socket.once("connect",()=>{tcp=elapsed();});if(secure)socket.once("secureConnect",()=>{tls=elapsed();});});
  req.once("error",error=>finish({status:0,result:seen?"invalid-response":recognized.get(error?.code)??"other",body:null}));
  timer=setTimeout(()=>{finish({status:0,result:"client-timeout",body:null});req.destroy();},limit);
  req.end(body);
 });
}
function cookie(r,name){const all=r.cookies.filter(c=>c.startsWith(name+"="));assert.equal(all.length,1);const value=all[0].split(";")[0].slice(name.length+1);assert(/^[A-Za-z0-9_%.-]+$/.test(value));return name+"="+value;}
async function marker(name,value){const until=performance.now()+60000;while(performance.now()<until){try{assert.equal(readFileSync("/run/diagnostic/control/"+name,"utf8"),value+"\n");return;}catch(e){if(e.code!=="ENOENT")throw e;}await delay(100);}throw Error("marker timeout");}
async function client(){
 stage="input";const [login,token]=readFileSync(0,"utf8").trim().split("\n");assert(/^qa_[a-f0-9]{16}_a$/.test(login)&&/^[A-Za-z0-9_-]{43}$/.test(token));
 stage="tls root baseline";let root;for(let i=0;i<20;i++){root=await timedRequest(true,"/",{},undefined,6000);if(root.status===200)break;await delay(250);}report("baseline","https-root",root);assert.equal(root.status,200);assert(root.cache);
 stage="register";const csrf=await timedRequest(true,"/api/auth/csrf",{},undefined,6000);assert.equal(csrf.status,200);assert(typeof csrf.body?.token==="string");const payload=JSON.stringify({login,token,password:randomBytes(32).toString("base64url")});const registered=await timedRequest(true,"/api/auth/register",{origin,cookie:cookie(csrf,"__Host-life-csrf"),"x-csrf-token":csrf.body.token,"content-type":"application/json","content-length":Buffer.byteLength(payload)},payload,6000);assert.equal(registered.status,204);const session=cookie(registered,"__Host-life");const me=await timedRequest(true,"/api/auth/me",{cookie:session},undefined,6000);assert.equal(me.status,200);assert.equal(me.body.login,login);assert(typeof me.body.sid==="string");const auth={cookie:session,"x-session-id":me.body.sid,"cache-control":"no-store"};
 const task=()=>"/api/tasks?ci_diag_probe="+(++serial);
 stage="authenticated baseline";const baseline=await timedRequest(true,task(),auth,undefined,6000);report("baseline","https-auth",baseline);assert.equal(baseline.status,200);assert(baseline.cache);assert.deepEqual(baseline.body,[]);console.log("DIAG CLIENT_READY");
 stage="verified stop marker";await marker("stopped","STOPPED");stage="outage capture";const [downRoot,downAuth]=await Promise.all([timedRequest(true,"/?ci_diag_probe="+(++serial),{},undefined,25000),timedRequest(true,task(),auth,undefined,25000)]);report("down","https-root",downRoot);report("down","https-auth",downAuth);console.log("DIAG CLIENT_DOWN_COMPLETE");
 stage="verified start marker";await marker("started","STARTED");stage="recovery capture";const until=performance.now()+60000;let recovered;while(performance.now()<until){const remaining=Math.floor(until-performance.now());if(remaining<=0)break;recovered=await timedRequest(true,task(),auth,undefined,Math.min(25000,remaining));report("recovery","https-auth",recovered);if(recovered.status===200){assert(recovered.cache);assert.deepEqual(recovered.body,[]);console.log("DIAG CLIENT_RECOVERY_COMPLETE");return;}if(![0,502,503,504].includes(recovered.status))throw Error("unexpected recovery status");await delay(500);}throw Error("recovery not observed");
}
function tcp(host,port,localAddress,limit){const start=performance.now();return new Promise(resolve=>{let done=false;const socket=connect({host,port,localAddress});const finish=result=>{if(done)return;done=true;clearTimeout(timer);socket.destroy();resolve({status:0,result,elapsed:Math.round(performance.now()-start),tcp:result==="connected"?Math.round(performance.now()-start):-1,tls:-1,headers:-1});};const timer=setTimeout(()=>finish("client-timeout"),limit);socket.once("connect",()=>finish("connected"));socket.once("error",e=>finish(recognized.get(e?.code)??"other"));});}
async function peer(phase){assert(["baseline","down","recovery"].includes(phase));const results=await Promise.all([tcp("172.29.43.2",443,"172.29.43.2",8000),tcp("172.29.42.2",8081,"172.29.42.3",8000),timedRequest(false,"/?ci_diag_probe=1",{host:"life.example.test","x-forwarded-proto":"https","x-forwarded-for":"192.0.2.1"},undefined,25000)]);for(const [i,leg] of ["caddy-listener","edge-tcp","edge-http"].entries())report(phase,leg,results[i]);if(phase==="baseline"){assert.equal(results[0].result,"connected");assert.equal(results[1].result,"connected");assert.equal(results[2].status,200);}}
try{const mode=process.argv[2];assert(mode==="client"||mode==="peer");console.log(`DIAG PROXY_ENV role=${mode} http=${+Boolean(process.env.HTTP_PROXY||process.env.http_proxy)} https=${+Boolean(process.env.HTTPS_PROXY||process.env.https_proxy)} all=${+Boolean(process.env.ALL_PROXY||process.env.all_proxy)} node=${+Boolean(process.env.NODE_USE_ENV_PROXY)}`);if(mode==="client")await client();else await peer(process.argv[3]);}catch{console.error("DIAG failed at "+stage);process.exitCode=1;}
