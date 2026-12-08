const kinds = {
  contract: "계약", po: "PO", invoice: "인보이스", receipt: "은행 입금",
  direct_cost: "직접원가", cost_close: "원가 마감",
};
const movements = { RFQ: "RFQ 접수", requested: "공급 요청", replied: "공급사 회신", declined: "공급사 거절", bounced: "공급 문의 반송" };
const amounts = [
  ["contracted","계약"],["ordered","PO"],["invoiced_net","인보이스 (세금 제외)"],
  ["received","실입금"],["direct_cost","직접원가"],["realized_gross_profit","실현 매출총이익"],
];
const date = value => new Date(value).toLocaleString("ko-KR", {timeZone: "Asia/Seoul"});
const number = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 4 });
const money = value => value == null ? "미확인" : number.format(value);
function element(tag, text) {
  const result = document.createElement(tag);
  if (text != null) result.textContent = text;
  return result;
}
function gmailLink(thread) {
  if (!/^[a-f0-9]{8,64}$/.test(thread ?? "")) return null;
  const link = element("a", "Gmail 스레드");
  link.href = "https://mail.google.com/mail/u/?authuser=jbkim%40jbrocap.com#all/" + thread;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

export function renderCash(container, ledger) {
  const sections = document.createDocumentFragment();
  sections.append(element("h2","대표 개입 우선순위"));
  if (!ledger.ceo_actions.length) sections.append(element("p","증빙이 확인된 대표 개입 요청이 없습니다."));
  else {
    const actions = element("ol");
    for (const action of ledger.ceo_actions) {
      const due = action.action_due_at ? " · " + date(action.action_due_at) + " KST" : "";
      actions.append(element("li", action.title + " · " + action.ceo_action + due));
    }
    sections.append(actions);
  }

  const summary = element("p");
  const counts = ["contracts","purchase_orders","invoices","receipts","cost_documents"]
    .map(key => ledger.cases.reduce((sum, item) => sum + Number(item[key]), 0));
  summary.textContent = "거래 " + ledger.cases.length + "건 · 확인 계약 " + counts[0] + " · PO " + counts[1]
    + " · 인보이스 " + counts[2] + " · 실입금 증빙 " + counts[3] + " · 직접원가 증빙 " + counts[4];
  sections.append(summary);
  sections.append(element("small","실현 매출총이익은 세금 제외 인보이스 전액이 입금과 대조되고 직접원가 마감이 확인된 통화별 금액입니다."));
  const wrap = element("div");
  wrap.className = "cash-table";
  const table = element("table");
  table.append(element("caption","거래별 현금화 현황"));
  const header = table.createTHead().insertRow();
  for (const title of ["거래 및 최근 진행", "통화", ...amounts.map(([, label]) => label)]) {
    const cell = element("th", title);
    cell.scope = "col";
    header.append(cell);
  }
  const body = table.createTBody();
  for (const item of ledger.cases) {
    const positions = item.amounts.length ? item.amounts : [{}];
    for (const position of positions) {
      const row = body.insertRow();
      const info = row.insertCell();
      info.append(element("strong", item.title));
      if (item.buyer_ref) info.append(element("p",item.buyer_ref));
      info.append(element("p", (movements[item.progress] ?? item.progress) +
        (item.progressed_at ? " · " + date(item.progressed_at) + " KST" : "")));
      const link = gmailLink(item.gmail_thread);
      if (link) info.append(link);
      if (item.document_evidence.length) {
        const details = element("details");
        details.append(element("summary","거래 증빙"));
        for (const entry of item.document_evidence) {
          details.append(element("p", kinds[entry.kind] + " · " + entry.reference + " · " + entry.evidence));
        }
        info.append(details);
      }
      row.insertCell().textContent = position.currency ?? "—";
      for (const [key] of amounts) row.insertCell().textContent = money(position[key]);
    }
  }
  wrap.append(table);
  sections.append(wrap);
  container.replaceChildren(sections);
}
