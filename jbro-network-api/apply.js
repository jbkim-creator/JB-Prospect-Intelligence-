(() => {
  "use strict";

  const form = document.getElementById("application");
  const error = document.getElementById("error");
  const submit = document.getElementById("submit");
  form.hidden = false;

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled || !form.reportValidity()) return;
    submit.disabled = true;
    error.hidden = true;

    const fields = Object.fromEntries(new FormData(form));
    const payload = {
      ...fields,
      consent: fields.consent === "on",
    };
    try {
      const response = await fetch(window.JBRO_NETWORK_API + "/api/partner-applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "omit",
        cache: "no-store",
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (response.status !== 201 || !/^JBRO-P-\d+$/.test(result.reference)) {
        const message = response.status === 429
          ? "Please try again later. · 잠시 후 다시 시도해 주세요."
          : response.status === 400
          ? "Check the required fields and consent. · 필수 입력 항목과 동의를 확인해 주세요."
          : "Submission could not be confirmed. · 접수 여부를 확인하지 못했습니다.";
        throw new Error(message);
      }
      form.reset();
      document.getElementById("receipt").textContent = result.reference;
      form.hidden = true;
      document.getElementById("confirmation").hidden = false;
    } catch (failure) {
      error.textContent = failure instanceof TypeError
        ? "Connection failed. Please try again. · 연결에 실패했습니다. 다시 시도해 주세요."
        : failure.message;
      error.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });
})();
