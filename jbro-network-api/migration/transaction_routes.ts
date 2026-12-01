import type { Database, Tx } from "./repository.ts";
import { partner } from "./repository.ts";
import { tokenHash } from "./access.ts";

export type Row = Record<string, unknown>;
export type Action = {
  method: string;
  path: string;
  request: Request;
  secret: string;
  credential?: string;
  payload: () => Promise<Row>;
  reply: (body: unknown, status?: number) => Response;
};

export class RouteError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export function requireCondition(
  condition: unknown,
  error: string,
  status = 400,
): asserts condition {
  if (!condition) throw new RouteError(error, status);
}

export async function one(tx: Tx, sql: string, ...parameters: unknown[]) {
  return (await tx.query(sql, parameters))[0];
}

export function textField(
  value: unknown,
  min: number,
  max: number,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const length = Array.from(trimmed).length;
  return length >= min && length <= max ? trimmed : null;
}

export function integer(
  value: unknown,
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) &&
    value >= min && value <= max;
}

export function pathId(value: string) {
  const id = Number(value);
  requireCondition(integer(id), "invalid_id");
  return id;
}

export async function partnerTransaction<T>(
  db: Database,
  action: Action,
  run: (tx: Tx, id: number) => Promise<T>,
) {
  requireCondition(action.credential, "unauthorized", 401);
  const hash = await tokenHash(action.credential);
  return db.transaction(async (tx) => {
    const [user] = await partner(tx, hash, action.method !== "GET");
    requireCondition(user, "unauthorized", 401);
    return run(tx, Number(user.id));
  });
}

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    return "{" + entries.map(([key, item]) =>
      JSON.stringify(key) + ":" + canonical(item)
    ).join(",") + "}";
  }
  return JSON.stringify(value);
}

export function iso(value: unknown): string | null {
  if (value == null) return null;
  const result = value instanceof Date ? value.toISOString() : String(value);
  return result.replace(/\.000Z$/, "+00:00").replace(/Z$/, "000+00:00");
}

export async function signatureAudit({ request, secret }: Action) {
  const ip = (request.headers.get("cf-connecting-ip") || "unknown").slice(
    0,
    80,
  );
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encoder.encode(ip)),
  );
  return [
    Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join(""),
    (request.headers.get("User-Agent") ?? "").slice(0, 240),
  ];
}

export function assent(data: Row, authority: string) {
  const representative = textField(data.representative, 2, 120);
  const hash = data.document_sha256;
  requireCondition(
    representative && typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash) &&
      data[authority] === true && data.confirm_read_and_accept === true,
    "affirmative_consent_required",
  );
  return { representative, hash };
}

export function rewardAudit(
  tx: Tx,
  id: unknown,
  action: string,
  ref: unknown = null,
) {
  return tx.query(
    "insert into jbro_network_staging.reward_audit (deal_id,action,reference) values ($1,$2,$3)",
    [id, action, ref],
  );
}

export function roomAudit(
  tx: Tx,
  id: unknown,
  event: string,
  ref: unknown = null,
) {
  return tx.query(
    "insert into jbro_network_staging.deal_room_audit (room_id,event,reference) values ($1,$2,$3)",
    [id, event, ref],
  );
}

export const maxAmount = 10 ** 15;
