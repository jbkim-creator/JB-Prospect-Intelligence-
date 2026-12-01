import type { Database } from "./repository.ts";

export function first10kFunnel(db: Database) {
  return db.transaction(async (tx) => {
    const sources = await tx.query(
      `WITH leads AS (
SELECT id,status,role,
COALESCE(NULLIF(substring(summary from '\\[Referral: ([A-Za-z0-9_-]{1,40})\\]'),''),'UNATTRIBUTED') AS source,
(summary LIKE '[FIRST10K coupon request]%') AS interested
FROM jbro_network_staging.partner_applications
)
SELECT l.source,
count(DISTINCT l.id)::int AS applications,
count(DISTINCT l.id) FILTER (WHERE l.interested)::int AS coupon_requests,
count(DISTINCT l.id) FILTER (WHERE l.status='approved')::int AS approved_applications,
count(DISTINCT l.id) FILTER (WHERE l.interested AND l.status='approved')::int AS approved_coupon_interest,
count(DISTINCT p.id)::int AS issued_coupons
FROM leads l
LEFT JOIN jbro_network_staging.promo_fee_coupons p ON p.application_id=l.id AND p.campaign='FIRST10K'
GROUP BY l.source
ORDER BY count(DISTINCT l.id) DESC,l.source ASC LIMIT 100`,
      [],
    );
    const [appCounts] = await tx.query(
      `SELECT count(*)::int AS applications,
count(*) FILTER (WHERE summary LIKE '[FIRST10K coupon request]%')::int AS coupon_requests,
count(*) FILTER (WHERE status='approved')::int AS approved_applications
FROM jbro_network_staging.partner_applications`,
      [],
    );
    const [issued] = await tx.query(
      `SELECT count(*)::int AS coupon_count,
COALESCE(sum(discount_won) FILTER (WHERE currency='USD'),0)::bigint AS waived_usd_minor
FROM jbro_network_staging.promo_fee_coupons WHERE campaign='FIRST10K'`,
      [],
    );
    const [completed] = await tx.query(
      `WITH latest_stage AS (
SELECT DISTINCT ON (room_id,stage) room_id,stage,status
FROM jbro_network_staging.deal_execution_events
ORDER BY room_id,stage,created_at DESC,id DESC
), completed_rooms AS (
SELECT dr.id,r.deal_value_won AS value_minor
FROM jbro_network_staging.deal_rooms dr
JOIN jbro_network_staging.reward_deals r ON r.id=dr.reward_deal_id AND r.currency='USD'
WHERE EXISTS (
SELECT 1 FROM jbro_network_staging.deal_sale_contracts c WHERE c.room_id=dr.id AND c.status='signed'
)
AND (SELECT count(*) FROM latest_stage s WHERE s.room_id=dr.id AND s.status='verified')=4
AND NOT EXISTS (
SELECT 1 FROM latest_stage s WHERE s.room_id=dr.id AND s.status<>'verified'
)
)
SELECT count(*)::int AS completed_coupon_deals,
COALESCE(sum(value_minor),0)::bigint AS completed_coupon_gmv_usd_minor
FROM completed_rooms c
WHERE EXISTS (
SELECT 1 FROM jbro_network_staging.promo_fee_coupons p WHERE p.deal_room_id=c.id
AND p.campaign='FIRST10K' AND p.currency='USD'
)`,
      [],
    );
    return {
      totals: {
        ...appCounts,
        issued_coupons: issued.coupon_count,
        waived_usd_minor: issued.waived_usd_minor,
        ...completed,
      },
      sources,
      definitions: {
        "applications":
          "All submitted partner applications. Source extracted only from user-provided optional referral code.",
        "coupon_requests":
          "Applications that opted in with the FIRST10K coupon request tag; not approvals.",
        "approved_applications":
          "Approved partner applications, not approved coupons.",
        "issued_coupons":
          "Existing FIRST10K coupon issuance records; no coupon is automatically granted.",
        "waived_usd_minor":
          "Sum of recorded USD coupon discount in cents; not a cash marketing expense or JBRO fee receipt.",
        "completed_coupon_gmv_usd_minor":
          "Completed verified USD Deal Rooms linked to at least one issued FIRST10K coupon; counted once per deal. Association is not proof the coupon caused the transaction.",
        "attribution":
          "No visitor, click, conversion-rate, or email-open tracking. Codes can be user-entered and are not independently authenticated.",
        "privacy":
          "Admin-only grouped application counts, no names, emails, or customer identifiers.",
      },
    };
  });
}

