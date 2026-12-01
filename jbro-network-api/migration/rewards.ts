import type { Database, Tx } from "./repository.ts";
import {
  type Action,
  integer,
  maxAmount,
  one,
  partnerTransaction,
  pathId,
  requireCondition as require,
  rewardAudit,
  textField,
} from "./transaction_routes.ts";

const base = "/api/admin/rewards";
const roles = [
  "buyer_introduction",
  "supplier_introduction",
  "verification",
  "execution",
];

export function feeMicrounits(value: unknown, bps: unknown) {
  return Number(BigInt(String(value)) * BigInt(String(bps)) / 10_000n);
}

async function details(tx: Tx, id: unknown) {
  const deal = await one(
    tx,
    `select d.id,d.title,d.deal_value_won,d.currency,d.fee_bps,d.reward_share_pct,d.status,d.signed_reference,
    coalesce(p.discount_won,0)::bigint as coupon_discount_won,p.application_id as coupon_holder_id
    from jbro_network_staging.reward_deals d left join jbro_network_staging.promo_fee_coupons p on p.reward_deal_id=d.id
    where d.id=$1`,
    id,
  );
  const contributors = await tx.query(
    `select c.id,c.application_id,c.role,c.allocation_pct,c.agreement_reference,
    a.organization,s.id as settlement_id,s.approved_won,s.status as settlement_status,s.payout_reference
    from jbro_network_staging.reward_contributors c join jbro_network_staging.partner_applications a on a.id=c.application_id
    left join jbro_network_staging.reward_settlements s on s.contributor_id=c.id where c.deal_id=$1 order by c.id`,
    [id],
  );
  const receipt = await one(
    tx,
    "select coalesce(sum(amount_won),0)::bigint as received from jbro_network_staging.reward_receipts where deal_id=$1",
    id,
  );
  const value = Number(deal.deal_value_won);
  const discount = Number(deal.coupon_discount_won);
  const gross = feeMicrounits(value, deal.fee_bps);
  const ceiling = Math.max(0, gross - discount);
  const received = Number(receipt.received);
  const pool = Number(
    BigInt(received) * BigInt(String(deal.reward_share_pct)) / 100n,
  );
  return {
    ...deal,
    deal_value_won: value,
    coupon_discount_won: discount,
    contributors,
    gross_commission_won: gross,
    commission_ceiling_won: ceiling,
    commission_received_won: received,
    reward_pool_won: pool,
    jbro_retained_before_costs_won: received - pool,
    allocation_total_pct: contributors.reduce(
      (n, c) => n + Number(c.allocation_pct),
      0,
    ),
    deal_value_minor: value,
    gross_commission_minor: gross,
    coupon_discount_minor: discount,
    commission_ceiling_minor: ceiling,
    commission_received_minor: received,
    reward_pool_minor: pool,
    jbro_retained_before_costs_minor: received - pool,
    minor_unit_digits: deal.currency === "USD" ? 2 : 0,
  };
}

