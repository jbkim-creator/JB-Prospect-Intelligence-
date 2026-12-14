const origins = new Set([
  "https://jbkim-creator.github.io",
  "https://jbrocap.com",
  "https://www.jbrocap.com",
]);
const maxBodyBytes = 8_192;
const kinds = new Set(["rfq", "asset-sale", "paid-sourcing"]);
const pages = new Set(["home", "company", "source-rescue", "direct"]);
const channels = new Set(["email", "whatsapp", "direct"]);
const receiptPattern = /^JB-[0-9A-F]{16}$/;

function response(headers: Headers, status: number, data: unknown) {
  return Response.json(data, { status, headers });
}

async function readBody(req: Request) {
  const reader = req.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let body = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(body + decoder.decode());
      bytes += value.byteLength;
      if (bytes > maxBodyBytes) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(value, { stream: true });
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

function normalize(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const request = input as Record<string, unknown>;
  const text = (key: string, limit: number) => {
    const value = request[key];
    if (typeof value !== "string" || value.length > limit || value.includes("\0")) return "";
    return value.trim();
  };
  const requestKey = text("requestKey", 36);
  const kind = text("kind", 20);
  const language = text("language", 2);
  const originPage = text("originPage", 20);
  const channel = text("channel", 15);
  const data = {
    company: text("company", 120),
    contact: text("contact", 100),
    email: text("email", 200).toLowerCase(),
    item: text("item", 180),
    quantity: text("quantity", 40),
    location: text("location", 100),
    neededBy: text("neededBy", 10),
    condition: text("condition", 100),
    notes: text("notes", 500),
  };
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestKey) ||
    !kinds.has(kind) || !["ko", "en"].includes(language) || !pages.has(originPage) ||
    !channels.has(channel) || request.consent !== true || request.website !== "" ||
    !data.company || !data.contact || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email) ||
    !data.item || !data.quantity || !data.location || !data.condition ||
    !/^\d{4}-\d{2}-\d{2}$/.test(data.neededBy) ||
    Number.isNaN(Date.parse(data.neededBy)) || new Date(data.neededBy).toISOString().slice(0, 10) !== data.neededBy ||
    (request.notes !== "" && !data.notes) || (kind === "asset-sale" && request.authorized !== true)
  ) return null;

  return {
    p_request_key: requestKey,
    p_kind: kind,
    p_language: language,
    p_origin_page: originPage,
    p_channel: channel,
    p_data: { ...data, consentVersion: "2026-12-01", ...(kind === "asset-sale" && { authorized: true }) },
  };
}

async function clientHash(req: Request, secret: string) {
  const client = req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || "unknown";
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(`website-intake:${client}`));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  const headers = new Headers({ "Cache-Control": "no-store", Vary: "Origin" });
  const origin = req.headers.get("Origin");
  if (!origin || !origins.has(origin)) return response(headers, 403, { error: "origin" });
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "authorization, apikey, content-type");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return response(headers, 405, { error: "method" });
  if (!req.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
    return response(headers, 415, { error: "content_type" });
  }
  if (Number(req.headers.get("Content-Length")) > maxBodyBytes) return response(headers, 413, { error: "invalid" });

  const entry = normalize(await readBody(req));
  if (!entry) return response(headers, 400, { error: "invalid" });
  const url = Deno.env.get("SUPABASE_URL");
  const secret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !secret) return response(headers, 503, { error: "unavailable" });

  try {
    const stored = await fetch(`${url}/rest/v1/rpc/submit_website_intake`, {
      method: "POST",
      headers: { apikey: secret, Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...entry, p_client_hash: await clientHash(req, secret) }),
      signal: AbortSignal.timeout(8_000),
    });
    if (stored.ok) {
      const result = await stored.json();
      if (result.status === "accepted" && receiptPattern.test(result.receipt)) {
        return response(headers, 200, { receipt: result.receipt });
      }
      if (result.status === "limited") return response(headers, 429, { error: "limited" });
      if (result.status === "conflict") return response(headers, 409, { error: "conflict" });
    } else {
      console.error("Website intake database returned HTTP", stored.status);
    }
  } catch {
    console.error("Website intake database request failed");
  }
  return response(headers, 503, { error: "unavailable" });
});