export function gmvKpis(db: Database) {
  return db.transaction(async (tx) => {
    const rows = await tx.query(
      `WITH latest_stage AS (
SELECT DISTINCT ON (room_id,stage) room_id,stage,status
FROM jbro_network_staging.deal_execution_events
ORDER BY room_id,stage,created_at DESC,id DESC
), stages AS (
SELECT room_id,
bool_and(status='verified') AND count(*)=4 AS all_verified
FROM latest_stage
GROUP BY room_id
), sale AS (
SELECT r.id AS reward_deal_id,r.currency,r.deal_value_won AS value_minor,
dr.id AS room_id,
EXISTS (
SELECT 1 FROM jbro_network_staging.deal_sale_contracts c
WHERE c.room_id=dr.id AND c.status='signed'
) AS signed_contract,
COALESCE(st.all_verified,FALSE) AS fulfilled
FROM jbro_network_staging.reward_deals r
JOIN jbro_network_staging.deal_rooms dr ON dr.reward_deal_id=r.id
LEFT JOIN stages st ON st.room_id=dr.id
), receipt AS (
SELECT r.currency,COALESCE(sum(p.amount_won),0)::bigint AS receipts_minor,
count(p.id)::integer AS receipt_entries
FROM jbro_network_staging.reward_deals r
JOIN jbro_network_staging.reward_receipts p ON p.deal_id=r.id
GROUP BY r.currency
)
SELECT s.currency,
count(*) FILTER (WHERE s.signed_contract)::integer AS signed_deals,
COALESCE(sum(s.value_minor) FILTER (WHERE s.signed_contract),0)::bigint AS signed_gmv_minor,
count(*) FILTER (WHERE s.signed_contract AND s.fulfilled)::integer AS completed_deals,
COALESCE(sum(s.value_minor) FILTER (WHERE s.signed_contract AND s.fulfilled),0)::bigint AS completed_gmv_minor,
COALESCE(max(rc.receipts_minor),0)::bigint AS recorded_commission_minor,
COALESCE(max(rc.receipt_entries),0)::integer AS receipt_entries
FROM sale s LEFT JOIN receipt rc ON rc.currency=s.currency
GROUP BY s.currency`,
      [],
    );
    const receiptRows = await tx.query(
      `SELECT r.currency,COALESCE(sum(p.amount_won),0)::bigint AS amount,
count(p.id)::integer AS entries
FROM jbro_network_staging.reward_receipts p JOIN jbro_network_staging.reward_deals r ON r.id=p.deal_id
GROUP BY r.currency`,
      [],
    );
    const [counts] = await tx.query(
      `SELECT
(SELECT count(*) FROM jbro_network_staging.partner_applications WHERE status='approved') AS approved_partners,
(SELECT count(*) FROM jbro_network_staging.partner_opportunities WHERE status='qualified') AS qualified_opportunities,
(SELECT count(*) FROM jbro_network_staging.deal_rooms WHERE status='draft') AS draft_rooms,
(SELECT count(*) FROM jbro_network_staging.promo_fee_coupons WHERE campaign='FIRST10K') AS first10k_coupons`,
      [],
    );
    const empty = {
      signed_deals: 0,
      signed_gmv_minor: "0",
      completed_deals: 0,
      completed_gmv_minor: "0",
      recorded_commission_minor: "0",
      receipt_entries: 0,
    };
    const currencies = { USD: { ...empty }, KRW: { ...empty } };
    for (const row of rows) {
      if (row.currency !== "USD" && row.currency !== "KRW") continue;
      const { currency, ...metrics } = row;
      Object.assign(currencies[currency], metrics);
    }
    for (const row of receiptRows) {
      if (row.currency !== "USD" && row.currency !== "KRW") continue;
      Object.assign(currencies[row.currency], {
        recorded_commission_minor: row.amount,
        receipt_entries: row.entries,
      });
    }
    return {
      currencies,
      counts,
      definitions: {
        "signed_gmv":
          "Sum of deal value for reward deals linked to a room with a signed sale contract. Not a completed sale.",
        "completed_gmv":
          "Signed sale contract plus latest verified evidence in all four stages: inspection, shipment, delivery, payment. Administrative verification, not independent bank audit.",
        "recorded_commission":
          "Sum of recorded commission receipt entries, not independently reconciled to bank statements.",
        "currency":
          "USD minor units are cents; KRW minor units are won. Never add different currencies.",
        "period":
          "Lifetime since database creation; no monthly attribution or imported historic Gmail deals.",
      },
    };
  });
}
