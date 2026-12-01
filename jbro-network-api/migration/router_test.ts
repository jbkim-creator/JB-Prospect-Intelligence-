import { router } from "./router.ts";
import type { Database } from "./repository.ts";
const origin = "https://example.invalid";
const secret = "x".repeat(32);
let calls = 0;
const db: Database = {
  async transaction(fn) {
    calls++;
    return await fn({
      async query(sql) {
        if (sql.includes("returning id::text")) return [{ id: "1" }];
        return [];
      },
    });
  },
};
function assert(v: unknown) {
  if (!v) throw Error("assertion failed");
}
const api = router(db, origin, secret, async () => true);
const request = (
  path: string,
  method: string,
  body?: unknown,
  token?: string,
) =>
  new Request(origin + path, {
    method,
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
Deno.test("unauthorized admin cannot reach database", async () => {
  const before = calls;
  assert(
    (await api(
      request("/api/admin/applications/1", "PATCH", { status: "approved" }),
    )).status === 401,
  );
  assert(calls === before);
});
Deno.test("valid intake returns reference", async () => {
  const r = await api(
    request("/api/partner-applications", "POST", {
      organization: "Test",
      email: "test@example.invalid",
      country: "KR",
      role: "Buyer",
      summary: "Synthetic test application",
      consent: true,
    }),
  );
  assert(r.status === 201);
  assert((await r.json()).reference === "JBRO-P-000001");
});
Deno.test("missing consent rejected", async () => {
  assert(
    (await api(
      request("/api/partner-applications", "POST", { organization: "Test" }),
    )).status === 400,
  );
});
Deno.test("admin review with valid credential", async () => {
  assert(
    (await api(
      request(
        "/api/admin/applications/1",
        "PATCH",
        { status: "approved" },
        secret,
      ),
    )).status === 200,
  );
});
Deno.test("rate limit fails closed", async () => {
  const blocked = router(db, origin, secret, async () => false);
  assert(
    (await blocked(request("/api/partner-applications", "POST", {}))).status ===
      429,
  );
});
Deno.test("foreign origin rejected", async () => {
  assert(
    (await api(
      new Request(origin + "/api/partner-applications", {
        method: "POST",
        headers: { Origin: "https://other.invalid" },
      }),
    )).status === 403,
  );
});
