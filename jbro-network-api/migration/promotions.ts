import type { Database } from "./repository.ts";
import { feeMicrounits } from "./rewards.ts";
import {
  type Action,
  integer,
  one,
  partnerTransaction,
  pathId,
  requireCondition as require,
  rewardAudit,
} from "./transaction_routes.ts";

const code = "FIRST10K";
const cap = 1_000_000;
const bps = 250;
const maxDiscount = feeMicrounits(cap, bps);

export async function promotions(db: Database, a: Action) {
  if (a.method === "GET" && a.path === "/api/public/first-trade-coupon") {
    return a.reply({
      code,
      currency: "USD",
      first_deal_value_waived_usd_cents: cap,
      jbro_fee_bps: bps,
      max_discount_usd_cents: maxDiscount,
      note:
        "FIRST10K: 0% platform trading fee on the first USD 10,000 of one qualifying transaction for one approved first-time fee-paying buyer OR seller, maximum saving USD 250. Subject to approval and written fee agreement naming the charging legal entity. No other-side or third-party fee relief. Not retroactive or stackable.",
    });
  }
  if (a.method === "GET" && a.path === "/api/partner/first-trade-coupon") {
    const coupon = await partnerTransaction(
      db,
      a,
      (tx, id) =>
        one(
          tx,
          `select p.campaign,p.currency,p.discount_won as discount_minor,p.deal_room_id,
      r.status as reward_deal_status from jbro_network_staging.promo_fee_coupons p join jbro_network_staging.reward_deals r on r.id=p.reward_deal_id
      where p.application_id=$1`,
          id,
        ),
    );
    return a.reply({
      coupon: coupon
        ? { ...coupon, discount_minor: Number(coupon.discount_minor) }
        : null,
      offer: code,
      currency: "USD",
      max_discount_usd_cents: maxDiscount,
      note:
        "Subject to eligibility approval; no coupon is active until JBRO attaches it to an eligible draft Deal Room.",
    });
  }
  const match = a.path.match(
    /^\/api\/admin\/rewards\/(\d+)\/first-trade-coupon$/,
  );
  if (a.method !== "POST" || !match) return;
  const id = pathId(match[1]), b = await a.payload(), owner = b.application_id;
  require(
    integer(owner) && b.confirm_eligibility_and_fee_terms === true,
    "eligibility_confirmation_required",
  );
  return db.transaction(async (tx) => {
    const app = await one(
      tx,
      "select status from jbro_network_staging.partner_applications where id=$1 for update",
      owner,
    );
    require(app?.status === "approved", "approved_partner_required", 409);
    const deal = await one(
      tx,
      "select status,deal_value_won,currency,fee_bps from jbro_network_staging.reward_deals where id=$1 for update",
      id,
    );
    require(deal?.status === "draft", "draft_reward_deal_required", 409);
    require(deal.currency === "USD", "usd_trade_required_for_first10m", 409);
    const room = await one(
      tx,
      `select id,status,currency,buyer_application_id,seller_application_id
      from jbro_network_staging.deal_rooms where reward_deal_id=$1 for update`,
      id,
    );
    require(room?.status === "draft", "linked_draft_sale_room_required", 409);
    require(room.currency === "USD", "usd_sale_contract_required", 409);
    require(
      [Number(room.buyer_application_id), Number(room.seller_application_id)]
        .includes(owner),
      "coupon_holder_must_be_counterparty",
      409,
    );
    require(
      !await one(
        tx,
        "select 1 from jbro_network_staging.reward_contracts where deal_id=$1 limit 1",
        id,
      ),
      "reward_terms_already_issued",
      409,
    );
    require(
      !await one(
        tx,
        "select 1 from jbro_network_staging.promo_fee_coupons where application_id=$1 or reward_deal_id=$2",
        owner,
        id,
      ),
      "coupon_already_claimed",
      409,
    );
    require(
      !await one(
        tx,
        `select 1 from jbro_network_staging.deal_rooms where (buyer_application_id=$1 or seller_application_id=$1)
      and status='signed' limit 1`,
        owner,
      ),
      "existing_signed_trade_ineligible",
      409,
    );
    require(
      !await one(
        tx,
        "select 1 from jbro_network_staging.reward_receipts where deal_id=$1 limit 1",
        id,
      ),
      "fee_receipt_already_recorded",
      409,
    );
    const amount = feeMicrounits(
      Math.min(Number(deal.deal_value_won), cap),
      bps,
    );
    require(amount > 0, "invalid_discount");
    const coupon = await one(
      tx,
      `insert into jbro_network_staging.promo_fee_coupons(application_id,reward_deal_id,deal_room_id,discount_won,currency,campaign)
      values($1,$2,$3,$4,'USD',$5) on conflict do nothing returning id`,
      owner,
      id,
      room.id,
      amount,
      code,
    );
    require(coupon, "coupon_already_claimed", 409);
    await rewardAudit(tx, id, "first_trade_coupon_issued", code + ":" + owner);
    return a.reply({
      coupon_id: Number(coupon.id),
      campaign: code,
      currency: "USD",
      discount_usd_cents: amount,
      fee_after_discount_usd_cents: Math.max(
        0,
        feeMicrounits(deal.deal_value_won, bps) - amount,
      ),
    }, 201);
  });
}
