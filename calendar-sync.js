// Daily -> Google Calendar. OAuth tokens live only in memory; never in Firebase or storage.
const CLIENT_ID = "527862457033-n8m39eir1flbc0glejohaqpdh7ns9bpo.apps.googleusercontent.com";
const SCOPES = "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly";
const TZ = "Asia/Seoul";
const API = "https://www.googleapis.com/calendar/v3";
const DAY = 86400000;
const dayDate = d => new Date(d + "T00:00:00Z");
const dateString = d => d.toISOString().slice(0, 10);
const shift = (d, n) => dateString(new Date(dayDate(d).getTime() + n * DAY));
const dateOk = d => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(dayDate(d).getTime()) && dateString(dayDate(d)) === d;
const today = () => new Intl.DateTimeFormat("sv-SE", {timeZone: TZ, year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const clockOk = t => typeof t === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t);
const entries = o => Object.entries(o || {});
const keyName = s => String(s || "").normalize("NFC").replace(/[\s\uFE0E\uFE0F]/g, "");
const matchesShared = c => ["우니❤슷하", "예슬동운의일정"].includes(keyName(c.summaryOverride || c.summary)) || ["우니❤슷하", "예슬동운의일정"].includes(keyName(c.summary));
const weekday = d => dayDate(d).getUTCDay();
const weekStart = d => shift(d, -((weekday(d) + 6) % 7));
function occurs(e, d) {
  if (d < e.date || (e.repeat?.until && d > e.repeat.until) || e.skip?.[d]) return false;
  const w = weekday(d), f = e.repeat?.freq;
  if (f === "daily") return true;
  if (f === "weekdays") return w >= 1 && w <= 5;
  if (f === "weekends") return w === 0 || w === 6;
  if (f === "weekly") {
    const days = e.repeat.days?.length ? e.repeat.days : [weekday(e.date)];
    const weeks = (dayDate(weekStart(d)) - dayDate(weekStart(e.date))) / (7 * DAY);
    return days.includes(w) && weeks % Math.max(1, +e.repeat.every || 1) === 0;
  }
  if (f === "monthly") {
    const x = dayDate(d);
    const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate();
    return x.getUTCDate() === Math.min(dayDate(e.date).getUTCDate(), last);
  }
  return d === e.date;
}
function payload(e, date, shared) {
  const p = {summary: String(e.title || "").slice(0, 512), location: String(e.place || ""), description: String(e.memo || ""),
    reminders: { useDefault: true }, visibility: shared ? "default" : "private"};
  if (clockOk(e.time)) {
    p.start = {dateTime: date + "T" + e.time + ":00+09:00", timeZone: TZ};
    if (clockOk(e.endTime) && e.endTime > e.time) p.end = {dateTime:date + "T" + e.endTime + ":00+09:00",timeZone:TZ};
    else p.end = {dateTime:new Date(new Date(p.start.dateTime).getTime()+3600000).toISOString(),timeZone:TZ};
  } else {
    p.start = {date}; p.end = {date:shift(date,1)};
  }
  return p;
}
// Only the current slot's own private/shared events go to that Google account.
// The other slot's explicitly shared events may also be copied to a separate owned calendar.
// The other slot's private path is never read.
export function buildSyncItems({privateEvents,events,plans,me}, start = today()) {
  const base = [], end = shift(start, 365), past = shift(start, -30);
  for (const [id,e] of entries(privateEvents)) if (e) base.push({id,e,target:"primary",kind:"event"});
  for (const [id,e] of entries(events)) if (e) {
    if (e.type === "together") base.push({id,e,target:"shared",kind:"event"});
    else if (e.type === "shared" && e.owner === me) base.push({id,e,target:"primary",kind:"event"});
    else if (e.type === "shared" && e.owner === (me === "a" ? "b" : "a")) base.push({id,e,target:"partner",kind:"event"});
  }
  for (const [id,e] of entries(plans)) if (e?.status === "confirmed") base.push({id,e,target:"shared",kind:"plan"});
  const out = [];
  for (const {id,e,target,kind} of base) {
    if (e.sample || !dateOk(e.date) || !String(e.title || "").trim()) continue;
    const repeating = kind === "event" && ["daily","weekdays","weekends","weekly","monthly"].includes(e.repeat?.freq);
    const add = d => out.push({ target, key: kind + ":" + id + (repeating ? ":" + d : ""), repeating, date:d, data:payload(e,d,target==="shared") });
    if (repeating) {
      for (let d = e.date > past ? e.date : past; d <= end; d = shift(d,1)) if (occurs(e,d)) add(d);
    } else add(e.date);
  }
  return {items:out,past,end};
}
const hash = async s => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))), b=>b.toString(16).padStart(2,"0")).join("");
function loadGoogle() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve,reject)=>{
    const s=document.createElement("script"); s.src="https://accounts.google.com/gsi/client"; s.async=true;
    s.onload=()=>window.google?.accounts?.oauth2 ? resolve() : reject(new Error("Google 인증을 시작할 수 없어요."));
    s.onerror=()=>reject(new Error("Google 인증 스크립트를 불러오지 못했어요."));
    document.head.append(s);
  });
}
export function createCalendarSync({getContext,onChange,notify}) {
  let token=null, expires=0, primary=null, shared=null, partner=null, session=null, active=false, busy=false, pending=false, timer=null, expiryTimer=null, oauthAttempt=0, controller=null, status="Google 계정을 연결해 주세요.", ready=false;
  const ctxKey = c=>c && c.mode==="live" ? JSON.stringify([c.code,c.me,c.uid]) : null;
  const valid = ()=>!!token && Date.now()<expires && session && ctxKey(getContext())===session;
  const state=()=>({ready,connected:valid(),active:valid()&&active,busy,primary:primary?.id||"",shared:shared?.summaryOverride||shared?.summary||"",partner:partner?.summaryOverride||partner?.summary||"",status});
  const emit = ()=>onChange?.(state());
  function clear(message="Google 계정을 연결해 주세요."){
    oauthAttempt++; clearTimeout(timer);clearTimeout(expiryTimer);controller?.abort();controller=null; token=null;expires=0;primary=null;shared=null;partner=null;session=null;active=false;pending=false;busy=false;status=message;emit();
  }
  async function load() { if (!ready) { await loadGoogle();ready=true;emit(); } }
  async function call(path,query={},method="GET",body) {
    if (!valid()) throw new Error("Google 계정을 다시 연결해 주세요.");
    const url=new URL(API+path);
    for(const [k,v] of Object.entries(query)) if(v!==undefined) url.searchParams.set(k,String(v));
    const res=await fetch(url,{method,headers:{Authorization:"Bearer "+token,...(body?{"Content-Type":"application/json"}:{})},body:body?JSON.stringify(body):undefined,signal:controller?.signal});
    if(res.status===401) {clear("연결 시간이 만료됐어요. 다시 연결해 주세요.");throw new Error(status);}
    if(!res.ok) { const err=new Error(res.status===403?"Google Calendar API 사용 설정과 접근 권한을 확인해 주세요.":"Google 캘린더 요청 실패 ("+res.status+")"); err.http=res.status;throw err; }
    return res.status===204?null:res.json();
  }
  async function pages(path,query) {
    let out=[],pageToken;
    do {const r=await call(path,{...query,pageToken});out.push(...(r.items||[]));pageToken=r.nextPageToken;} while(pageToken);
    return out;
  }
  function connect() {
    if(!ready||busy) return;
    clear("Google 계정 선택 중…");
    const context=ctxKey(getContext()); if(!context)return;
    const attempt=++oauthAttempt;busy=true;emit();
    try {
      const client=google.accounts.oauth2.initTokenClient({client_id:CLIENT_ID,scope:SCOPES,include_granted_scopes:false,
        error_callback:()=>{if(attempt===oauthAttempt) clear("계정 연결이 취소됐어요. 다시 시도해 주세요.");},
        callback:async r=>{
          if(attempt!==oauthAttempt||ctxKey(getContext())!==context)return;
          if(r.error||!r.access_token||!google.accounts.oauth2.hasGrantedAllScopes(r,...SCOPES.split(" "))) {clear("일정 및 캘린더 목록 접근 권한을 모두 허용해 주세요.");return;}
          token=r.access_token;expires=Date.now()+Math.max(0,(+r.expires_in||3600)-30)*1000;session=context;controller=new AbortController();
          expiryTimer=setTimeout(()=>clear("연결 시간이 만료됐어요. 다시 연결해 주세요."),Math.max(0,expires-Date.now()));
          try {
            const list=await pages("/users/me/calendarList",{minAccessRole:"writer",maxResults:250,showHidden:true});
            if(attempt!==oauthAttempt||!valid())return;
            primary=list.find(c=>c.primary);
            const choices=list.filter(c=>!c.primary&&matchesShared(c));
            if(!primary||choices.length!==1)throw new Error("기본 캘린더 또는 우니❤️슷하 공동 캘린더를 하나로 확인하지 못했어요. 공유 초대 및 캘린더 이름을 확인해 주세요.");
            shared=choices[0];
            // Only the signed-in account's own, separately created 이슷하 calendar is eligible.
            const partnerChoices=list.filter(c=>!c.primary&&c.id!==shared.id&&c.accessRole==="owner"&&keyName(c.summary)==="이슷하");
            partner=partnerChoices.length===1?partnerChoices[0]:null;
            busy=false;status="연결할 Google 계정과 공동 캘린더를 확인한 뒤 동기화를 시작해 주세요.";emit();
          } catch(e) {if(attempt===oauthAttempt)clear(e.message);}
        }});
      client.requestAccessToken({prompt:"select_account"});
    } catch(e) {if(attempt===oauthAttempt)clear("Google 계정 연결을 시작하지 못했어요.");}
  }
  function disconnect() {
    // Revoke this browser session's Google authorization, without altering existing calendar events.
    const old=token;clear("연결을 해제했어요. 이미 등록된 일정은 그대로 남아요.");
    if(old)try{google.accounts.oauth2.revoke(old,()=>{});}catch{}
  }
  const equalEvent=(existing,body)=>{
    const timeKey=v=>v?.date|| (v?.dateTime? new Date(v.dateTime).getTime():null);
    return existing.summary===body.summary && (existing.location||"")===body.location && (existing.description||"")===body.description &&
      timeKey(existing.start)===timeKey(body.start)&&timeKey(existing.end)===timeKey(body.end) &&
      (existing.visibility||"default")===body.visibility&&existing.reminders?.useDefault===true;
  };
  async function reconcile(cal,marker,desired,window,check,preserveOld=true) {
    const path="/calendars/"+encodeURIComponent(cal.id)+"/events";
    const existing=await pages(path,{privateExtendedProperty:"dailySync="+marker,maxResults:2500,showDeleted:false});
    check();
    const groups=new Map();
    for(const x of existing){const k=x.extendedProperties?.private?.dailyKey;if(k&&x.extendedProperties?.private?.dailySync===marker){if(!groups.has(k))groups.set(k,[]);groups.get(k).push(x);}}
    let changes=0;
    const keep=new Set();
    for(const it of desired){
      check();const k=await hash(marker+":"+it.key);keep.add(k);
      const body={...it.data,extendedProperties:{private:{dailySync:marker,dailyKey:k,dailyRepeat:it.repeating?"1":"0",dailyDate:it.date}}};
      const matches=groups.get(k)||[];
      if(matches.length){
        if(!equalEvent(matches[0],body)){await call(path+"/"+encodeURIComponent(matches[0].id),{},"PATCH",body);changes++;}
        for(const dup of matches.slice(1)){check();await call(path+"/"+encodeURIComponent(dup.id),{},"DELETE");changes++;}
      }else{
        try{await call(path,{},"POST",{...body,id:"d"+k});changes++;}
        catch(e){
          if(e.http!==409)throw e;
          // The other partner may have inserted the same shared event while we were syncing.
          const same=await pages(path,{privateExtendedProperty:"dailyKey="+k,maxResults:100,showDeleted:false});
          const own=same.find(x=>x.extendedProperties?.private?.dailySync===marker);
          if(own){if(!equalEvent(own,body)){await call(path+"/"+encodeURIComponent(own.id),{},"PATCH",body);changes++;}}
          else {await call(path,{},"POST",body);changes++;} // a deleted deterministic ID can remain reserved
        }
      }
    }
    // Never touch events not created by this Daily sync. Keep older historical recurring occurrences.
    for(const [k,group] of groups) if(!keep.has(k)){
      for(const x of group){
        check();const prop=x.extendedProperties.private;
        if(preserveOld && prop.dailyRepeat==="1" && prop.dailyDate < window.past)continue;
        await call(path+"/"+encodeURIComponent(x.id),{},"DELETE");changes++;
      }
    }
    return changes;
  }
  async function sync(){
    if(!valid()||!active)return;
    if(busy){pending=true;return;}
    busy=true;pending=false;status="일정을 동기화하고 있어요…";emit();
    const attempt=oauthAttempt,context=getContext(),key=ctxKey(context);
    const check=()=>{if(attempt!==oauthAttempt||!valid()||ctxKey(getContext())!==key)throw new Error("연결이 변경되어 동기화를 멈췄어요.");};
    try {
      const [privateEvents,events,plans]=await Promise.all([context.store.get("private/"+context.me+"/events"),context.store.get("events"),context.store.get("plans")]);
      check();
      const win=buildSyncItems({privateEvents,events,plans,me:context.me});
      const pmark=await hash("Daily-v1:"+context.code+":primary:"+context.me),smark=await hash("Daily-v1:"+context.code+":shared");
      // Shared first: removal or visibility reduction cannot be delayed by a primary-calendar error.
      let n=await reconcile(shared,smark,win.items.filter(x=>x.target==="shared"),win,check)+await reconcile(primary,pmark,win.items.filter(x=>x.target==="primary"),win,check);
      if(partner){const mark=await hash("Daily-v1:"+context.code+":partner:"+context.me);n+=await reconcile(partner,mark,win.items.filter(x=>x.target==="partner"),win,check,false);}
      check();status=(n?"동기화 완료 · "+n+"건 반영":"동기화 완료 · 변경 사항 없음")+(partner?"":" · 이슷하 캘린더 미연결");
      notify?.(status);
    }catch(e){if(attempt===oauthAttempt)status=e.message||"동기화에 실패했어요. 다시 시도해 주세요.";}
    finally{if(attempt===oauthAttempt){busy=false;emit();if(pending)queue();}}
  }
  function queue(){if(!valid()||!active)return;clearTimeout(timer);timer=setTimeout(sync,1200);}
  function start(){if(valid()&&primary&&shared&&!busy){active=true;sync();}}
  return {load,connect,disconnect,clear,state,start,sync,queue};
}
