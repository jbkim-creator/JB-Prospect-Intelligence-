import { tokenHash } from "./access.ts";
import type { Database, Tx } from "./repository.ts";
import {
  type Action,
  assent,
  canonical,
  integer,
  iso,
  maxAmount,
  one,
  partnerTransaction,
  pathId,
  requireCondition as require,
  roomAudit,
  type Row,
  signatureAudit,
  textField,
} from "./transaction_routes.ts";

const termFields = {
  buyer_legal_name: [3, 160],
  seller_legal_name: [3, 160],
  item_description: [10, 1400],
  quantity_unit: [2, 100],
  delivery_terms: [8, 500],
  inspection_terms: [8, 500],
  payment_terms: [8, 500],
  governing_law: [3, 180],
  dispute_resolution: [8, 500],
  additional_terms: [0, 1400],
};

function terms(obj: unknown) {
  require(
    obj && typeof obj === "object" && !Array.isArray(obj),
    "invalid_fields",
  );
  const data = obj as Row;
  const clean: Row = {};
  for (const [name, [min, max]] of Object.entries(termFields)) {
    const value = textField(
      Object.hasOwn(data, name) ? data[name] : "",
      min,
      max,
    );
    require(value !== null, "invalid_fields");
    clean[name] = value;
  }
  const currency = data.currency === undefined ? "KRW" : data.currency;
  require(currency === "KRW" || currency === "USD", "invalid_fields");
  const total = currency === "USD"
    ? data.total_contract_value_minor
    : data.total_contract_value_won;
  require(integer(total, 1, maxAmount), "invalid_fields");
  return {
    ...clean,
    currency,
    total_contract_value_minor: total,
    ...(currency === "KRW" ? { total_contract_value_won: total } : {}),
  };
}

const issuedAt =
  `to_char(issued_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') || '+00:00' as issued_at`;
const completedAt =
  `to_char(completed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') || '+00:00' as completed_at`;
export function currentContract(tx: Tx, id: unknown) {
  return one(
    tx,
    `select id,room_id,version,terms_json,document_sha256,status,${issuedAt},${completedAt}
    from jbro_network_staging.deal_sale_contracts where room_id=$1 order by version desc limit 1`,
    id,
  );
}

async function enriched(tx: Tx, room: Row, owner: number | null) {
  const common = {
    id: room.id,
    title: room.title,
    status: room.status,
    currency: room.currency,
  };
  const access = owner === null
    ? {
      reward_deal_id: room.reward_deal_id,
      buyer_application_id: room.buyer_application_id,
      seller_application_id: room.seller_application_id,
    }
    : {
      reward_deal_id: null,
      my_role: Number(room.buyer_application_id) === owner ? "buyer" : "seller",
    };
  const contract = await currentContract(tx, room.id);
  if (!contract) return { ...common, ...access };
  const assents = await tx.query(
    `select signer_role,accepted_at from jbro_network_staging.deal_sale_assents where contract_id=$1 order by signer_role`,
    [contract.id],
  );
  return {
    ...common,
    ...access,
    contract: {
      id: contract.id,
      version: contract.version,
      terms_json: contract.terms_json,
      document_sha256: contract.document_sha256,
      status: contract.status,
      signatures: assents.map((row) => ({
        role: row.signer_role,
        signed_at: iso(row.accepted_at),
      })),
    },
  };
}

