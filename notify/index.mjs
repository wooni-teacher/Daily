// 우리 하루 — 알림 보내기 (GitHub Actions에서 5분마다 실행)
import admin from "firebase-admin";
import { planCouple } from "./plan.mjs";
import { syncCouple } from "./calendar.mjs";
import { getToken, calendarCall } from "./google.mjs";
import { API } from "../calendar-core.mjs";

const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || "{}");
if (!sa.client_email) { console.error("FIREBASE_SERVICE_ACCOUNT 비밀값이 비어 있어요. README의 알림 설정을 확인해 주세요."); process.exit(1); }
admin.initializeApp({ credential: admin.credential.cert(sa), databaseURL: process.env.FIREBASE_DB_URL });
const db = admin.database();
const ROOT = "couplePlanner/couples";
const BAD = ["messaging/registration-token-not-registered", "messaging/invalid-registration-token", "messaging/invalid-argument"];

// 필요한 부분만 읽음 — 다짐 녹음처럼 큰 데이터를 매번 내려받으면 Firebase 무료 전송량을 금방 다 씀
const get = async p => (await db.ref(p).once("value")).val();
const NODES = ["slots", "push", "pushState", "activity", "events", "plans", "goals", "logs", "capsuleMeta"];
const PRIV = ["events", "goals", "logs", "gcal", "gcalRobot"];
async function listCodes() {
  const token = await getToken(sa, "https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email");
  const res = await fetch(`${process.env.FIREBASE_DB_URL}/${ROOT}.json?shallow=true`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`codes ${res.status}`);
  return Object.keys((await res.json()) || {});
}
async function readCouple(code) {
  const base = `${ROOT}/${code}`, c = { private: { a: {}, b: {} } };
  await Promise.all([...NODES.map(async n => { c[n] = await get(`${base}/${n}`); }),
    ...["a", "b"].flatMap(s => PRIV.map(async n => { c.private[s][n] = await get(`${base}/private/${s}/${n}`); }))]);
  for (const n of NODES) if (c[n] === null) delete c[n];
  return c;
}
const couples = {};
for (const code of await listCodes()) couples[code] = await readCouple(code);
const now = Date.now();
let total = 0;
for (const [code, c] of Object.entries(couples)) {
  if (!c || !c.slots) continue;
  const { sends, state } = planCouple(c, now);
  for (const m of sends) {
    const toks = Object.entries(c.push?.[m.slot] || {}).map(([tid, t]) => ({ tid, token: t.token })).filter(t => t.token);
    if (!toks.length) continue;
    const res = await admin.messaging().sendEachForMulticast({
      tokens: toks.map(t => t.token),
      data: { title: m.title, body: m.body, tag: m.tag || "", url: m.url || "./" },
      webpush: { headers: { Urgency: "high", TTL: "3600" } }
    });
    total += res.successCount;
    const cleanup = {};
    res.responses.forEach((r, i) => { if (!r.success && BAD.includes(r.error?.code)) cleanup[`push/${m.slot}/${toks[i].tid}`] = null; });
    if (Object.keys(cleanup).length) await db.ref(`${ROOT}/${code}`).update(cleanup);
  }
  await db.ref(`${ROOT}/${code}/pushState`).set(state);
}
console.log(`알림 ${total}건 보냄 (${new Date(now).toISOString()})`);

// ---- Google 캘린더 자동 동기화 (알림을 다 보낸 뒤 실행하므로 여기서 실패해도 알림에는 영향 없음) ----
try {
  const deadline = Date.now() + 4 * 60e3;
  let call = null, changed = 0, people = 0;
  for (const [code, c] of Object.entries(couples)) {
    if (!c.slots) continue;
    // 앱 화면에서 공유할 주소를 보여줄 수 있게 알려 둠
    for (const s of ["a", "b"]) if (c.slots[s] && c.private[s].gcalRobot !== sa.client_email) await db.ref(`${ROOT}/${code}/private/${s}/gcalRobot`).set(sa.client_email);
    if (!["a", "b"].some(s => c.slots[s] && c.private[s].gcal?.on)) continue;
    call ||= calendarCall(await getToken(sa, "https://www.googleapis.com/auth/calendar.events"), API);
    const claim = async key => {
      const ref = db.ref(`couplePlanner/gcalOwners/${key}`), owner = (await ref.once("value")).val();
      if (owner && owner !== code && couples[owner]?.slots) return false;
      if (owner !== code) await ref.set(code);
      return true;
    };
    const { result, changes } = await syncCouple({ code, c, call, claim, deadline });
    changed += changes;
    for (const [s, r] of Object.entries(result)) {
      people++;
      // 그 사이 연동을 끄거나 자리를 비웠다면 상태를 다시 만들지 않음
      if (await get(`${ROOT}/${code}/private/${s}/gcal/on`)) await db.ref(`${ROOT}/${code}/private/${s}/gcalStatus`).set({ at: Date.now(), ...r });
    }
    console.log("캘린더 상태:", Object.values(result).map(r => Object.entries(r).map(([k, v]) => `${k}=${v}`).join(" ")).join(" / "));
  }
  console.log(`캘린더 ${people}명 동기화, ${changed}건 반영`);
} catch (e) { console.error("캘린더 동기화 실패:", e.message); }
process.exit(0);
