// Staging router: no deployment until database privileges and rate limiter are verified.
import { handler } from "./intake_handler.ts";
import { type Database, repository } from "./repository.ts";
import { accessManager, authorizedAdmin, tokenHash } from "./access.ts";
import { contracts } from "./contracts.ts";
import { dealrooms } from "./dealrooms.ts";
import { execution } from "./execution.ts";
import { promotions } from "./promotions.ts";
import { rewards } from "./rewards.ts";
import { RouteError } from "./transaction_routes.ts";
import { tradequest } from "./tradequest.ts";
import { operations } from "./operations.ts";
import { first10kFunnel, gmvKpis } from "./reports.ts";

export function router(
  db: Database,
  origin: string,
  secret: string,
  allow: (req: Request) => Promise<boolean>,
  portalUrl = origin + "/partner",
) {
  const repo = repository(db),
    access = accessManager(db),
    intake = handler({ submit: repo.submit, allow }, origin);
  return async (req: Request) => {
    const path = new URL(req.url).pathname.replace(
      /^\/(?:functions\/v1\/)?jbro-network-staging(?=\/|$)/,
      "",
    );
    if (path === "/api/partner-applications") return intake(req);
    const headers = {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Vary": "Origin",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
      "Access-Control-Allow-Headers": "authorization, content-type, apikey",
    };
    const reply = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers });
    if (req.headers.get("Origin") !== origin) {
      return reply({ error: "origin_not_allowed" }, 403);
    }
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }
    const payload = async (): Promise<Record<string, unknown>> => {
      if (!req.headers.get("Content-Type")?.startsWith("application/json")) {
        throw Error("json_required");
      }
      const reader = req.body?.getReader();
      if (!reader) throw Error("invalid_payload");
      let size = 0, body = "";
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 8192) {
          await reader.cancel();
          throw Error("payload_too_large");
        }
        body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
      let data;
      try {
        data = JSON.parse(body);
      } catch {
        throw Error("invalid_payload");
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw Error("invalid_payload");
      }
      return data;
    };
    try {
      const admin = path.startsWith("/api/admin/");
      if (admin && !await authorizedAdmin(req, secret)) {
        return reply({ error: "unauthorized" }, 401);
      }
      if (admin) {
        const result = await operations(db, req.method, path, payload, reply);
        if (result) return result;
      }
      const token = req.headers.get("Authorization")?.match(
        /^Bearer ([A-Za-z0-9_-]{40,200})$/,
      )?.[1];
      const action = {
        request: req,
        secret,
        method: req.method,
        path,
        payload,
        credential: token,
        reply,
      };
      for (
        const transactionRoute of [
          rewards,
          contracts,
          dealrooms,
          execution,
          promotions,
        ]
      ) {
        const result = await transactionRoute(db, action);
        if (result) return result;
      }
      if (
        path.startsWith("/api/admin/tradequest/") ||
        path.startsWith("/api/partner/tradequest")
      ) {
        const result = await tradequest(
          db,
          path,
          req.method,
          payload,
          reply,
          token,
        );
        if (result) return result;
      }
      if (req.method === "GET") {
        if (path === "/api/admin/first10k-funnel") {
          return reply(await first10kFunnel(db));
        }
        if (path === "/api/admin/gmv-kpis") return reply(await gmvKpis(db));
        if (path === "/api/admin/applications") {
          return reply({ applications: await repo.applications() });
        }
        if (path === "/api/admin/opportunities") {
          return reply({ opportunities: await repo.adminOpportunities() });
        }
        if (
          path === "/api/partner/me" || path === "/api/partner/opportunities"
        ) {
          if (!token) return reply({ error: "unauthorized" }, 401);
          const hash = await tokenHash(token);
          return path.endsWith("/me")
            ? reply({ partner: await repo.partnerProfile(hash) })
            : reply({ opportunities: await repo.partnerOpportunities(hash) });
        }
      }
      const m = path.match(
        /^\/api\/admin\/applications\/(\d+)(?:\/(issue-access|revoke-access))?$/,
      );
      const opportunityReview = path.match(
        /^\/api\/admin\/opportunities\/(\d+)$/,
      );
      if (
        [m?.[1], opportunityReview?.[1]].some((id) =>
          id !== undefined &&
          (!Number.isSafeInteger(Number(id)) || Number(id) < 1)
        )
      ) return reply({ error: "invalid_id" }, 400);
      if (m && req.method === "POST" && m[2] === "issue-access") {
        return reply({
          application_id: Number(m[1]),
          access_token: await access.issue(req, secret, m[1]),
          portal_url: portalUrl,
        });
      }
      if (m && req.method === "POST" && m[2] === "revoke-access") {
        return reply({ revoked: await access.revoke(req, secret, m[1]) });
      }
      if (
        (opportunityReview && req.method === "PATCH") ||
        (m && !m[2] && req.method === "PATCH") ||
        (path === "/api/partner/opportunities" && req.method === "POST")
      ) {
        const d = await payload();
        if (m) {
          return await repo.review(m[1], String(d.status))
            ? reply({ status: d.status, id: Number(m[1]) })
            : reply({ error: "not_found" }, 404);
        }
        if (opportunityReview) {
          return await repo.reviewOpportunity(
              opportunityReview[1],
              String(d.status),
            )
            ? reply({ id: Number(opportunityReview[1]), status: d.status })
            : reply({ error: "not_found" }, 404);
        }
        if (!token) return reply({ error: "unauthorized" }, 401);
        const { category, title, summary, country, confirm_nonconfidential } =
          d;
        if (
          typeof category !== "string" || typeof title !== "string" ||
          typeof summary !== "string" || typeof country !== "string" ||
          confirm_nonconfidential !== true
        ) {
          return reply({ error: "invalid_fields" }, 400);
        }
        const values = {
          category: category.trim(),
          title: title.trim(),
          summary: summary.trim(),
          country: country.trim(),
        };
        const id = await repo.opportunity(await tokenHash(token), values);
        return reply({
          status: "submitted",
          reference: "JBRO-O-" + id.padStart(6, "0"),
        }, 201);
      }
      return reply({ error: "not_found" }, 404);
    } catch (e) {
      if (e instanceof RouteError) return reply({ error: e.message }, e.status);
      const code = e instanceof Error ? e.message : "";
      const statuses: Record<string, number> = {
        unauthorized: 401,
        json_required: 415,
        invalid_payload: 400,
        payload_too_large: 413,
        invalid_fields: 400,
        invalid_id: 400,
        invalid_status: 400,
        not_found: 404,
        requires_approved_application: 409,
        daily_submission_limit: 429,
      };
      return Object.hasOwn(statuses, code)
        ? reply({ error: code }, statuses[code])
        : reply({ error: "temporarily_unavailable" }, 503);
    }
  };
}
