"use strict";
const cfg=window.AXIS_CONFIG||{mode:"static",registrationUrl:"register/",homeUrl:"./"};
const base=document.baseURI;
const url=(path)=>new URL(path,base).href;
const page=document.body.dataset.page;
const $=(selector)=>document.querySelector(selector);
const all=(selector)=>Array.from(document.querySelectorAll(selector));
all("[data-register]").forEach(a=>{a.href=new URL(cfg.registrationUrl,base).href});
all("[data-home-section]").forEach(a=>{a.href=new URL(cfg.homeUrl,base).href+"#"+a.dataset.homeSection});
all("[data-home]").forEach(a=>{a.href=new URL(cfg.homeUrl,base).href});
if(cfg.mode==="server")all("[data-admin]").forEach(a=>{a.hidden=false;a.href=new URL(cfg.adminUrl||"admin/",base).href});
async function request(path,options={}){
 const res=await fetch(url(path),{credentials:"same-origin",...options,headers:{"Accept":"application/json",...(options.body?{"Content-Type":"application/json"}:{}),...(options.headers||{})}});
 let data={};try{data=await res.json()}catch{}
 if(!res.ok)throw new Error(data.error||"Не удалось выполнить запрос.");
 return data;
}
function notice(el,message,error=false){el.textContent=message;el.classList.toggle("error",error);el.hidden=false}
function dateLabel(date,time){
 const d=new Date(date+"T12:00:00Z");
 if(Number.isNaN(d.getTime()))return date+", "+time;
 return new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"long",year:"numeric",timeZone:"UTC"}).format(d)+", "+time;
}
let eventData=null;
async function loadEvent(){
 try{
  eventData=cfg.mode==="server"?await request("api/event"):await request("event.json");
  const mapping={"[data-event-title]":eventData.title,"[data-date]":dateLabel(eventData.date,eventData.time),"[data-venue]":eventData.venue,"[data-prize]":eventData.prize,"[data-format]":eventData.format};
  for(const [selector,value] of Object.entries(mapping))all(selector).forEach(el=>el.textContent=value);
  all("[data-map]").forEach(a=>{if(eventData.venue!=="AXIS центр, Комрат")a.href="https://www.google.com/maps/search/?api=1&query="+encodeURIComponent(eventData.venue)});
  all("[data-status]").forEach(el=>{el.textContent=eventData.open?"Регистрация открыта":"Регистрация закрыта";el.classList.toggle("closed",!eventData.open)});
  if(!eventData.open&&page==="register"){const form=$("#registration");form.hidden=true;notice($("#reg-status"),"Регистрация на этот турнир закрыта.")}
 }catch(error){
  if(page==="register"){const form=$("#registration");form.hidden=true;notice($("#reg-status"),"Не удалось загрузить турнир. Обнови страницу.",true)}
  all("[data-status]").forEach(el=>el.textContent="Статус недоступен");
 }
}
loadEvent();
if(page==="register"){
 const form=$("#registration"),participation=$("#participation"),team=$("#team-field"),status=$("#reg-status"),survey=$("#survey"),surveyForm=$("#survey-form");
 let surveyToken="",player="";
 function updateTeam(){const isTeam=participation.value==="team";team.hidden=!isTeam;form.elements.team.required=isTeam;form.elements.team.disabled=!isTeam}
 participation.addEventListener("change",updateTeam);updateTeam();
 form.addEventListener("submit",async e=>{
  e.preventDefault();const button=form.querySelector("button[type=submit]");button.disabled=true;status.hidden=true;
  const data=Object.fromEntries(new FormData(form));data.consent=!!data.consent;data.age=Number(data.age);player=String(data.player||"").trim();
  try{
   if(cfg.mode==="server"){
    const result=await request("api/applications",{method:"POST",body:JSON.stringify(data)});surveyToken=result.surveyToken;
   }else{
    const body=new FormData(form);body.set("submission_type","Регистрация");body.set("_subject","AXIS STARS — Заявка");
    const res=await fetch(cfg.formspree,{method:"POST",body,headers:{Accept:"application/json"}});if(!res.ok)throw new Error("Ошибка отправки.");
   }
   form.hidden=true;notice(status,"Заявка отправлена. Можно ответить на короткий опрос.");
   survey.hidden=false;$("#survey-title").focus();
  }catch(error){notice(status,error.message||"Не удалось отправить заявку.",true)}
  finally{button.disabled=false}
 });
 surveyForm.addEventListener("submit",async e=>{
  e.preventDefault();const button=surveyForm.querySelector("button[type=submit]"),s=$("#survey-status");button.disabled=true;s.hidden=true;
  const answers=Object.fromEntries(new FormData(surveyForm));
  try{
   if(cfg.mode==="server")await request("api/survey",{method:"POST",body:JSON.stringify({token:surveyToken,...answers})});
   else{
    const body=new FormData(surveyForm);body.set("player",player);body.set("submission_type","Опрос после регистрации");body.set("_subject","AXIS STARS — Опрос");
    const res=await fetch(cfg.formspree,{method:"POST",body,headers:{Accept:"application/json"}});if(!res.ok)throw new Error("Ошибка отправки.");
   }
   surveyForm.hidden=true;notice(s,"Спасибо! Ответы отправлены.");
  }catch(error){notice(s,error.message||"Не удалось отправить ответы.",true)}
  finally{button.disabled=false}
 });
 $("#skip-survey").addEventListener("click",()=>{survey.hidden=true;notice(status,"Заявка отправлена. Опрос пропущен.")});
}
if(page==="admin"){
 const login=$("#login-form"),dashboard=$("#dashboard"),message=$("#admin-message"),eventForm=$("#event-form"),apps=$("#applications");
 let records=[];
 const element=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=String(text);if(cls)el.className=cls;return el};
 function render(){
  const query=$("#search").value.toLocaleLowerCase("ru");apps.replaceChildren();
  const filtered=records.filter(r=>[r.player,r.team,r.contact].some(v=>String(v||"").toLocaleLowerCase("ru").includes(query)));
  $("#count").textContent="("+records.length+")";
  if(!filtered.length){apps.append(element("p","Заявок не найдено.","muted"));return}
  for(const r of filtered){
   const card=element("article",undefined,"application"),top=element("div",undefined,"app-top");
   top.append(element("h3",r.player));
   const select=element("select");select.setAttribute("aria-label","Статус заявки "+r.player);
   for(const [value,label] of [["pending","Новая"],["accepted","Принята"],["waitlist","Ожидание"]]){const o=element("option",label);o.value=value;select.append(o)}
   select.value=r.status;
   select.addEventListener("change",async()=>{select.disabled=true;try{await request("api/admin/applications/"+r.id,{method:"PATCH",body:JSON.stringify({status:select.value})});r.status=select.value;notice(message,"Статус сохранён.")}catch(error){select.value=r.status;notice(message,error.message,true)}finally{select.disabled=false}});
   top.append(select);card.append(top,element("p",r.age+" лет · "+(r.team||"Индивидуально")),element("p","Контакт: "+r.contact),element("p","Получено: "+new Date(r.createdAt).toLocaleString("ru-RU",{timeZone:"Europe/Chisinau"})));
   if(r.survey)card.append(element("p","Опрос: "+r.survey.source+" · Опыт: "+r.survey.experience,"survey-data"));
   apps.append(card);
  }
 }
 async function showDashboard(){
  const [ev,list]=await Promise.all([request("api/admin/event"),request("api/admin/applications")]);
  for(const key of ["title","date","time","venue","prize"])eventForm.elements[key].value=ev[key];
  eventForm.elements.open.checked=ev.open;records=list;render();$("#login-panel").hidden=true;dashboard.hidden=false;message.hidden=true;
 }
 if(cfg.mode!=="server"){$("#login-panel").hidden=true;notice(message,"Админка доступна на серверном размещении проекта.",true)}
 else{
  showDashboard().catch(()=>{});
  login.addEventListener("submit",async e=>{e.preventDefault();try{await request("api/admin/login",{method:"POST",body:JSON.stringify({password:login.elements.password.value})});login.reset();await showDashboard()}catch(error){notice(message,error.message,true)}});
  $("#logout").addEventListener("click",async()=>{try{await request("api/admin/logout",{method:"POST",body:"{}"});dashboard.hidden=true;$("#login-panel").hidden=false;message.hidden=true;records=[];apps.replaceChildren()}catch(error){notice(message,error.message,true)}});
  eventForm.addEventListener("submit",async e=>{e.preventDefault();const data=Object.fromEntries(new FormData(eventForm));data.open=eventForm.elements.open.checked;try{await request("api/admin/event",{method:"PUT",body:JSON.stringify(data)});notice(message,"Настройки турнира сохранены.")}catch(error){notice(message,error.message,true)}});
  $("#search").addEventListener("input",render);
 }
}
