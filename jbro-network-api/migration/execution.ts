import { tokenHash } from "./access.ts";
import { currentContract } from "./dealrooms.ts";
import type { Database, Tx } from "./repository.ts";
import {
  type Action,
  canonical,
  one,
  partnerTransaction,
  pathId,
  requireCondition as require,
  roomAudit,
  type Row,
  textField,
} from "./transaction_routes.ts";

const stages = ["inspection", "shipment", "delivery", "payment"];

async function bundle(tx: Tx, room: Row) {
  const contract = await currentContract(tx, room.id);
  require(contract, "not_found", 404);
  const approved = await tx.query(
    `select signer_role,representative,document_sha256,
    to_char(accepted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') || '+00:00' as accepted_at
    from jbro_network_staging.deal_sale_assents where contract_id=$1 order by signer_role`,
    [contract.id],
  );
  const snapshot = {
    export_type: "JBRO_DEALROOM_CONTRACT_RECORD",
    record_disclaimer:
      "Authentication-based pilot assent record. Not a qualified electronic signature or independent verification of signer authority.",
    room_id: Number(room.id),
    room_status: room.status,
    contract_id: Number(contract.id),
    version: contract.version,
    document_sha256: contract.document_sha256,
    document_text: contract.terms_json,
    issued_at: contract.issued_at,
    completed_at: contract.completed_at,
    assents: approved,
  };
  return { ...snapshot, export_sha256: await tokenHash(canonical(snapshot)) };
}

export async function execution(db: Database, a: Action) {
  const match = a.path.match(
    /^\/api\/(admin|partner)\/deal-rooms\/(\d+)\/(contract-export|execution)(?:\/(\d+))?$/,
  );
  if (!match) return;
  const admin = match[1] === "admin";
  const room = pathId(match[2]);
  const endpoint = match[3];
  const event = match[4] ? pathId(match[4]) : null;
  if (a.method === "GET" && event === null) {
    const read = async (tx: Tx, owner: number | null) => {
      const scope = await one(
        tx,
        `select * from jbro_network_staging.deal_rooms where id=$1
        and ($2::bigint is null or ((buyer_application_id=$2 or seller_application_id=$2) and status<>'draft'))`,
        room,
        owner,
      );
      require(scope, "not_found", 404);
      if (endpoint === "contract-export") {
        const response = a.reply(await bundle(tx, scope));
        response.headers.set(
          "Content-Disposition",
          `attachment; filename="JBRO-Deal-${room}-contract-record.json"`,
        );
        return response;
      }
      const events = await tx.query(
        `select e.id,e.stage,e.status,e.evidence_reference,e.note,e.created_at,e.actor_application_id,a.organization
        from jbro_network_staging.deal_execution_events e join jbro_network_staging.partner_applications a on a.id=e.actor_application_id
        where e.room_id=$1 order by e.id desc limit 100`,
        [room],
      );
      return a.reply({ events });
    };
    return admin
      ? db.transaction((tx) => read(tx, null))
      : partnerTransaction(db, a, read);
  }
  if (endpoint !== "execution") return;
  if (!admin && a.method === "POST" && event === null) {
    require(a.credential, "unauthorized", 401);
    const b = await a.payload(),
      stage = b.stage,
      ref = textField(b.evidence_reference, 4, 180),
      note = textField(b.note, 10, 900);
    require(
      typeof stage === "string" && stages.includes(stage) && ref && note &&
        b.confirm_accurate_and_authorized === true,
      "invalid_fields",
    );
    return partnerTransaction(db, a, async (tx, owner) => {
      const scope = await one(
        tx,
        `select status from jbro_network_staging.deal_rooms where id=$1 and
        (buyer_application_id=$2 or seller_application_id=$2) for update`,
        room,
        owner,
      );
      require(scope?.status === "signed", "signed_sale_contract_required", 409);
      const n = await one(
        tx,
        `select count(*)::int as n from jbro_network_staging.deal_execution_events
        where room_id=$1 and actor_application_id=$2 and created_at>=now()-interval '24 hours'`,
        room,
        owner,
      );
      require(Number(n.n) < 20, "daily_submission_limit", 429);
      const row = await one(
        tx,
        `insert into jbro_network_staging.deal_execution_events(room_id,stage,actor_application_id,evidence_reference,note)
        values($1,$2,$3,$4,$5) returning id`,
        room,
        stage,
        owner,
        ref,
        note,
      );
      await roomAudit(tx, room, "execution_evidence_submitted", String(row.id));
      return a.reply({
        event_id: Number(row.id),
        status: "submitted",
        note:
          "Evidence awaiting JBRO verification; no real-world milestone is confirmed.",
      }, 201);
    });
  }
  if (admin && a.method === "PATCH" && event !== null) {
    const b = await a.payload(), status = b.status;
    require(
      (status === "verified" || status === "rejected") &&
        b.confirm_reviewed_evidence === true,
      "verification_required",
    );
    return db.transaction(async (tx) => {
      const scope = await one(
        tx,
        "select status from jbro_network_staging.deal_rooms where id=$1 for update",
        room,
      );
      require(scope, "not_found", 404);
      require(scope.status === "signed", "signed_sale_contract_required", 409);
      const row = await one(
        tx,
        `update jbro_network_staging.deal_execution_events set status=$3,reviewed_at=now()
        where id=$1 and room_id=$2 and status='submitted' returning id`,
        event,
        room,
        status,
      );
      require(row, "not_found_or_already_reviewed", 409);
      await roomAudit(tx, room, "execution_" + status, String(event));
      return a.reply({ event_id: event, status });
    });
  }
}
