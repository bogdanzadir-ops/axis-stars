import http from "node:http";
import {DatabaseSync} from "node:sqlite";
import {randomBytes,createHash,scryptSync,timingSafeEqual} from "node:crypto";
import {existsSync,readFileSync,mkdirSync,statSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
const root=path.dirname(fileURLToPath(import.meta.url));
if(existsSync(path.join(root,".env")))process.loadEnvFile(path.join(root,".env"));
const port=Number(process.env.PORT||3000),host=process.env.HOST||"127.0.0.1";
const origins=[process.env.PUBLIC_ORIGIN,process.env.REGISTRATION_ORIGIN,process.env.ADMIN_ORIGIN].map(v=>v?new URL(v).origin:"");
if(origins.some(o=>o&&(!o.startsWith("https://")&&!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o))))throw Error("Use HTTPS origins outside localhost");
const [publicOrigin,registrationOrigin,adminOrigin]=origins;
const passwordHash=process.env.ADMIN_PASSWORD_HASH||"";
if(!/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(passwordHash))throw Error("Run node scripts/setup.mjs to configure the admin password");
const [salt,expected]=passwordHash.split(":");
const expectedBuffer=Buffer.from(expected,"hex");
const dbPath=path.resolve(root,process.env.DATABASE_PATH||"data/axis.sqlite");
mkdirSync(path.dirname(dbPath),{recursive:true});
const db=new DatabaseSync(dbPath);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1),data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS applications(
 id INTEGER PRIMARY KEY AUTOINCREMENT,player TEXT NOT NULL,age INTEGER NOT NULL,participation TEXT NOT NULL,
 team TEXT NOT NULL,contact TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',created_at TEXT NOT NULL,
 survey_hash TEXT UNIQUE,survey TEXT);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY AUTOINCREMENT,application_id INTEGER NOT NULL,
 kind TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_at INTEGER NOT NULL,delivered INTEGER NOT NULL DEFAULT 0,
 FOREIGN KEY(application_id) REFERENCES applications(id));`);
db.prepare("INSERT OR IGNORE INTO settings(id,data) VALUES(1,?)").run(readFileSync(path.join(root,"public/event.json"),"utf8"));
const hash=s=>createHash("sha256").update(s).digest("hex");
const token=()=>randomBytes(32).toString("hex");
const event=()=>JSON.parse(db.prepare("SELECT data FROM settings WHERE id=1").get().data);
const notification=process.env.FORMSPREE_ENDPOINT||"";
if(notification&&!/^https:\/\/formspree\.io\/f\/[a-zA-Z0-9]+$/.test(notification))throw Error("Invalid FORMSPREE_ENDPOINT");
const limits=new Map();
function limited(key,max,windowMs){
 const now=Date.now();let item=limits.get(key);
 if(!item||item.until<now){item={n:0,until:now+windowMs};limits.set(key,item)}
 item.n++;return item.n>max;
}
setInterval(()=>{const now=Date.now();for(const [k,v] of limits)if(v.until<now)limits.delete(k);db.prepare("DELETE FROM sessions WHERE expires<?").run(now)},60000).unref();
function ip(req){return process.env.TRUST_PROXY==="1"?String(req.headers["x-forwarded-for"]||req.socket.remoteAddress).split(",")[0].trim():req.socket.remoteAddress}
function reply(res,status,data,extra={}){
 const body=JSON.stringify(data);
 res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...extra});res.end(body);
}
function fail(status,message){const e=new Error(message);e.status=status;throw e}
async function readJson(req){
 if(!String(req.headers["content-type"]||"").startsWith("application/json"))fail(415,"Ожидается JSON.");
 let size=0;const chunks=[];
 for await(const chunk of req){size+=chunk.length;if(size>16384)fail(413,"Слишком большой запрос.");chunks.push(chunk)}
 try{const obj=JSON.parse(Buffer.concat(chunks).toString("utf8"));if(!obj||typeof obj!=="object"||Array.isArray(obj))throw Error();return obj}catch{fail(400,"Некорректный запрос.")}
}
function field(value,label,max){
 if(typeof value!=="string")fail(400,"Проверь поле «"+label+"».");
 const s=value.trim();if(!s||s.length>max||/[\u0000-\u001f\u007f]/.test(s))fail(400,"Проверь поле «"+label+"».");return s;
}
function requestOrigin(req){
 const raw=req.headers.host||"";if(!/^[a-zA-Z0-9.\-:\[\]]+$/.test(raw))fail(400,"Некорректный хост.");
 const known=origins.filter(Boolean);
 const matched=known.find(o=>new URL(o).host.toLowerCase()===raw.toLowerCase());
 if(matched)return matched;
 if(!known.length&&/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(raw))return "http://"+raw;
 fail(421,"Неизвестный хост.");
}
function checkOrigin(req,origin){
 if(req.headers.origin!==origin)fail(403,"Запрос с другого сайта отклонён.");
}
function requireAdminHost(origin){if(adminOrigin&&origin!==adminOrigin)fail(404,"Страница не найдена.")}
function session(req){
 const cookie=String(req.headers.cookie||"").split(";").map(s=>s.trim()).find(s=>s.startsWith("axis_session="));
 const value=cookie?.slice(13);if(!value||!/^[a-f0-9]{64}$/.test(value))return false;
 return !!db.prepare("SELECT 1 FROM sessions WHERE token_hash=? AND expires>?").get(hash(value),Date.now());
}
function requireSession(req){if(!session(req))fail(401,"Войди в панель организатора.")}
function cookie(value,origin,age){return "axis_session="+value+"; Path=/; HttpOnly; SameSite=Strict; Max-Age="+age+(origin.startsWith("https://")?"; Secure":"")}
function application(row){
 return {id:row.id,player:row.player,age:row.age,participation:row.participation,team:row.team,contact:row.contact,status:row.status,createdAt:row.created_at,survey:row.survey?JSON.parse(row.survey):null};
}
function queue(id,kind){if(notification)db.prepare("INSERT INTO outbox(application_id,kind,next_at) VALUES(?,?,?)").run(id,kind,Date.now())}
let sending=false;
async function sendNotifications(){
 if(!notification||sending)return;sending=true;
 try{
  const jobs=db.prepare("SELECT * FROM outbox WHERE delivered=0 AND next_at<=? AND attempts<8 ORDER BY id LIMIT 10").all(Date.now());
  for(const job of jobs){
   const row=db.prepare("SELECT * FROM applications WHERE id=?").get(job.application_id);if(!row)continue;
   const payload={...application(row),submission_type:job.kind,_subject:"AXIS STARS — "+job.kind};
   try{
    const res=await fetch(notification,{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify(payload),signal:AbortSignal.timeout(10000)});
    if(!res.ok)throw Error("Delivery failed");
    db.prepare("UPDATE outbox SET delivered=1,attempts=attempts+1 WHERE id=?").run(job.id);
   }catch{
    db.prepare("UPDATE outbox SET attempts=attempts+1,next_at=? WHERE id=?").run(Date.now()+Math.min(3600000,30000*2**job.attempts),job.id);
   }
  }
 }finally{sending=false}
}
setInterval(()=>sendNotifications().catch(()=>{}),30000).unref();
const mime={".html":"text/html; charset=utf-8",".css":"text/css; charset=utf-8",".js":"text/javascript; charset=utf-8",".json":"application/json; charset=utf-8",".svg":"image/svg+xml",".jpg":"image/jpeg",".webp":"image/webp",".ttf":"font/ttf",".txt":"text/plain; charset=utf-8"};
const publicDir=path.join(root,"public");
function csvCell(v){let s=String(v??"");if(/^[\s]*[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"'}
const server=http.createServer(async(req,res)=>{
 res.setHeader("X-Content-Type-Options","nosniff");
 res.setHeader("Referrer-Policy","strict-origin-when-cross-origin");
 res.setHeader("X-Frame-Options","DENY");
 res.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
 try{
  const origin=requestOrigin(req),u=new URL(req.url,origin),p=u.pathname,method=req.method;
  if(p.startsWith("/api/admin")||p.startsWith("/admin"))requireAdminHost(origin);
  if(method!=="GET"&&method!=="HEAD")checkOrigin(req,origin);
  if(p==="/config.js"&&method==="GET"){
   const config={mode:"server",homeUrl:publicOrigin?publicOrigin+"/":"./",registrationUrl:registrationOrigin?registrationOrigin+"/":"register/",adminUrl:adminOrigin?adminOrigin+"/":"admin/"};
   res.writeHead(200,{"Content-Type":"text/javascript; charset=utf-8","Cache-Control":"no-store"});res.end("window.AXIS_CONFIG="+JSON.stringify(config)+";");return;
  }
  if(p==="/api/event"&&method==="GET"){reply(res,200,event());return}
  if(p==="/api/applications"&&method==="POST"){
   if(registrationOrigin&&origin!==registrationOrigin)fail(404,"Используй страницу регистрации.");
   if(limited("register:"+ip(req),15,600000))fail(429,"Слишком много попыток. Попробуй позже.");
   if(!event().open)fail(409,"Регистрация закрыта.");
   const d=await readJson(req),player=field(d.player,"ник",24),contact=field(d.contact,"контакт",80),age=Number(d.age);
   if(!Number.isInteger(age)||age<12||age>20||d.consent!==true||!["solo","team"].includes(d.participation))fail(400,"Проверь возраст, состав и согласие.");
   const team=d.participation==="team"?field(d.team,"команда",40):"";
   const surveyToken=token();
   const result=db.prepare("INSERT INTO applications(player,age,participation,team,contact,created_at,survey_hash) VALUES(?,?,?,?,?,?,?)").run(player,age,d.participation,team,contact,new Date().toISOString(),hash(surveyToken));
   queue(Number(result.lastInsertRowid),"Регистрация");sendNotifications().catch(()=>{});
   reply(res,201,{ok:true,surveyToken});return;
  }
  if(p==="/api/survey"&&method==="POST"){
   if(registrationOrigin&&origin!==registrationOrigin)fail(404,"Используй страницу регистрации.");
   if(limited("survey:"+ip(req),30,600000))fail(429,"Слишком много попыток. Попробуй позже.");
   const d=await readJson(req);if(typeof d.token!=="string"||!/^[a-f0-9]{64}$/.test(d.token))fail(400,"Некорректный опрос.");
   const row=db.prepare("SELECT id,survey FROM applications WHERE survey_hash=?").get(hash(d.token));
   if(!row||row.survey)fail(409,"Опрос уже отправлен или недоступен.");
   const source=field(d.source,"источник",40),experience=field(d.experience,"опыт",20);
   const survey={source,experience};db.prepare("UPDATE applications SET survey=?,survey_hash=NULL WHERE id=?").run(JSON.stringify(survey),row.id);
   queue(row.id,"Опрос");sendNotifications().catch(()=>{});reply(res,200,{ok:true});return;
  }
  if(p==="/api/admin/login"&&method==="POST"){
   if(limited("login:"+ip(req),8,900000))fail(429,"Слишком много попыток. Попробуй позже.");
   const d=await readJson(req);const password=typeof d.password==="string"?d.password:"";
   if(password.length>256)fail(401,"Неверный пароль.");
   const actual=scryptSync(password,Buffer.from(salt,"hex"),64);
   if(!timingSafeEqual(actual,expectedBuffer))fail(401,"Неверный пароль.");
   const value=token();db.prepare("INSERT INTO sessions(token_hash,expires) VALUES(?,?)").run(hash(value),Date.now()+28800000);
   reply(res,200,{ok:true},{"Set-Cookie":cookie(value,origin,28800)});return;
  }
  if(p.startsWith("/api/admin/")){
   requireSession(req);
   if(p==="/api/admin/logout"&&method==="POST"){
    const c=String(req.headers.cookie||"").split(";").map(s=>s.trim()).find(s=>s.startsWith("axis_session="));
    if(c)db.prepare("DELETE FROM sessions WHERE token_hash=?").run(hash(c.slice(13)));
    reply(res,200,{ok:true},{"Set-Cookie":cookie("",origin,0)});return;
   }
   if(p==="/api/admin/event"&&method==="GET"){reply(res,200,event());return}
   if(p==="/api/admin/event"&&method==="PUT"){
    const d=await readJson(req),date=field(d.date,"дата",10),time=field(d.time,"время",5);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date+"T00:00:00Z"))||new Date(date+"T00:00:00Z").toISOString().slice(0,10)!==date||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)||typeof d.open!=="boolean")fail(400,"Проверь дату и время.");
    const next={...event(),title:field(d.title,"название",70),date,time,venue:field(d.venue,"место",100),prize:field(d.prize,"приз",40),open:d.open};
    db.prepare("UPDATE settings SET data=? WHERE id=1").run(JSON.stringify(next));reply(res,200,next);return;
   }
   if(p==="/api/admin/applications"&&method==="GET"){reply(res,200,db.prepare("SELECT * FROM applications ORDER BY id DESC LIMIT 5000").all().map(application));return}
   const match=p.match(/^\/api\/admin\/applications\/(\d+)$/);
   if(match&&method==="PATCH"){
    const d=await readJson(req);if(!["pending","accepted","waitlist"].includes(d.status))fail(400,"Некорректный статус.");
    const result=db.prepare("UPDATE applications SET status=? WHERE id=?").run(d.status,Number(match[1]));if(!result.changes)fail(404,"Заявка не найдена.");
    reply(res,200,{ok:true});return;
   }
   if(p==="/api/admin/export"&&method==="GET"){
    const rows=db.prepare("SELECT * FROM applications ORDER BY id DESC").all().map(application);
    const lines=[["ID","Ник","Возраст","Команда","Контакт","Статус","Дата","Опрос"].map(csvCell).join(",")];
    for(const r of rows)lines.push([r.id,r.player,r.age,r.team||"Индивидуально",r.contact,r.status,r.createdAt,r.survey?JSON.stringify(r.survey):""].map(csvCell).join(","));
    res.writeHead(200,{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="axis-applications.csv"',"Cache-Control":"no-store"});res.end("\ufeff"+lines.join("\r\n"));return;
   }
   fail(404,"Запрос не найден.");
  }
  if(p.startsWith("/api/"))fail(404,"Запрос не найден.");
  if(method!=="GET"&&method!=="HEAD")fail(405,"Метод не поддерживается.");
  if(registrationOrigin&&origin!==registrationOrigin&&(p==="/register"||p.startsWith("/register/"))){res.writeHead(302,{"Location":registrationOrigin+"/","Cache-Control":"no-store"});res.end();return;}
  let relative=decodeURIComponent(p).replace(/^\/+/,"");
  if(origin===adminOrigin&&adminOrigin&&relative==="")relative="admin/index.html";
  else if(origin===registrationOrigin&&registrationOrigin&&relative==="")relative="register/index.html";
  else if(!relative||relative.endsWith("/"))relative+="index.html";
  const file=path.resolve(publicDir,relative);
  if(!file.startsWith(publicDir+path.sep)||!existsSync(file)||!statSync(file).isFile()||!mime[path.extname(file)])fail(404,"Страница не найдена.");
  res.writeHead(200,{"Content-Type":mime[path.extname(file)],"Cache-Control":path.extname(file)===".html"?"no-cache":"public, max-age=3600"});
  res.end(method==="HEAD"?undefined:readFileSync(file));
 }catch(e){
  if(!e.status)console.error("Request error:",e.message);
  if(!res.headersSent)reply(res,e.status||500,{error:e.status?e.message:"Внутренняя ошибка."});else res.end();
 }
});
server.listen(port,host,()=>console.log("AXIS STARS listening on "+host+":"+port));
