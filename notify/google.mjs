// 서비스 계정으로 Google 접근 토큰 받기와 캘린더 호출
import { createSign } from "node:crypto";
const b64 = o => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
export async function getToken(sa, scope) {
  const now = Math.floor(Date.now() / 1000), aud = "https://oauth2.googleapis.com/token";
  const head = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iss: sa.client_email, scope, aud, iat: now, exp: now + 3600 })}`;
  const sig = createSign("RSA-SHA256").update(head).sign(sa.private_key, "base64url");
  const res = await fetch(aud, { method: "POST", signal: AbortSignal.timeout(20000), body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${sig}` }) });
  if (!res.ok) throw new Error(`token ${res.status}`);
  return (await res.json()).access_token;
}
// 오류에는 상태 코드와 이유만 담음 (공개 저장소라 실행 기록에 캘린더 주소나 일정이 남으면 안 됨)
export function calendarCall(token, API) {
  return async (path, query = {}, method = "GET", body) => {
    const url = new URL(API + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
    const res = await fetch(url, { method, signal: AbortSignal.timeout(20000), headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      const e = new Error(`calendar ${res.status}`);
      e.http = res.status; e.reason = j.error?.errors?.[0]?.reason || j.error?.status || "";
      throw e;
    }
    return res.status === 204 ? null : res.json();
  };
}
