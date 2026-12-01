// Server-side staging module; never bundle into browser assets.
import type { Database } from "./repository.ts";
const hex = (b: Uint8Array) =>
  Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export async function tokenHash(token: string) {
  return hex(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)),
    ),
  );
}
export async function authorizedAdmin(req: Request, secret: string) {
  if (!secret || secret.length < 32) return false;
  const h = req.headers.get("Authorization") || "";
  if (!h.startsWith("Bearer ") || h.length > 1024) return false;
  const a = await tokenHash(h.slice(7)), b = await tokenHash(secret);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
export function accessManager(db: Database) {
  return {
    async issue(req: Request, secret: string, id: string) {
      if (!await authorizedAdmin(req, secret)) throw Error("unauthorized");
      if (!/^\d+$/.test(id)) throw Error("invalid_id");
      const token = hex(crypto.getRandomValues(new Uint8Array(32))),
        hash = await tokenHash(token);
      await db.transaction(async (tx) => {
        const [a] = await tx.query(
          "select status from jbro_network_staging.partner_applications where id=$1 for update",
          [id],
        );
        if (!a) throw Error("not_found");
        if (a.status !== "approved") {
          throw Error("requires_approved_application");
        }
        await tx.query(
          "insert into jbro_network_staging.partner_access(application_id,token_sha256) values ($1,$2) on conflict(application_id) do update set token_sha256=excluded.token_sha256,issued_at=now(),revoked_at=null",
          [id, hash],
        );
        await tx.query(
          "insert into jbro_network_staging.activity_events(entity_type,entity_id,action) values ('partner_application',$1,'credential_issued')",
          [id],
        );
      });
      return token;
    },
    async revoke(req: Request, secret: string, id: string) {
      if (!await authorizedAdmin(req, secret)) throw Error("unauthorized");
      if (!/^\d+$/.test(id)) throw Error("invalid_id");
      return db.transaction(async (tx) => {
        await tx.query(
          "select id from jbro_network_staging.partner_applications where id=$1 for update",
          [id],
        );
        const rows = await tx.query(
          "update jbro_network_staging.partner_access set revoked_at=now() where application_id=$1 and revoked_at is null returning application_id",
          [id],
        );
        if (rows.length) {
          await tx.query(
            "insert into jbro_network_staging.activity_events(entity_type,entity_id,action) values ('partner_application',$1,'credential_revoked')",
            [id],
          );
        }
        return rows.length > 0;
      });
    },
  };
}
