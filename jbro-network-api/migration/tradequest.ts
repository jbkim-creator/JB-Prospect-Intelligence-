import { type Database, partner, type Tx } from "./repository.ts";
import { tokenHash } from "./access.ts";

type Row = Record<string, unknown>;
type Reply = (body: unknown, status?: number) => Response;
type Payload = () => Promise<Row>;

const adminMissions = "/api/admin/tradequest/missions";
const adminClaims = "/api/admin/tradequest/claims";
const categories = new Set([
  "semiconductor",
  "industrial",
  "logistics",
  "other",
]);

export async function tradequest(
  db: Database,
  path: string,
  method: string,
  payload: Payload,
  reply: Reply,
  credential?: string,
): Promise<Response | undefined> {
  const failure = (error: string, status = 400) => reply({ error }, status);
  const missionClaim = path.match(/^\/api\/partner\/tradequest\/(\d+)\/claim$/)
    ?.[1];
  const board = method === "GET" && path === "/api/partner/tradequest";
  const submit = method === "POST" && missionClaim;
  if (board || submit) {
    if (!credential) return failure("unauthorized", 401);
    const hash = await tokenHash(credential);
    return db.transaction(async (tx) => {
      const [owner] = await partner(tx, hash, Boolean(submit));
      if (!owner) return failure("unauthorized", 401);
      if (board) {
        const missions = await tx.query(
          `select m.id,m.title,m.description,m.category,m.reward_xp,m.closes_at,
          c.state as my_claim_state from jbro_network_staging.tradequest_missions m
          left join jbro_network_staging.tradequest_claims c on c.mission_id=m.id and c.application_id=$1
          where m.state='open' and (m.closes_at is null or m.closes_at>now())
          order by m.created_at desc,m.id desc limit 50`,
          [owner.id],
        );
        const [score] = await tx.query(
          "select coalesce(sum(xp),0)::int as xp from jbro_network_staging.tradequest_xp_ledger where application_id=$1",
          [owner.id],
        );
        return reply({ missions, xp: score.xp });
      }
      if (!validId(missionClaim)) return failure("invalid_id");
      const data = await payload();
      const contribution = clean(data.contribution, 30, 900);
      if (!contribution || data.nonconfidential !== true) {
        return failure("invalid_fields");
      }
      const [mission] = await tx.query(
        `select id from jbro_network_staging.tradequest_missions
        where id=$1 and state='open' and (closes_at is null or closes_at>now()) for share`,
        [missionClaim],
      );
      if (!mission) return failure("mission_not_open", 404);
      const [claim] = await tx.query(
        `insert into jbro_network_staging.tradequest_claims (mission_id,application_id,contribution)
        values ($1,$2,$3) on conflict(mission_id,application_id) do nothing returning id`,
        [mission.id, owner.id, contribution],
      );
      return claim
        ? reply({ status: "pending_review", claim_id: Number(claim.id) }, 201)
        : failure("already_claimed", 409);
    });
  }

  if (method === "GET" && path === adminMissions) {
    const missions = await db.transaction((tx) =>
      tx.query(
        `select id,title,description,category,reward_xp,state,created_at
      from jbro_network_staging.tradequest_missions order by created_at desc,id desc limit 100`,
        [],
      )
    );
    return reply({ missions });
  }
  if (method === "POST" && path === adminMissions) {
    const data = await payload();
    const title = clean(data.title, 8, 140);
    const description = clean(data.description, 30, 900);
    const xp = data.reward_xp;
    if (
      !title || !description || typeof data.category !== "string" ||
      !categories.has(data.category) ||
      typeof xp !== "number" || !Number.isInteger(xp) || xp < 10 || xp > 200
    ) {
      return failure("invalid_fields");
    }
    const [mission] = await db.transaction((tx) =>
      tx.query(
        `insert into jbro_network_staging.tradequest_missions
      (title,description,category,reward_xp) values ($1,$2,$3,$4) returning id`,
        [title, description, data.category, xp],
      )
    );
    return reply({ mission_id: Number(mission.id), state: "draft" }, 201);
  }
  if (method === "GET" && path === adminClaims) {
    const claims = await db.transaction((tx) =>
      tx.query(
        `select c.id,c.state,c.contribution,c.created_at,m.title,m.reward_xp,
      a.organization,a.id as application_id from jbro_network_staging.tradequest_claims c
      join jbro_network_staging.tradequest_missions m on m.id=c.mission_id
      join jbro_network_staging.partner_applications a on a.id=c.application_id
      order by c.created_at desc,c.id desc limit 100`,
        [],
      )
    );
    return reply({ claims });
  }

  if (method !== "PATCH") return;
  const missionId = path.match(/^\/api\/admin\/tradequest\/missions\/(\d+)$/)
    ?.[1];
  const claimId = path.match(/^\/api\/admin\/tradequest\/claims\/(\d+)$/)?.[1];
  if (!missionId && !claimId) return;
  if (!validId(missionId ?? claimId)) return failure("invalid_id");
  const { state } = await payload();
  if (missionId) {
    if (state !== "draft" && state !== "open" && state !== "closed") {
      return failure("invalid_state");
    }
    const [mission] = await db.transaction((tx) =>
      tx.query(
        "update jbro_network_staging.tradequest_missions set state=$2 where id=$1 returning id",
        [missionId, state],
      )
    );
    return mission
      ? reply({ mission_id: Number(mission.id), state })
      : failure("not_found", 404);
  }
  if (state !== "verified" && state !== "rejected") {
    return failure("invalid_state");
  }
  return db.transaction(async (tx: Tx) => {
    const [claim] = await tx.query(
      `select c.id,c.state,c.application_id,m.reward_xp
      from jbro_network_staging.tradequest_claims c join jbro_network_staging.tradequest_missions m on m.id=c.mission_id
      where c.id=$1 for update of c`,
      [claimId],
    );
    if (!claim) return failure("not_found", 404);
    if (claim.state !== "pending") return failure("already_reviewed", 409);
    await tx.query(
      "update jbro_network_staging.tradequest_claims set state=$2,reviewed_at=now() where id=$1",
      [claim.id, state],
    );
    if (state === "verified") {
      await tx.query(
        `insert into jbro_network_staging.tradequest_xp_ledger(application_id,claim_id,xp)
        values ($1,$2,$3) on conflict(claim_id) do nothing`,
        [claim.application_id, claim.id, claim.reward_xp],
      );
    }
    return reply({
      claim_id: Number(claim.id),
      state,
      credited_xp: state === "verified" ? claim.reward_xp : 0,
    });
  });
}

function clean(value: unknown, min: number, max: number) {
  const result = typeof value === "string" ? value.trim() : "";
  return result.length >= min && result.length <= max ? result : null;
}

function validId(value: string | undefined) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0;
}
