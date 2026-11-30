const medium = (new URLSearchParams(location.search).get("utm_medium") || "").toLowerCase();
const links = document.querySelectorAll("a[data-intake-link]");

function updateIntakeLinks() {
  for (const link of links) {
    const url = new URL(link.href);
    url.searchParams.set("lang", document.documentElement.lang === "ko" ? "ko" : "en");
    if (["email", "whatsapp"].includes(medium)) url.searchParams.set("utm_medium", medium);
    link.href = url.href;
  }
}

updateIntakeLinks();
new MutationObserver(updateIntakeLinks).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
