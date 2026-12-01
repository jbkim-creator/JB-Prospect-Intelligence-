import { connectDatabase } from "./database.ts";
import { tokenHash } from "./access.ts";
import { router } from "./router.ts";

const url = Deno.env.get("JBRO_NETWORK_STAGING_DATABASE_URL");
const origin = Deno.env.get("JBRO_NETWORK_STAGING_ORIGIN");
const secret = Deno.env.get("JBRO_NETWORK_STAGING_ADMIN_TOKEN");
const portal = Deno.env.get("JBRO_NETWORK_STAGING_PARTNER_PORTAL");
const db =
  url && origin?.startsWith("https://") && secret && secret.length >= 32
    ? connectDatabase(url)
    : null;
const takeRateLimit = `
  INSERT INTO jbro_network_staging.intake_rate_limits AS limits (bucket_key, window_start, hits)
  VALUES ($1, now(), 1)
  ON CONFLICT (bucket_key) DO UPDATE SET
    window_start = CASE WHEN limits.window_start <= now() - interval '1 hour'
      THEN now() ELSE limits.window_start END,
    hits = CASE WHEN limits.window_start <= now() - interval '1 hour'
      THEN 1 ELSE limits.hits + 1 END
  WHERE limits.window_start <= now() - interval '1 hour' OR limits.hits < $2
  RETURNING hits
`;
const api = db && origin && secret
  ? router(db, origin, secret, async (request) => {
    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
    const bucket = await tokenHash(secret + "|" + ip);
    return db.transaction(async (tx) => {
      const [global] = await tx.query(takeRateLimit, ["global", 120]);
      if (!global) return false;
      if (global.hits === 1) {
        await tx.query(
          "delete from jbro_network_staging.intake_rate_limits where window_start < now() - interval '1 day'",
          [],
        );
      }
      const [client] = await tx.query(takeRateLimit, [bucket, 6]);
      return Boolean(client);
    });
  }, portal)
  : null;

Deno.serve(async (request) => {
  const path = new URL(request.url).pathname.replace(
    /^\/(?:functions\/v1\/)?jbro-network-staging(?=\/|$)/,
    "",
  );
  const headers = { "Cache-Control": "no-store" };
  if (
    request.method === "GET" && ["", "/", "/healthz", "/readyz"].includes(path)
  ) {
    let connected = false;
    try {
      connected = db !== null && await db.transaction(async (tx) => {
        const [row] = await tx.query(
          "select current_user = 'jbro_network_staging_login' as restricted, (select count(*) from (select id from jbro_network_staging.partner_applications limit 1) a) <= 1 as readable",
          [],
        );
        return row.restricted === true && row.readable === true;
      });
    } catch {
      // Keep connection strings and database errors out of the health response.
    }
    return Response.json({
      status: connected ? "ready" : "not_ready",
      environment: "staging",
      database_connected: connected,
    }, { status: connected ? 200 : 503, headers });
  }
  return api
    ? api(request)
    : Response.json({ error: "temporarily_unavailable" }, {
      status: 503,
      headers,
    });
});