export async function rewards(db: Database, a: Action) {
  if (a.method === "GET" && a.path === "/api/partner/rewards") {
    const rewards = await partnerTransaction(
      db,
      a,
      (tx, id) =>
        tx.query(
          `select d.id as deal_id,d.title,d.currency,d.status as deal_status,c.role,
      c.allocation_pct,s.approved_won,s.status as settlement_status from jbro_network_staging.reward_contributors c
      join jbro_network_staging.reward_deals d on d.id=c.deal_id left join jbro_network_staging.reward_settlements s on s.contributor_id=c.id
      where c.application_id=$1 and d.status in ('signed','closed') order by d.created_at desc,d.id desc limit 100`,
          [id],
        ),
    );
    return a.reply({
      rewards,
      note:
        "Only signed agreements appear. XP is not money; no automatic payment.",
    });
  }
  if (a.path === base && a.method === "GET") {
    const deals = await db.transaction(async (tx) => {
      const rows = await tx.query(
        "select id from jbro_network_staging.reward_deals order by id desc limit 50",
        [],
      );
      const result = [];
      for (const { id } of rows) result.push(await details(tx, id));
      return result;
    });
    return a.reply({ deals });
  }
  if (a.method !== "POST") return;
  if (a.path === base) {
    const body = await a.payload();
    const currency = body.currency === undefined ? "KRW" : body.currency;
    const title = textField(body.title, 8, 160);
    const value = currency === "USD"
      ? body.deal_value_minor
      : body.deal_value_won;
    const share = body.reward_share_pct === undefined
      ? 30
      : body.reward_share_pct;
    require(
      title && (currency === "KRW" || currency === "USD") &&
        integer(value, 1, maxAmount) && integer(share, 0, 40),
      "invalid_fields",
    );
    return db.transaction(async (tx) => {
      const row = await one(
        tx,
        `insert into jbro_network_staging.reward_deals(title,deal_value_won,currency,reward_share_pct)
        values ($1,$2,$3,$4) returning id`,
        title,
        value,
        currency,
        share,
      );
      await rewardAudit(tx, row.id, "draft_created");
      return a.reply({ deal_id: Number(row.id), status: "draft" }, 201);
    });
  }
  const settle = a.path.match(
    /^\/api\/admin\/rewards\/settlements\/(\d+)\/mark-paid$/,
  );
  if (settle) {
    const id = pathId(settle[1]);
    const b = await a.payload();
    const ref = textField(b.payout_reference, 4, 160);
    require(
      ref && b.confirm_bank_payment === true,
      "payment_evidence_required",
    );
    return db.transaction(async (tx) => {
      const row = await one(
        tx,
        `update jbro_network_staging.reward_settlements set status='paid',payout_reference=$2,paid_at=now()
        where id=$1 and status='approved' returning contributor_id`,
        id,
        ref,
      );
      require(row, "not_found_or_already_paid", 409);
      const deal = await one(
        tx,
        "select deal_id from jbro_network_staging.reward_contributors where id=$1",
        row.contributor_id,
      );
      await rewardAudit(tx, deal.deal_id, "payment_marked", ref);
      return a.reply({
        status: "paid",
        note:
          "This records a reported external transfer; the system does not send money.",
      });
    });
  }
  const m = a.path.match(
    /^\/api\/admin\/rewards\/(\d+)\/(contributors|sign|receipts|approve-settlements)$/,
  );
  if (!m) return;
  const id = pathId(m[1]);
  require(m[2] !== "sign", "platform_contract_signatures_required", 409);
  const b = await a.payload();
  if (m[2] === "contributors") {
    const aid = b.application_id, role = b.role, percent = b.allocation_pct;
    const ref = textField(b.agreement_reference, 4, 160);
    require(
      integer(aid) && typeof role === "string" && roles.includes(role) &&
        integer(percent, 1, 100) && ref,
      "invalid_fields",
    );
    return db.transaction(async (tx) => {
      const deal = await one(
        tx,
        "select status from jbro_network_staging.reward_deals where id=$1 for update",
        id,
      );
      require(deal, "not_found", 404);
      require(deal.status === "draft", "agreement_locked", 409);
      require(
        !await one(
          tx,
          "select 1 from jbro_network_staging.reward_contracts where deal_id=$1 limit 1",
          id,
        ),
        "contracts_already_issued",
        409,
      );
      require(
        await one(
          tx,
          "select id from jbro_network_staging.partner_applications where id=$1 and status='approved'",
          aid,
        ),
        "partner_not_approved",
        409,
      );
      const sum = await one(
        tx,
        "select coalesce(sum(allocation_pct),0)::int as total from jbro_network_staging.reward_contributors where deal_id=$1",
        id,
      );
      require(
        Number(sum.total) + percent <= 100,
        "allocation_exceeds_100",
        409,
      );
      const row = await one(
        tx,
        `insert into jbro_network_staging.reward_contributors(deal_id,application_id,role,allocation_pct,agreement_reference)
        values ($1,$2,$3,$4,$5) on conflict(deal_id,application_id,role) do nothing returning id`,
        id,
        aid,
        role,
        percent,
        ref,
      );
      require(row, "duplicate_contribution", 409);
      await rewardAudit(tx, id, "contributor_added", ref);
      return a.reply({ contributor_id: Number(row.id) }, 201);
    });
  }
  const isReceipt = m[2] === "receipts";
  const currency = b.currency === undefined ? "KRW" : b.currency;
  const amount = currency === "USD" ? b.amount_minor : b.amount_won;
  const ref = textField(b.bank_reference, 4, 160);
  if (isReceipt) {
    require(
      integer(amount, 1, maxAmount) && ref && b.confirm_bank_received === true,
      "verified_receipt_required",
    );
  } else {require(
      b.confirm_compliance_review === true,
      "compliance_review_required",
    );}
  return db.transaction(async (tx) => {
    const deal = await one(
      tx,
      "select id,status,currency from jbro_network_staging.reward_deals where id=$1 for update",
      id,
    );
    require(deal, "not_found", 404);
    require(deal.status === "signed", "signed_agreement_required", 409);
    if (isReceipt) {
      require(deal.currency === currency, "currency_mismatch", 409);
    }
    const existing = await one(
      tx,
      `select 1 from jbro_network_staging.reward_settlements s join jbro_network_staging.reward_contributors c
      on c.id=s.contributor_id where c.deal_id=$1 limit 1`,
      id,
    );
    require(
      !existing,
      isReceipt
        ? "settlement_locked_after_approval"
        : "settlement_already_approved",
      409,
    );
    const detail = await details(tx, id);
    if (isReceipt) {
      require(
        detail.commission_ceiling_won > 0,
        "commission_waived_by_first_trade_coupon",
        409,
      );
      require(
        detail.commission_received_won + Number(amount) <=
          detail.commission_ceiling_won,
        "fee_receipts_exceed_ceiling",
        409,
      );
      const row = await one(
        tx,
        `insert into jbro_network_staging.reward_receipts(deal_id,amount_won,bank_reference)
        values ($1,$2,$3) on conflict(deal_id,bank_reference) do nothing returning id`,
        id,
        amount,
        ref,
      );
      require(row, "duplicate_bank_reference", 409);
      await rewardAudit(tx, id, "commission_received", ref);
      return a.reply({ receipt_id: Number(row.id) }, 201);
    }
    require(detail.commission_received_won > 0, "commission_not_received", 409);
    require(
      detail.allocation_total_pct === 100,
      "allocations_must_total_100",
      409,
    );
    for (const c of detail.contributors) {
      const amount = Number(
        BigInt(detail.reward_pool_won) * BigInt(String(c.allocation_pct)) /
          100n,
      );
      await tx.query(
        "insert into jbro_network_staging.reward_settlements(contributor_id,approved_won) values ($1,$2)",
        [c.id, amount],
      );
    }
    await rewardAudit(tx, id, "settlements_approved");
    return a.reply({
      status: "approved",
      note:
        "No money was transferred. Approved amounts are ledger entries only.",
    });
  });
}
