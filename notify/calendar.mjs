// 우리 하루 — Google 캘린더 완전 자동 동기화 (앱이 꺼져 있어도 GitHub Actions가 반영)
// 앱의 Google 캘린더 연동에서 '완전 자동'을 켠 사람만 대상이고, 우리 하루가 만든 일정만 고치거나 지움
import { buildSyncItems, createReconciler, hash, markers } from "../calendar-core.mjs";

const idOk = v => typeof v === "string" && v.length > 3 && v.length < 300 && v.includes("@");
export function errorCode(e) {
  if (e.stop) return "partial";
  if (["accessNotConfigured", "SERVICE_DISABLED"].includes(e.reason)) return "api_off";
  if (e.http === 429 || /rateLimit|quota/i.test(e.reason || "")) return "partial";
  if (e.http === 403 || e.http === 404) return "no_access";
  return "error";
}
/**
 * @param claim 캘린더를 이 커플 것으로 등록 (다른 커플이 이미 쓰는 캘린더면 false)
 * @returns 자리별 결과 { a: { primary: "ok", shared: "no_access", ... }, b: ... }
 */
export async function syncCouple({ code, c, call, claim = async () => true, deadline = Infinity }) {
  const on = ["a", "b"].filter(s => c.slots?.[s] && c.private?.[s]?.gcal?.on);
  const out = {}, counts = { changes: 0 }, sharedDone = {};
  const { reconcile } = createReconciler({ call, reminders: false });   // 알림 설정은 사람마다 달라서 비교하지 않음
  const check = () => { if (Date.now() > deadline) throw Object.assign(new Error("time"), { stop: true }); };
  for (const me of on) {
    const g = c.private[me].gcal, r = out[me] = {};
    const win = buildSyncItems({ privateEvents: c.private[me].events, events: c.events, plans: c.plans, me });
    const mk = await markers(code, me);
    const run = async (target, keepOld = true) => {
      const id = g[target];
      if (!idOk(id)) return;
      if (target !== "primary" && id === g.primary) return void (r[target] = "error");
      if (target === "shared" && sharedDone[id]) return void (r[target] = sharedDone[id]);
      try {
        check();
        if (!(await claim(await hash("cal:" + id)))) { r[target] = "taken"; return; }
        counts.changes += await reconcile({ id }, mk[target], win.items.filter(x => x.target === target), win, check, keepOld);
        r[target] = "ok";
      } catch (e) { r[target] = errorCode(e); }
      if (target === "shared") sharedDone[id] = r[target];
    };
    await run("shared"); await run("primary"); await run("partner", false);
  }
  return { result: out, changes: counts.changes };
}
