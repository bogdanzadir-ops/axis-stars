import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createServer} from "node:net";
import {randomBytes,scryptSync} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
async function freePort(){const s=createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const port=s.address().port;await new Promise(r=>s.close(r));return port}
test("registration, survey and protected administration",async()=>{
 const dir=mkdtempSync(path.join(os.tmpdir(),"axis-test-")),port=await freePort();
 const password="test-only-long-password",salt=randomBytes(16);
 const hash=salt.toString("hex")+":"+scryptSync(password,salt,64).toString("hex");
 const origin="http://127.0.0.1:"+port;
 const child=spawn(process.execPath,["server.mjs"],{cwd:root,env:{...process.env,PORT:String(port),HOST:"127.0.0.1",DATABASE_PATH:path.join(dir,"test.sqlite"),ADMIN_PASSWORD_HASH:hash,PUBLIC_ORIGIN:"",REGISTRATION_ORIGIN:"",ADMIN_ORIGIN:"",FORMSPREE_ENDPOINT:"",TRUST_PROXY:"0"},stdio:["ignore","pipe","pipe"]});
 try{
  await Promise.race([once(child.stdout,"data"),once(child,"exit").then(()=>{throw Error("Server exited")}),new Promise((_,reject)=>setTimeout(()=>reject(Error("Startup timeout")),8000).unref())]);
  const call=(route,method="GET",data,extra={})=>fetch(origin+route,{method,headers:{...(method==="GET"?{}:{"Content-Type":"application/json",Origin:origin}),...extra},...(data===undefined?{}:{body:JSON.stringify(data)})});
  assert.equal((await call("/")).status,200);
  assert.equal((await call("/register/")).status,200);
  assert.equal((await call("/admin/")).status,200);
  assert.equal((await call("/api/admin/applications")).status,401);
  assert.equal((await call("/api/admin/login","POST",{password},{"Origin":"https://evil.example"})).status,403);
  assert.equal((await call("/api/applications","POST",{player:"Test",age:10,participation:"solo",contact:"test",consent:true})).status,400);
  const reg=await call("/api/applications","POST",{player:"Test",age:18,participation:"solo",contact:"test",consent:true});
  assert.equal(reg.status,201);const {surveyToken}=await reg.json();assert.equal(surveyToken.length,64);
  const survey={token:surveyToken,source:"Друзья",experience:"Нет"};
  assert.equal((await call("/api/survey","POST",survey)).status,200);
  assert.equal((await call("/api/survey","POST",survey)).status,409);
  assert.equal((await call("/api/admin/login","POST",{password:"wrong"})).status,401);
  const login=await call("/api/admin/login","POST",{password});assert.equal(login.status,200);
  const cookie=login.headers.get("set-cookie").split(";")[0],auth={Cookie:cookie};
  const list=await (await call("/api/admin/applications","GET",undefined,auth)).json();
  assert.equal(list.length,1);assert.equal(list[0].survey.source,"Друзья");
  assert.equal((await call("/api/admin/applications/"+list[0].id,"PATCH",{status:"accepted"},auth)).status,200);
  const ev=await (await call("/api/admin/event","GET",undefined,auth)).json();ev.date="2027-01-05";ev.time="14:30";ev.open=false;
  assert.equal((await call("/api/admin/event","PUT",ev,auth)).status,200);
  assert.equal((await (await call("/api/event")).json()).date,"2027-01-05");
  assert.equal((await call("/api/applications","POST",{player:"Test",age:18,participation:"solo",contact:"test",consent:true})).status,409);
  assert.equal((await call("/api/admin/export","GET",undefined,auth)).status,200);
  assert.equal((await call("/api/admin/logout","POST",{},auth)).status,200);
  assert.equal((await call("/api/admin/applications","GET",undefined,auth)).status,401);
 }finally{
  if(child.exitCode===null){child.kill();await once(child,"exit")}
  rmSync(dir,{recursive:true,force:true});
 }
});
