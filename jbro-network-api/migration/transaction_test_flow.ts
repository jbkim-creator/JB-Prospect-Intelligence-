import { tokenHash } from "./access.ts";
import { canonical } from "./transaction_routes.ts";

type Call = (
  path: string,
  method: string,
  status: number,
  auth?: string,
  body?: unknown,
) => Promise<Record<string, any>>;

function assertValue(value: unknown, expected: unknown, context: string) {
  if (value !== expected) {
    throw Error(context + ": expected " + expected + ", received " + value);
  }
}

export async function runTransactionFlow(
  call: Call,
  admin: string,
  tag: string,
) {
  const ids: number[] = [], keys: string[] = [];
  for (const role of ["Buyer", "Supplier", "Service partner"]) {
    const i = ids.length + 1;
    const intake = await call(
      "/api/partner-applications",
      "POST",
      201,
      undefined,
      {
        organization: tag + " " + i,
        email: tag + "-" + i + "@example.invalid",
        country: "KR",
        role,
        summary: "Synthetic migration QA only. No real entity or transaction.",
        consent: true,
      },
    );
    const id = Number(intake.reference.split("-").at(-1));
    ids.push(id);
    await call(`/api/admin/applications/${id}`, "PATCH", 200, admin, {
      status: "approved",
    });
    const access = await call(
      `/api/admin/applications/${id}/issue-access`,
      "POST",
      200,
      admin,
    );
    keys.push(access.access_token);
  }
  const [buyer, seller, outsider] = keys;
  const [...appIds] = ids;
  const publicOffer = await call("/api/public/first-trade-coupon", "GET", 200);
  assertValue(publicOffer.max_discount_usd_cents, 25000, "offer limit");
  await call("/api/admin/rewards", "GET", 401);
  const deal = await call("/api/admin/rewards", "POST", 201, admin, {
    title: tag + " QA reward",
    currency: "USD",
    deal_value_minor: 2_000_000,
    reward_share_pct: 30,
  });
  const reward = "/api/admin/rewards/" + deal.deal_id;
  await call(reward + "/sign", "POST", 409, admin);
  await call(reward + "/receipts", "POST", 409, admin, {
    currency: "USD",
    amount_minor: 100,
    bank_reference: tag + " pending",
    confirm_bank_received: true,
  });
  await call(reward + "/contributors", "POST", 201, admin, {
    application_id: appIds[0],
    role: "buyer_introduction",
    allocation_pct: 100,
    agreement_reference: tag + " simulation",
  });
  await call(reward + "/contributors", "POST", 409, admin, {
    application_id: appIds[1],
    role: "supplier_introduction",
    allocation_pct: 1,
    agreement_reference: tag + " simulation",
  });
  const terms = {
    buyer_legal_name: "Synthetic QA buyer LLC",
    seller_legal_name: "Synthetic QA seller LLC",
    item_description: "Synthetic staging equipment fixture.",
    quantity_unit: "1 QA unit",
    delivery_terms: "Fictional delivery only.",
    inspection_terms: "Fictional inspection only.",
    payment_terms: "No actual payment is requested.",
    governing_law: "Simulation only",
    dispute_resolution: "Synthetic testing only.",
    currency: "USD",
    total_contract_value_minor: 2_000_000,
  };
  const draft = await call("/api/admin/deal-rooms", "POST", 201, admin, {
    title: tag + " QA sale",
    buyer_application_id: appIds[0],
    seller_application_id: appIds[1],
    reward_deal_id: deal.deal_id,
    terms,
  });
  const room = draft.room_id;
  const adminRoom = "/api/admin/deal-rooms/" + room,
    partnerRoom = "/api/partner/deal-rooms/" + room;
  await call("/api/admin/deal-rooms", "GET", 200, admin);
  await call(partnerRoom + "/contract-export", "GET", 404, buyer);
  await call(reward + "/first-trade-coupon", "POST", 409, admin, {
    application_id: appIds[2],
    confirm_eligibility_and_fee_terms: true,
  });
  const coupon = await call(
    reward + "/first-trade-coupon",
    "POST",
    201,
    admin,
    { application_id: appIds[0], confirm_eligibility_and_fee_terms: true },
  );
  assertValue(coupon.discount_usd_cents, 25_000, "first trade discount");
  assertValue(coupon.fee_after_discount_usd_cents, 25_000, "net fee limit");
  await call(reward + "/first-trade-coupon", "POST", 409, admin, {
    application_id: appIds[0],
    confirm_eligibility_and_fee_terms: true,
  });
  assertValue(
    (await call("/api/partner/first-trade-coupon", "GET", 200, buyer)).coupon
      .discount_minor,
    25_000,
    "private coupon",
  );
  assertValue(
    (await call("/api/partner/first-trade-coupon", "GET", 200, seller)).coupon,
    null,
    "coupon isolation",
  );
  await call(reward + "/contracts/issue", "POST", 201, admin, {
    confirm_legal_terms_reviewed: true,
  });
  await call(reward + "/contracts/issue", "POST", 409, admin, {
    confirm_legal_terms_reviewed: true,
  });
  const list = await call(reward + "/contracts", "GET", 200, admin);
  const participation = list.contracts[0];
  assertValue(
    await tokenHash(participation.agreement_text),
    participation.agreement_sha256,
    "immutable fee agreement",
  );
  assertValue(
    (await call("/api/partner/contracts", "GET", 200, seller)).contracts.length,
    0,
    "fee agreement isolation",
  );
  const partnerFee = await call("/api/partner/contracts", "GET", 200, buyer);
  assertValue(
    partnerFee.contracts[0].agreement_sha256,
    participation.agreement_sha256,
    "partner fee agreement",
  );
  await call(reward + "/contracts/finalize", "POST", 409, admin, {
    confirm_all_party_authority_checked: true,
  });
  const grant = {
    representative: "Synthetic QA tester",
    confirm_read_and_accept: true,
  };
  const feeAccept = {
    ...grant,
    document_sha256: participation.agreement_sha256,
    confirm_authorized_signatory: true,
  };
  await call(
    `/api/partner/contracts/${participation.id}/accept`,
    "POST",
    404,
    seller,
    feeAccept,
  );
  await call(
    `/api/partner/contracts/${participation.id}/accept`,
    "POST",
    200,
    buyer,
    feeAccept,
  );
  await call(
    `/api/partner/contracts/${participation.id}/accept`,
    "POST",
    409,
    buyer,
    feeAccept,
  );
  await call(
    `/api/admin/contracts/${participation.id}/countersign`,
    "POST",
    200,
    admin,
    {
      ...grant,
      document_sha256: participation.agreement_sha256,
      confirm_company_authority: true,
    },
  );
  await call(adminRoom + "/issue", "POST", 200, admin, {
    confirm_sale_terms_legal_review: true,
  });
  const privateRoom = (await call("/api/partner/deal-rooms", "GET", 200, buyer))
    .rooms.find((r: Record<string, unknown>) => Number(r.id) === room);
  assertValue(privateRoom.reward_deal_id, null, "broker fee reference hidden");
  assertValue(
    Object.hasOwn(privateRoom, "seller_application_id"),
    false,
    "private owner ID omitted",
  );
  const sale = privateRoom.contract;
  const saleAccept = {
    ...grant,
    document_sha256: sale.document_sha256,
    confirm_authorized_signatory: true,
  };
  await call(partnerRoom + "/accept", "POST", 404, outsider, saleAccept);
  await call(partnerRoom + "/accept", "POST", 409, buyer, {
    ...saleAccept,
    document_sha256: "0".repeat(64),
  });
  assertValue(
    (await call(partnerRoom + "/accept", "POST", 200, buyer, saleAccept))
      .status,
    "issued",
    "one signature insufficient",
  );
  assertValue(
    (await call(partnerRoom + "/accept", "POST", 200, seller, saleAccept))
      .status,
    "signed",
    "two assents recorded",
  );
  await call(adminRoom + "/status", "GET", 200, admin);
  await call(partnerRoom + "/contract-export", "GET", 404, outsider);
  for (const [route, key] of [[adminRoom, admin], [partnerRoom, buyer]]) {
    const { export_sha256, ...record } = await call(
      route + "/contract-export",
      "GET",
      200,
      key,
    );
    assertValue(
      await tokenHash(canonical(record)),
      export_sha256,
      "export SHA-256",
    );
    assertValue(
      await tokenHash(record.document_text),
      record.document_sha256,
      "sale document SHA-256",
    );
    assertValue(record.assents.length, 2, "signed by both parties");
  }
  await call(reward + "/contracts/finalize", "POST", 200, admin, {
    confirm_all_party_authority_checked: true,
  });
  assertValue(
    (await call("/api/partner/rewards", "GET", 200, seller)).rewards.length,
    0,
    "reward isolation",
  );
  assertValue(
    (await call("/api/partner/rewards", "GET", 200, buyer)).rewards[0]
      .deal_status,
    "signed",
    "reward status",
  );
  await call(reward + "/approve-settlements", "POST", 409, admin, {
    confirm_compliance_review: true,
  });
  await call(reward + "/receipts", "POST", 400, admin, {
    currency: "USD",
    amount_minor: 25_000,
    bank_reference: tag + " QA receipt",
  });
  await call(reward + "/receipts", "POST", 409, admin, {
    currency: "USD",
    amount_minor: 25_001,
    bank_reference: tag + " QA receipt",
    confirm_bank_received: true,
  });
  await call(reward + "/receipts", "POST", 201, admin, {
    currency: "USD",
    amount_minor: 25_000,
    bank_reference: tag + " QA receipt",
    confirm_bank_received: true,
  });
  await call(reward + "/approve-settlements", "POST", 200, admin, {
    confirm_compliance_review: true,
  });
  await call(reward + "/approve-settlements", "POST", 409, admin, {
    confirm_compliance_review: true,
  });
  const ledger = (await call("/api/admin/rewards", "GET", 200, admin)).deals
    .find((r: Record<string, unknown>) => Number(r.id) === deal.deal_id);
  assertValue(ledger.reward_pool_minor, 7_500, "allocation after fee evidence");
  const settlementId = ledger.contributors[0].settlement_id;
  await call(
    `/api/admin/rewards/settlements/${settlementId}/mark-paid`,
    "POST",
    400,
    admin,
    { payout_reference: tag + " QA payout" },
  );
  await call(
    `/api/admin/rewards/settlements/${settlementId}/mark-paid`,
    "POST",
    200,
    admin,
    { payout_reference: tag + " QA payout", confirm_bank_payment: true },
  );
  await call(partnerRoom + "/execution", "GET", 404, outsider);
  for (const stage of ["inspection", "shipment", "delivery", "payment"]) {
    const event = await call(partnerRoom + "/execution", "POST", 201, buyer, {
      stage,
      evidence_reference: tag + " QA " + stage,
      note: "Synthetic validation only. No real-world milestone.",
      confirm_accurate_and_authorized: true,
    });
    const url = adminRoom + "/execution/" + event.event_id;
    await call(url, "PATCH", 400, admin, { status: "verified" });
    await call(url, "PATCH", 200, admin, {
      status: "verified",
      confirm_reviewed_evidence: true,
    });
    await call(url, "PATCH", 409, admin, {
      status: "verified",
      confirm_reviewed_evidence: true,
    });
  }
  assertValue(
    (await call(adminRoom + "/execution", "GET", 200, admin)).events.length,
    4,
    "admin evidence listing",
  );
  assertValue(
    (await call(partnerRoom + "/execution", "GET", 200, seller)).events.length,
    4,
    "counterparty evidence listing",
  );
  const metrics = await call("/api/admin/gmv-kpis", "GET", 200, admin);
  assertValue(
    Number(metrics.currencies.USD.completed_gmv_minor),
    2_000_000,
    "verified GMV",
  );
  assertValue(
    Number(metrics.currencies.USD.recorded_commission_minor),
    25_000,
    "recorded commission",
  );
}
