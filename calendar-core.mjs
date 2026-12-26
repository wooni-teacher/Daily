// Daily → Google Calendar: 앱과 GitHub Actions가 함께 쓰는 동기화 로직
const TZ = "Asia/Seoul";
export const API = "https://www.googleapis.com/calendar/v3";
const DAY = 86400000;
const dayDate = d => new Date(d + "T00:00:00Z");
const dateString = d => d.toISOString().slice(0, 10);
const shift = (d, n) => dateString(new Date(dayDate(d).getTime() + n * DAY));
const dateOk = d => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(dayDate(d).getTime()) && dateString(dayDate(d)) === d;
const today = () => new Intl.DateTimeFormat("sv-SE", {timeZone: TZ, year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const clockOk = t => typeof t === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t);
export const entries = o => Object.entries(o || {});
export const keyName = s => String(s || "").normalize("NFC").replace(/[\s\uFE0E\uFE0F]/g, "");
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
export const hash = async s => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))), b=>b.toString(16).padStart(2,"0")).join("");
// Shared by the browser and the scheduled GitHub Actions job (same markers and IDs, so they never duplicate each other).
export function createReconciler({call,reminders=true}) {
  async function pages(path,query) {
    let out=[],pageToken;
    do {const r=await call(path,{...query,pageToken});out.push(...(r.items||[]));pageToken=r.nextPageToken;} while(pageToken);
    return out;
  }
  async function remove(path,id) {
    try {await call(path+"/"+encodeURIComponent(id),{},"DELETE");}
    catch(e){if(e.http!==404&&e.http!==410)throw e;} // already removed by the other side
  }
  const equalEvent=(existing,body)=>{
    const timeKey=v=>v?.date|| (v?.dateTime? new Date(v.dateTime).getTime():null);
    return existing.summary===body.summary && (existing.location||"")===body.location && (existing.description||"")===body.description &&
      timeKey(existing.start)===timeKey(body.start)&&timeKey(existing.end)===timeKey(body.end) &&
      (existing.visibility||"default")===body.visibility&&(!reminders||existing.reminders?.useDefault===true);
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
        for(const dup of matches.slice(1)){check();await remove(path,dup.id);changes++;}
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
        await remove(path,x.id);changes++;
      }
    }
    return changes;
  }
  return {pages,reconcile};
}
export const markers = async (code,me) => ({primary:await hash("Daily-v1:"+code+":primary:"+me),shared:await hash("Daily-v1:"+code+":shared"),partner:await hash("Daily-v1:"+code+":partner:"+me)});
