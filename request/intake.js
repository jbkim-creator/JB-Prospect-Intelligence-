import { apiUrl, publishableKey } from "./config.js";

const modes = {
  rfq: {
    terms: ["Share one purchase requirement. We’ll confirm scope and any fees before work begins.", "구매 의뢰 1건을 보내주세요. 착수 전에 진행 범위와 보수를 안내합니다."],
    item: ["Manufacturer and part number", "제조사와 품번"],
    location: ["Delivery country or city", "배송 국가 또는 도시"],
    date: ["Required delivery date", "필요 납기"],
    condition: ["Acceptable condition (e.g. new OEM only)", "거래 가능한 상태 (예: 정품 신품만)"],
  },
  "asset-sale": {
    terms: ["We’ll review the asset and agree any fees for this transaction before introductions.", "자산을 검토하고 거래 상대방을 소개하기 전에 건별 보수를 협의합니다."],
    item: ["Manufacturer and asset model", "제조사와 자산 모델"],
    location: ["Asset location (country or city)", "자산 소재지 (국가 또는 도시)"],
    date: ["Target sale date", "희망 매각일"],
    condition: ["Asset condition (e.g. installed, operational)", "자산 상태 (예: 설치 중, 정상 가동)"],
  },
  "paid-sourcing": {
    terms: ["KRW 99,000 for research on one part number. We’ll confirm the scope and payment instructions by email.", "품번 1개 공급처 조사 99,000원. 조사 범위와 결제 방법은 이메일로 안내합니다."],
    item: ["Manufacturer and part number", "제조사와 품번"],
    location: ["Delivery country or city", "배송 국가 또는 도시"],
    date: ["Preferred delivery date", "희망 납기"],
    condition: ["Acceptable condition (e.g. new OEM only)", "거래 가능한 상태 (예: 정품 신품만)"],
  },
};

const errors = {
  invalid: ["Check the required fields and enter a valid email address and date.", "필수 항목과 이메일 주소, 날짜를 확인해 주세요."],
  conflict: ["This attempt could not be reused. Please submit again.", "이전 접수 시도를 사용할 수 없습니다. 다시 제출해 주세요."],
  limited: ["Too many recent enquiries. Try again later, or email jbkim@jbrocap.com if urgent.", "최근 접수 시도가 많습니다. 잠시 후 다시 제출하거나 긴급한 건은 jbkim@jbrocap.com으로 보내주세요."],
  unavailable: ["We could not confirm receipt. Retry with the same details, or email jbkim@jbrocap.com if urgent.", "접수를 확인하지 못했습니다. 입력 내용을 그대로 다시 제출하거나 긴급한 건은 jbkim@jbrocap.com으로 보내주세요."],
};

const form = document.querySelector("#intake");
const submit = document.querySelector("#submit");
const error = document.querySelector("#error");
const authority = document.querySelector("#authority");
const confirmation = document.querySelector("#confirmation");
const languages = document.querySelectorAll("[data-language]");
const translatedElements = new Map([...document.querySelectorAll("[data-ko]")].map((element) => [element, element.textContent]));
const params = new URLSearchParams(location.search);
const originPage = ["home", "company", "source-rescue"].includes(params.get("from")) ? params.get("from") : "direct";
const medium = (params.get("utm_medium") || "").toLowerCase();
const channel = ["email", "whatsapp"].includes(medium) ? medium : "direct";
const initialKind = Object.hasOwn(modes, params.get("type")) ? params.get("type") : "rfq";
let language = ["ko", "en"].includes(params.get("lang")) ? params.get("lang") : navigator.language.toLowerCase().startsWith("ko") ? "ko" : "en";
let lastPayload = "";
let requestKey = "";
let errorCode = "";
let pending = false;
const emailFallback = document.createElement("a");
error.after(emailFallback);
emailFallback.hidden = true;

