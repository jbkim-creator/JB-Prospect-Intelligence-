/* JBRO 접수 알림 — Web3Forms 경유 최소 정보만 전송 (2027-01-02)
   전송 항목: 접수번호(receipt) · 문의 유형(kind) · 페이지 경로 · 시각(KST)
   이름·이메일·회사·문의 내용 등 개인정보는 보내지 않는다. 상세는 Supabase website-intake에만 있다.
   FormSubmit은 국내에서 접속 불가(2027-01-02 확인)라 Web3Forms로 전환. access_key는 공개 키. */
(function () {
  var ACCESS_KEY = "a0212fe7-c7cf-4d9d-aa21-1f8b526fc04c";
  function kst() {
    try {
      return new Date(Date.now() + 9 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 19);
    } catch (e) { return ""; }
  }
  window.jbroNotify = function (receipt, kind) {
    try {
      if (!receipt) return;
      fetch("https://api.web3forms.com/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({
          access_key: ACCESS_KEY,
          subject: "[JBRO 접수] " + (kind || "문의") + " · " + receipt,
          from_name: "JBRO website",
          "접수번호": receipt,
          "문의 유형": kind || "-",
          "페이지": location.pathname,
          "시각(KST)": kst(),
          botcheck: false
        }),
        keepalive: true
      }).catch(function () {});
    } catch (e) {}
  };
})();
