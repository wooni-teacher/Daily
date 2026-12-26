import {API,keyName,markers,buildSyncItems,createReconciler} from "./calendar-core.mjs?v=3";
// Daily -> Google Calendar. OAuth tokens live only in memory; never in Firebase or storage.
const CLIENT_ID = "527862457033-n8m39eir1flbc0glejohaqpdh7ns9bpo.apps.googleusercontent.com";
const SCOPES = "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly";
const ACL_SCOPE = "https://www.googleapis.com/auth/calendar.acls";
const matchesShared = c => ["우니❤슷하", "예슬동운의일정"].includes(keyName(c.summaryOverride || c.summary)) || ["우니❤슷하", "예슬동운의일정"].includes(keyName(c.summary));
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
  const {pages,reconcile}=createReconciler({call});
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
            // Otherwise a calendar named after the partner in Daily is used.
            const named=n=>n?list.filter(c=>!c.primary&&c.id!==shared.id&&c.accessRole==="owner"&&keyName(c.summary)===n):[];
            let partnerChoices=named("이슷하"); if(!partnerChoices.length)partnerChoices=named(keyName(getContext().partnerName));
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
      const mk=await markers(context.code,context.me);
      // Shared first: removal or visibility reduction cannot be delayed by a primary-calendar error.
      let n=await reconcile(shared,mk.shared,win.items.filter(x=>x.target==="shared"),win,check)+await reconcile(primary,mk.primary,win.items.filter(x=>x.target==="primary"),win,check);
      if(partner){n+=await reconcile(partner,mk.partner,win.items.filter(x=>x.target==="partner"),win,check,false);}
      check();status=(n?"동기화 완료 · "+n+"건 반영":"동기화 완료 · 변경 사항 없음")+(partner?"":" · 상대 공유 일정용 캘린더 미연결");
      notify?.(status);
    }catch(e){if(attempt===oauthAttempt)status=e.message||"동기화에 실패했어요. 다시 시도해 주세요.";}
    finally{if(attempt===oauthAttempt){busy=false;emit();if(pending)queue();}}
  }
  function queue(){if(!valid()||!active)return;clearTimeout(timer);timer=setTimeout(sync,1200);}
  function start(){if(valid()&&primary&&shared&&!busy){active=true;sync();}}
  const targets=()=>valid()&&primary&&shared?{primary:primary.id,shared:shared.id,partner:partner?.id||null}:null;
  // Lets the scheduled job write to these calendars. A separate, short-lived permission, asked only when automatic sync is turned on.
  function shareWith(robot) {
    const t=targets(); if(!t)return Promise.reject(new Error("Google 계정을 다시 연결해 주세요."));
    return new Promise((resolve,reject)=>{
      google.accounts.oauth2.initTokenClient({client_id:CLIENT_ID,scope:ACL_SCOPE,include_granted_scopes:false,login_hint:t.primary,
        error_callback:()=>reject(new Error("권한 창이 닫혔어요. 다시 누르거나 아래 '직접 공유하기'를 이용해 주세요.")),
        callback:async r=>{
          if(r.error||!r.access_token||!google.accounts.oauth2.hasGrantedAllScopes(r,ACL_SCOPE))return reject(new Error("캘린더 공유 권한을 허용해 주세요. 어려우면 아래 '직접 공유하기'를 이용해 주세요."));
          const out={};
          try {
            for(const [k,id] of Object.entries(t)) if(id){
              const res=await fetch(API+"/calendars/"+encodeURIComponent(id)+"/acl?sendNotifications=false",{method:"POST",headers:{Authorization:"Bearer "+r.access_token,"Content-Type":"application/json"},body:JSON.stringify({role:"writer",scope:{type:"user",value:robot}})});
              out[k]=res.ok;
            }
          } catch {return reject(new Error("인터넷 연결을 확인한 뒤 다시 시도해 주세요."));}
          if(!out.primary)return reject(new Error("내 캘린더를 공유하지 못했어요. 연결한 것과 같은 Google 계정을 골라 주세요."));
          resolve(out);
        }}).requestAccessToken({prompt:""});
    });
  }
  return {targets,shareWith,load,connect,disconnect,clear,state,start,sync,queue};
}