function updateEmailFallback() {
  emailFallback.hidden = !["unavailable", "limited"].includes(errorCode) || !form.elements.consent.checked || pending;
  if (emailFallback.hidden) {
    emailFallback.removeAttribute("href");
    return;
  }
  const mode = modes[form.elements.kind.value];
  const fields = [
    [translate(["Company", "회사명"]), "company"],
    [translate(["Contact", "담당자"]), "contact"],
    [translate(["Business email", "업무용 이메일"]), "email"],
    [translate(mode.item), "item"], [translate(["Quantity", "수량"]), "quantity"],
    [translate(mode.location), "location"], [translate(mode.date), "neededBy"],
    [translate(mode.condition), "condition"], [translate(["Notes", "추가 조건"]), "notes"],
  ];
  const body = fields.map(([label, key]) => label + ": " + form.elements[key].value).join("\r\n");
  const subject = "JBRO / " + form.elements.kind.value;
  emailFallback.href = "mailto:jbkim@jbrocap.com?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body);
  emailFallback.textContent = translate(["Open this enquiry in my email app", "입력한 내용으로 이메일 작성"]);
}
form.addEventListener("input", updateEmailFallback);
emailFallback.addEventListener("click", event => {
  if (!form.reportValidity()) event.preventDefault();
});

function translate(copy) {
  return copy[language === "ko" ? 1 : 0];
}

function updateForm() {
  const mode = modes[form.elements.kind.value];
  document.querySelector("#terms").textContent = translate(mode.terms);
  for (const key of ["item", "location", "date", "condition"]) {
    document.querySelector(`#${key}-label`).textContent = translate(mode[key]);
  }
  const isSale = mode === modes["asset-sale"];
  authority.hidden = !isSale;
  form.elements.authorized.disabled = !isSale;
  form.elements.authorized.required = isSale;
  submit.disabled = pending;
  submit.textContent = pending ? translate(["Submitting…", "접수 중…"]) : translate(["Submit enquiry", "의뢰 접수"]);
  updateEmailFallback();
  error.hidden = !errorCode;
  error.textContent = errorCode ? translate(errors[errorCode]) : "";
}

function applyLanguage() {
  document.documentElement.lang = language;
  document.title = translate(["Industrial Deal Enquiries | JBRO Capital", "산업 조달·매각 의뢰 | JBRO Capital"]);
  for (const button of languages) button.setAttribute("aria-pressed", String(button.dataset.language === language));
  for (const [element, english] of translatedElements) element.textContent = language === "ko" ? element.dataset.ko : english;
  updateForm();
}

for (const button of languages) button.addEventListener("click", () => {
  language = button.dataset.language;
  applyLanguage();
});
form.querySelectorAll('[name="kind"]').forEach((input) => input.addEventListener("change", updateForm));

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (pending) return;
  const fields = Object.fromEntries(new FormData(form));
  const payload = {
    ...fields,
    notes: fields.notes.trim(),
    language,
    originPage,
    channel,
    consent: fields.consent === "on",
    authorized: fields.authorized === "on",
  };
  const serialized = JSON.stringify(payload);
  if (serialized !== lastPayload || !requestKey) requestKey = crypto.randomUUID();
  lastPayload = serialized;
  pending = true;
  errorCode = "";
  form.setAttribute("aria-busy", "true");
  updateForm();

  try {
    const response = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: publishableKey, Authorization: `Bearer ${publishableKey}` },
      body: JSON.stringify({ ...payload, requestKey }),
      signal: AbortSignal.timeout(12_000),
    });
    const result = await response.json();
    if (response.ok && /^JB-[0-9A-F]{16}$/.test(result.receipt)) {
      document.querySelector("#receipt").textContent = result.receipt;
      form.hidden = true;
      confirmation.hidden = false;
      confirmation.focus();
      return;
    }
    errorCode = Object.hasOwn(errors, result.error) ? result.error : "unavailable";
    if (errorCode === "conflict") requestKey = "";
  } catch {
    errorCode = "unavailable";
  } finally {
    pending = false;
    form.removeAttribute("aria-busy");
    updateForm();
  }
});

document.querySelector("#new-request").addEventListener("click", () => {
  const kind = form.elements.kind.value;
  form.reset();
  form.elements.kind.value = kind;
  requestKey = "";
  lastPayload = "";
  errorCode = "";
  confirmation.hidden = true;
  form.hidden = false;
  updateForm();
  form.elements.company.focus();
});

form.elements.kind.value = initialKind;
applyLanguage();
form.hidden = false;
