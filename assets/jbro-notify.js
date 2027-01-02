/* JBRO 접수 알림 — FormSubmit 경유 최소 정보만 전송 (2027-01-02)
   전송 항목: 접수번호(receipt) · 문의 유형(kind) · 페이지 경로 · 시각(KST)
   이름·이메일·회사·문의 내용 등 개인정보는 보내지 않는다. 상세는 Supabase website-intake에만 있다. */
(function () {
  function kst() {
    try {
      return new Date(Date.now() + 9 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 19);
    } catch (e) { return ""; }
  }
  window.jbroNotify = function (receipt, kind) {
    try {
      if (!receipt) return;
      fetch("https://formsubmit.co/ajax/jbkim@jbrocap.com", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({
          _subject: "[JBRO 접수] " + (kind || "문의") + " · " + receipt,
          "접수번호": receipt,
          "문의 유형": kind || "-",
          "페이지": location.pathname,
          "시각(KST)": kst()
        }),
        keepalive: true
      }).catch(function () {});
    } catch (e) {}
  };
})();
