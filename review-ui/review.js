import { renderCash } from "./cash.js";
const el = id => document.getElementById(id);
const project = "https://qydiivrneuhzrhpbmbei.supabase.co";
const endpoint = project + "/functions/v1/jbro-active-reply-review";
const diagnosticEndpoint = project + "/functions/v1/jbro-admin-gmail/diagnostic";
let diagnosticRequest = 0;
const apiKey = "sb_publishable_h8gqnHGUb4nSCEXA6xZkxg_uNFzDw4Y";
let session;
let review;
let busy = false;
let candidates = [];
let pageToken = null;
let expiryTimer;
let reviewVerified = false;
let cashLoad = 0;
const expiredNotice = "검토 요청이 만료되었습니다. 재검토가 필요합니다.";

function controls() {
  for (const field of el("form").elements) field.disabled = busy;
  el("candidate").disabled = busy || candidates.length === 0;
  el("signOut").disabled = busy;
  el("confirm").disabled = busy;
  el("approve").disabled = busy || !review || !el("confirm").checked;
}

function reset() {
  clearTimeout(expiryTimer);
  review = undefined;
  el("review").hidden = true;
  el("confirm").checked = false;
  controls();
}

function expire() {
  reset();
  el("status").textContent = expiredNotice;
}

async function loadCandidates(nextPage = false) {
  if (busy || !session) return;
  busy = true;
  controls();
  el("candidateStatus").textContent = "Gmail 검토 후보를 찾고 있습니다.";
  try {
    const data = await request({ action: "list_review_candidates", page_token: nextPage ? pageToken : null });
    if (data.decision !== "review_candidates") throw new Error("후보 응답을 확인할 수 없습니다.");
    candidates = data.candidates;
    pageToken = data.next_page_token;
    el("more").hidden = !pageToken;
    el("candidate").replaceChildren(new Option("초안 선택", ""));
    candidates.forEach((candidate, index) => {
      el("candidate").add(new Option(candidate.subject + " · " + candidate.recipient, String(index)));
    });
    el("candidateStatus").textContent = candidates.length ? "검토할 초안을 선택하세요." : "이 페이지에 검토 후보가 없습니다.";
  } catch {
    el("candidateStatus").textContent = "후보를 불러올 수 없습니다. 다시 시도하거나 ID를 직접 입력하세요.";
  } finally {
    busy = false;
    controls();
  }
}

el("find").addEventListener("click", () => loadCandidates());
el("more").addEventListener("click", () => loadCandidates(true));
el("candidate").addEventListener("change", () => {
  const candidate = candidates[el("candidate").value];
  el("draft").value = candidate?.draft_id ?? "";
  el("source").value = candidate?.source_message_id ?? "";
});

function cashSelected() {
  return location.hash === "#cash";
}

async function loadCash() {
  const load = ++cashLoad;
  const status = el("cashStatus");
  el("cashRefresh").disabled = true;
  status.textContent = "Supabase 거래 원장을 조회 중입니다.";
  const content = el("cashContent");
  content.replaceChildren();
  try {
    const response = await fetch(project + "/rest/v1/rpc/jbro_ceo_cash_control", {
      method: "POST", redirect: "error", cache: "no-store",
      headers: { authorization: "Bearer " + session, apikey: apiKey, "content-type": "application/json" },
      body: "{}",
    });
    if (response.status === 401) throw new Error("세션이 만료되었습니다. 다시 로그인하세요.");
    if (response.status === 403) throw new Error("CEO CASH CONTROL 조회 권한이 없습니다.");
    if (!response.ok) throw new Error("거래 원장 조회에 실패했습니다.");
    const ledger = await response.json();
    if (load !== cashLoad || !session || !cashSelected()) return;
    renderCash(content, ledger);
    status.textContent = "운영 DB 조회 · " + new Date(ledger.as_of).toLocaleString("ko-KR", {timeZone: "Asia/Seoul"}) + " KST";
  } catch (error) {
    if (load === cashLoad) status.textContent = error.message;
  } finally {
    if (load === cashLoad) el("cashRefresh").disabled = false;
  }
}

function diagnosticSelected() {
  return location.hash === "#diagnostic";
}

function clearDiagnostic() {
  diagnosticRequest++;
  el("diagnosticRun").disabled = false;
  el("diagnosticStatus").textContent = "";
  el("diagnosticResult").textContent = "";
  el("diagnosticResult").hidden = true;
}

