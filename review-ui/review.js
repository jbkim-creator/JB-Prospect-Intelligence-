const el = id => document.getElementById(id);
const project = "https://qydiivrneuhzrhpbmbei.supabase.co";
const endpoint = project + "/functions/v1/jbro-active-reply-review";
const apiKey = "sb_publishable_h8gqnHGUb4nSCEXA6xZkxg_uNFzDw4Y";
let session;
let review;
let busy = false;

function controls() {
  for (const field of el("form").elements) field.disabled = busy;
  el("signOut").disabled = busy;
  el("confirm").disabled = busy;
  el("approve").disabled = busy || !review || !el("confirm").checked;
}

function reset() {
  review = undefined;
  el("review").hidden = true;
  el("confirm").checked = false;
  controls();
}

async function request(body) {
  const response = await fetch(endpoint, {
    method: "POST", redirect: "error", cache: "no-store",
    headers: { authorization: "Bearer " + session, apikey: apiKey, "content-type": "application/json" },
    body: JSON.stringify({ draft_id: el("draft").value.trim(), source_message_id: el("source").value.trim(), ...body }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.decision ?? "요청 실패");
  return data;
}

el("login").addEventListener("submit", async event => {
  event.preventDefault();
  el("signIn").disabled = true;
  const credentials = { email: el("email").value.trim(), password: el("password").value };
  el("password").value = "";
  el("authStatus").textContent = "운영자 세션을 확인하고 있습니다.";
  try {
    const response = await fetch(project + "/auth/v1/token?grant_type=password", {
      method: "POST", redirect: "error", cache: "no-store",
      headers: { apikey: apiKey, "content-type": "application/json" }, body: JSON.stringify(credentials),
    });
    if (!response.ok) throw new Error("운영자 로그인에 실패했습니다.");
    session = (await response.json()).access_token;
    if (typeof session !== "string" || !session) throw new Error("운영자 로그인에 실패했습니다.");
    const result = await request({ action: "verify_operator" });
    if (result.decision !== "operator_verified") throw new Error("운영자 권한을 확인할 수 없습니다.");
    const oauth = result.send_oauth === "refresh_scope_mailbox_verified"
      ? "Gmail 토큰 갱신·발송 범위·메일함 확인 완료" : result.send_oauth;
    el("authStatus").textContent = "운영자 확인 완료 · " + oauth;
    el("login").hidden = true;
    el("form").hidden = false;
    el("signOut").hidden = false;
  } catch (error) {
    session = undefined;
    el("authStatus").textContent = error.message;
  } finally {
    el("signIn").disabled = false;
  }
});
el("signOut").addEventListener("click", () => {
  session = undefined;
  reset();
  el("form").reset();
  el("form").hidden = true;
  el("signOut").hidden = true;
  el("login").hidden = false;
  el("status").textContent = "";
  el("authStatus").textContent = "";
});
el("signIn").disabled = false;

el("form").addEventListener("input", () => { reset(); el("status").textContent = ""; });
el("confirm").addEventListener("change", controls);
el("form").addEventListener("submit", async event => {
  event.preventDefault();
  if (busy) return;
  reset();
  busy = true;
  controls();
  el("status").textContent = "Gmail 원본을 확인하고 있습니다.";
  try {
    const data = await request({ action: "preview" });
    if (data.decision !== "review_pending") throw new Error("검토 요청을 확인할 수 없습니다.");
    review = data;
    el("details").textContent = [
      "보낸 사람  " + data.envelope.from,
      "받는 사람  " + data.envelope.to.join(", "),
      "제목  " + data.envelope.subject,
      "부모 메시지  " + data.parent_message_id,
      "만료  " + new Date(data.expires_at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) + " (KST)",
      "전체 SHA-256  " + data.payload_sha256,
      "Gmail 원본 MIME SHA-256  " + data.raw_sha256,
      "첨부  " + (data.attachments.length ? "" : "없음"),
      ...data.attachments.map(file => file.filename + " (" + file.size + " bytes) " + file.sha256),
    ].join("\n");
    el("plain").textContent = data.plain ?? "";
    el("plain").hidden = !data.plain;
    el("html").hidden = !data.html_source;
    el("htmlSource").textContent = data.html_source ?? "";
    el("original").href = "https://mail.google.com/mail/u/?authuser=jbkim%40jbrocap.com#all/" +
      encodeURIComponent(data.draft_message_id);
    el("review").hidden = false;
    el("status").textContent = "";
  } catch (error) {
    el("status").textContent = error.message;
  } finally {
    busy = false;
    controls();
  }
});

el("approve").addEventListener("click", async () => {
  if (busy || !review || !el("confirm").checked) return;
  busy = true;
  controls();
  try {
    const data = await request({ action: "approve_and_reserve", request_id: review.request_id,
      payload_sha256: review.payload_sha256, confirmation: "APPROVE_EXACT_PAYLOAD_AND_RESERVE" });
    if (data.decision !== "reserved" || typeof data.event_id !== "string") {
      throw new Error("예약 완료를 확인할 수 없습니다.");
    }
    el("status").textContent = "예약 완료. Gmail 발송은 실행되지 않았습니다. 승인 이벤트 " + data.event_id;
  } catch (error) {
    el("status").textContent = "예약 결과  " + error.message;
  } finally {
    busy = false;
    reset();
  }
});