export async function dealrooms(db: Database, a: Action) {
  if (
    a.method === "GET" &&
    (a.path === "/api/admin/deal-rooms" || a.path === "/api/partner/deal-rooms")
  ) {
    const list = async (tx: Tx, owner: number | null) => {
      const rooms = await tx.query(
        `select * from jbro_network_staging.deal_rooms
        where ($1::bigint is null or ((buyer_application_id=$1 or seller_application_id=$1) and status in ('issued','signed','cancelled')))
        order by id desc limit 50`,
        [owner],
      );
      const result = [];
      for (const room of rooms) result.push(await enriched(tx, room, owner));
      return a.reply({ rooms: result });
    };
    return a.path.startsWith("/api/admin/")
      ? db.transaction((tx) => list(tx, null))
      : partnerTransaction(db, a, list);
  }
  if (a.method === "POST" && a.path === "/api/admin/deal-rooms") {
    const b = await a.payload();
    const buyer = b.buyer_application_id,
      seller = b.seller_application_id,
      reward = b.reward_deal_id ?? null;
    const title = textField(b.title, 8, 160);
    require(
      integer(buyer) && integer(seller) && buyer !== seller && title &&
        (reward === null || integer(reward)),
      "invalid_fields",
    );
    const sale = terms(b.terms);
    return db.transaction(async (tx) => {
      const approved = await tx.query(
        "select id from jbro_network_staging.partner_applications where id in ($1,$2) and status='approved'",
        [buyer, seller],
      );
      require(
        approved.length === 2,
        "both_counterparties_must_be_approved",
        409,
      );
      if (reward !== null) {
        const linked = await one(
          tx,
          "select deal_value_won,currency,status from jbro_network_staging.reward_deals where id=$1 for update",
          reward,
        );
        require(linked?.status === "draft", "reward_deal_not_draft", 409);
        require(
          linked.currency === sale.currency &&
            Number(linked.deal_value_won) === sale.total_contract_value_minor,
          "reward_deal_value_mismatch",
          409,
        );
      }
      const row = await one(
        tx,
        `insert into jbro_network_staging.deal_rooms(buyer_application_id,seller_application_id,reward_deal_id,title,currency)
        values ($1,$2,$3,$4,$5) on conflict(reward_deal_id) do nothing returning id`,
        buyer,
        seller,
        reward,
        title,
        sale.currency,
      );
      require(row, "reward_deal_already_linked", 409);
      const id = Number(row.id);
      const content = canonical({
        document_type: "B2B SALE AND PURCHASE TERMS — PILOT",
        version: 1,
        deal_room_id: id,
        buyer_application_id: buyer,
        seller_application_id: seller,
        terms: sale,
        notices: [
          "This document is a bilateral buyer/seller sale agreement, not a JBRO commission agreement.",
          "The signers declare authority to bind their respective companies; platform access alone is not verified identity or qualified electronic signature.",
          "No funds, goods, title, inspection results or escrow services are transferred by this platform.",
          "Any taxes, export controls, sanctions, Incoterms, governing law and dispute terms require independent legal and commercial review.",
        ],
      });
      await tx.query(
        "insert into jbro_network_staging.deal_sale_contracts(room_id,version,terms_json,document_sha256) values($1,1,$2,$3)",
        [id, content, await tokenHash(content)],
      );
      await roomAudit(tx, id, "draft_created");
      return a.reply({ room_id: id, status: "draft" }, 201);
    });
  }
  const m = a.path.match(
    /^\/api\/(admin|partner)\/deal-rooms\/(\d+)\/(status|issue|accept)$/,
  );
  if (!m) return;
  const id = pathId(m[2]);
  if (a.method === "GET" && m[1] === "admin" && m[3] === "status") {
    return db.transaction(async (tx) => {
      const room = await one(
        tx,
        "select * from jbro_network_staging.deal_rooms where id=$1",
        id,
      );
      require(room, "not_found", 404);
      const data = await enriched(tx, room, null);
      const reward = room.reward_deal_id
        ? await one(
          tx,
          "select status,signed_reference from jbro_network_staging.reward_deals where id=$1",
          room.reward_deal_id,
        )
        : undefined;
      return a.reply({
        room: {
          ...data,
          ...(room.reward_deal_id ? { reward_status: reward ?? null } : {}),
        },
      });
    });
  }
  if (a.method === "POST" && m[1] === "admin" && m[3] === "issue") {
    require(
      (await a.payload()).confirm_sale_terms_legal_review === true,
      "legal_review_confirmation_required",
    );
    return db.transaction(async (tx) => {
      const room = await one(
        tx,
        "select status from jbro_network_staging.deal_rooms where id=$1 for update",
        id,
      );
      require(room, "not_found", 404);
      require(room.status === "draft", "not_draft", 409);
      const contract = await currentContract(tx, id);
      require(contract?.status === "draft", "contract_not_draft", 409);
      await tx.query(
        "update jbro_network_staging.deal_rooms set status='issued' where id=$1",
        [id],
      );
      await tx.query(
        "update jbro_network_staging.deal_sale_contracts set status='issued',issued_at=now() where id=$1",
        [contract.id],
      );
      await roomAudit(tx, id, "issued_for_signing");
      return a.reply({ status: "issued" });
    });
  }
  if (a.method === "POST" && m[1] === "partner" && m[3] === "accept") {
    require(a.credential, "unauthorized", 401);
    const { representative, hash } = assent(
      await a.payload(),
      "confirm_authorized_signatory",
    );
    const [fingerprint, agent] = await signatureAudit(a);
    return partnerTransaction(db, a, async (tx, owner) => {
      const room = await one(
        tx,
        `select * from jbro_network_staging.deal_rooms where id=$1 and status='issued'
        and (buyer_application_id=$2 or seller_application_id=$2) for update`,
        id,
        owner,
      );
      require(room, "not_found_or_locked", 404);
      const contract = await currentContract(tx, id);
      require(contract?.status === "issued", "contract_not_issued", 409);
      require(contract.document_sha256 === hash, "document_changed", 409);
      const role = Number(room.buyer_application_id) === owner
        ? "buyer"
        : "seller";
      const signed = await one(
        tx,
        `insert into jbro_network_staging.deal_sale_assents(contract_id,signer_role,application_id,representative,
        document_sha256,ip_hmac,user_agent) values($1,$2,$3,$4,$5,$6,$7) on conflict(contract_id,signer_role) do nothing returning id`,
        contract.id,
        role,
        owner,
        representative,
        hash,
        fingerprint,
        agent,
      );
      require(signed, "already_accepted", 409);
      const other = await one(
        tx,
        `select 1 from jbro_network_staging.deal_sale_assents where contract_id=$1 and signer_role<>$2 and document_sha256=$3`,
        contract.id,
        role,
        hash,
      );
      if (other) {
        await tx.query(
          "update jbro_network_staging.deal_rooms set status='signed' where id=$1",
          [id],
        );
        await tx.query(
          "update jbro_network_staging.deal_sale_contracts set status='signed',completed_at=now() where id=$1",
          [contract.id],
        );
        await roomAudit(tx, id, "sale_accepted_by_both", hash);
      } else await roomAudit(tx, id, "sale_acceptance", role);
      return a.reply({
        status: other ? "signed" : "issued",
        accepted_as: role,
      });
    });
  }
}