el("diagnosticRun").addEventListener("click", async () => {
  if (!session || !diagnosticSelected() || el("diagnosticRun").disabled) return;
  clearDiagnostic();
  const attempt = diagnosticRequest;
  const operator = session;
  const current = () => attempt === diagnosticRequest && operator === session && diagnosticSelected();
  el("diagnosticRun").disabled = true;
  el("diagnosticStatus").textContent = "읽기 전용 진단 중";
  try {
    const response = await fetch(diagnosticEndpoint, {
      method: "POST", redirect: "error", cache: "no-store",
      headers: { authorization: "Bearer " + operator, apikey: apiKey },
    });
    if (!current()) return;
    if (response.status === 401) {
      signOut();
      el("diagnosticStatus").textContent = "운영자 세션이 만료됐습니다.";
      return;
    }
    const evidence = await response.json();
    if (!current()) return;
    if (!response.ok || evidence.reason !== "readonly_verified" || evidence.message_read !== true) {
      el("diagnosticStatus").textContent = "읽기 전용 진단 실패 (HTTP " + response.status + ")";
      return;
    }
    const timestamp = value => typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value);
    const safeScopes = new Set(["https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.metadata", "openid",
      "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/userinfo.profile"]);
    if (!timestamp(evidence.refreshed_at) || !timestamp(evidence.verified_at) ||
        !Array.isArray(evidence.granted_scopes) ||
        !evidence.granted_scopes.includes("https://www.googleapis.com/auth/gmail.readonly") ||
        evidence.granted_scopes.some(scope => !safeScopes.has(scope)) ||
        evidence.mailbox !== "jbkim@jbrocap.com" || evidence.message_id !== "1a2641e815c2544b" ||
        evidence.message_format !== "full" || typeof evidence.worker_scope_compatible !== "boolean" ||
        evidence.worker_runtime !== "not_verified") {
      el("diagnosticStatus").textContent = "진단 증거 형식을 확인하지 못했습니다.";
      return;
    }
    const result = {
      refreshed_at: evidence.refreshed_at,
      verified_at: evidence.verified_at,
      granted_scopes: evidence.granted_scopes,
      mailbox: evidence.mailbox,
      message_id: evidence.message_id,
      message_format: evidence.message_format,
      message_read: evidence.message_read,
      worker_scope_compatible: evidence.worker_scope_compatible,
      worker_runtime: evidence.worker_runtime,
    };
    el("diagnosticResult").textContent = JSON.stringify(result, null, 2);
    el("diagnosticResult").hidden = false;
    el("diagnosticStatus").textContent = "읽기 전용 검증 완료";
  } catch {
    if (current()) el("diagnosticStatus").textContent = "진단 응답을 확인하지 못했습니다.";
  } finally {
    if (attempt === diagnosticRequest) el("diagnosticRun").disabled = false;
  }
});

async function showPage() {
  const diagnostic = diagnosticSelected();
  el("diagnostic").hidden = !diagnostic;
  el("diagnosticRun").hidden = !session;
  if (diagnostic) {
    el("pageTitle").textContent = "Gmail 읽기 전용 진단";
    el("cash").hidden = true;
    el("form").hidden = true;
    reset();
    el("status").textContent = "";
    return;
  }
  clearDiagnostic();
  const cash = cashSelected();
  el("pageTitle").textContent = cash ? "CEO CASH CONTROL" : "거래 회신 검토";
  el("cash").hidden = !cash;
  el("cashRefresh").hidden = !session;
  el("form").hidden = cash || !reviewVerified;
  if (cash) {
    reset();
    el("status").textContent = "";
    if (session) await loadCash();
    return;
  }
  if (session && !reviewVerified) {
    el("authStatus").textContent = "Gmail 운영자 권한을 확인하고 있습니다.";
    try {
      const token = session;
      const result = await request({ action: "verify_operator" });
      if (session !== token || cashSelected() || diagnosticSelected()) return;
      if (result.decision !== "operator_verified") throw new Error("Gmail 운영자 권한을 확인할 수 없습니다.");
      reviewVerified = true;
      const oauth = result.send_oauth === "refresh_scope_mailbox_verified"
        ? "Gmail 토큰 갱신·발송 범위·메일함 확인 완료" : result.send_oauth;
      el("authStatus").textContent = "운영자 확인 완료 · " + oauth;
      el("form").hidden = false;
      void loadCandidates();
    } catch (error) {
      if (!cashSelected() && !diagnosticSelected()) el("authStatus").textContent = error.message;
    }
  }
}
window.addEventListener("hashchange", () => void showPage());
el("cashRefresh").addEventListener("click", () => { if (session && cashSelected()) void loadCash(); });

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
    el("authStatus").textContent = "운영자 로그인 완료";
    el("login").hidden = true;
    el("signOut").hidden = false;
    void showPage();
  } catch (error) {
    session = undefined;
    el("authStatus").textContent = error.message;
  } finally {
    el("signIn").disabled = false;
  }
});
function signOut() {
  session = undefined;
  reviewVerified = false;
  ++cashLoad;
  el("cashRefresh").hidden = true;
  clearDiagnostic();
  el("diagnosticRun").hidden = true;
  el("cashContent").replaceChildren();
  el("cashStatus").textContent = "";
  candidates = [];
  pageToken = null;
  el("candidate").replaceChildren(new Option("초안 선택", ""));
  el("candidateStatus").textContent = "";
  el("more").hidden = true;
  reset();
  el("form").reset();
  el("form").hidden = true;
  el("signOut").hidden = true;
  el("login").hidden = false;
  el("status").textContent = "";
  el("authStatus").textContent = "";
}
el("signOut").addEventListener("click", signOut);
el("signIn").disabled = false;
void showPage();

el("form").addEventListener("input", () => { reset(); el("status").textContent = ""; });
el("confirm").addEventListener("change", controls);
el("form").addEventListener("submit", async event => {
  event.preventDefault();
  if (busy || !reviewVerified || cashSelected() || diagnosticSelected()) return;
  reset();
  busy = true;
  controls();
  el("status").textContent = "Gmail 원본을 확인하고 있습니다.";
  try {
    const data = await request({ action: "preview" });
    if (cashSelected() || diagnosticSelected()) return;
    if (data.decision !== "review_pending") throw new Error("검토 요청을 확인할 수 없습니다.");
    const remaining = Date.parse(data.expires_at) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) return expire();
    review = data;
    expiryTimer = setTimeout(expire, remaining);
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
    el("status").textContent = error.message === "approval_expired" ? expiredNotice : error.message;
  } finally {
    busy = false;
    controls();
  }
});

el("approve").addEventListener("click", async () => {
  if (busy || !review || !el("confirm").checked || diagnosticSelected()) return;
  if (Date.parse(review.expires_at) <= Date.now()) return expire();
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
    el("status").textContent = error.message === "approval_expired" ? expiredNotice : "예약 결과  " + error.message;
  } finally {
    busy = false;
    reset();
  }
});
