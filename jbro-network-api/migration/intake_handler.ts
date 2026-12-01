// Staging source only. Requires a private server-side database adapter.
export const roles = new Set([
  "Buyer",
  "Supplier",
  "Opportunity contributor",
  "Execution partner",
  "Regional partner",
  "Service partner",
]);
export type Application = {
  organization: string;
  email: string;
  country: string;
  role: string;
  summary: string;
};
export type Store = {
  submit: (application: Application) => Promise<string>;
  allow: (request: Request) => Promise<boolean>;
};
export function handler(store: Store, origin: string) {
  if (!origin.startsWith("https://")) throw new Error("HTTPS origin required");
  return async (req: Request): Promise<Response> => {
    const headers = {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Vary": "Origin",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type, apikey, authorization",
    };
    const reply = (body: unknown, status: number) =>
      new Response(JSON.stringify(body), { status, headers });
    if (req.headers.get("Origin") !== origin) {
      return reply({ error: "origin_not_allowed" }, 403);
    }
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }
    if (req.method !== "POST") {
      return reply({ error: "method_not_allowed" }, 405);
    }
    if (!req.headers.get("Content-Type")?.startsWith("application/json")) {
      return reply({ error: "json_required" }, 415);
    }
    try {
      if (!await store.allow(req)) return reply({ error: "rate_limited" }, 429);
      const reader = req.body?.getReader();
      if (!reader) return reply({ error: "invalid_payload" }, 400);
      let size = 0;
      const chunks: Uint8Array[] = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 8192) {
          await reader.cancel();
          return reply({ error: "payload_too_large" }, 413);
        }
        chunks.push(value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const c of chunks) {
        bytes.set(c, offset);
        offset += c.length;
      }
      let d;
      try {
        d = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        return reply({ error: "invalid_payload" }, 400);
      }
      if (!d || typeof d !== "object" || Array.isArray(d)) {
        return reply({ error: "invalid_payload" }, 400);
      }
      if (d.website) return reply({ status: "received" }, 202);
      const field = (k: string) => typeof d[k] === "string" ? d[k].trim() : "";
      const a = {
        organization: field("organization"),
        email: field("email").toLowerCase(),
        country: field("country"),
        role: field("role"),
        summary: field("summary"),
      };
      if (
        !a.organization || a.organization.length > 120 ||
        a.email.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email) ||
        a.country.length > 80 || !roles.has(a.role) || a.summary.length < 10 ||
        a.summary.length > 650 || d.consent !== true
      ) return reply({ error: "invalid_fields" }, 400);
      const reference = await store.submit(a);
      return reply({ status: "received", reference }, 201);
    } catch {
      return reply({ error: "temporarily_unavailable" }, 503);
    }
  };
}
