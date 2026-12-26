/**
 * 우리 하루 — 5분 알람 (Google Apps Script)
 * GitHub의 예약 실행이 몇 시간씩 늦어져서, 5분마다 알림·캘린더 작업을 대신 깨워 줍니다.
 *
 * 1. GitHub 토큰은 이 코드에 쓰지 말고 프로젝트 설정 → 스크립트 속성에 GITHUB_TOKEN 으로 저장
 * 2. 함수 목록에서 setup 을 골라 한 번 실행
 */
const JOB = "https://api.github.com/repos/wooni-teacher/Daily/actions/workflows/notify.yml/dispatches";

function setup() {
  wake();   // 토큰이 잘못됐으면 여기서 멈추고 알려 줌
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === "wake").forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("wake").timeBased().everyMinutes(5).create();
  console.log("완료! 이제 5분마다 실행돼요.");
}

function wake() {
  const token = PropertiesService.getScriptProperties().getProperty("GITHUB_TOKEN");
  if (!token) throw new Error("스크립트 속성에 GITHUB_TOKEN을 먼저 넣어 주세요.");
  const res = UrlFetchApp.fetch(JOB, {
    method: "post", contentType: "application/json", muteHttpExceptions: true,
    headers: { Authorization: "Bearer " + token.trim(), Accept: "application/vnd.github+json" },
    payload: JSON.stringify({ ref: "main" })
  });
  const code = res.getResponseCode();
  if (code === 401) throw new Error("토큰이 틀렸거나 만료됐어요. 새로 만들어 GITHUB_TOKEN을 바꿔 주세요.");
  if (code === 403 || code === 404) throw new Error("토큰 권한을 확인해 주세요. Daily 저장소의 Actions: Read and write가 필요해요.");
  if (code >= 300) throw new Error("GitHub 응답 오류 " + code);
}
