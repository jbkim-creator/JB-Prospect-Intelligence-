import { tokenHash } from "./access.ts";
import type { Database, Tx } from "./repository.ts";
import { feeMicrounits } from "./rewards.ts";
import { conditions } from "./reward_contract_terms.ts";
import {
  type Action,
  assent,
  canonical,
  iso,
  one,
  partnerTransaction,
  pathId,
  requireCondition as require,
  rewardAudit,
  type Row,
  signatureAudit,
} from "./transaction_routes.ts";

const signatureFlags =
  `exists(select 1 from jbro_network_staging.reward_contract_assents s where s.contract_id=r.id and s.signer='partner') as partner_signed,
  exists(select 1 from jbro_network_staging.reward_contract_assents s where s.contract_id=r.id and s.signer='jbro') as jbro_signed`;

function frozenTerms(deal: Row, contributor: Row) {
  const value = Number(deal.deal_value_won);
  const discount = Number(deal.coupon_discount_won);
  return {
    type: "JBRO PARTICIPATION AND SUCCESS-FEE SHARING AGREEMENT (PILOT)",
    version: 1,
    issued_utc: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    parties: {
      platform:
        "JBRO / Jbro Capital Ltd. (legal name and registration to be verified)",
      participant: contributor.organization,
      application_id: Number(contributor.application_id),
    },
    transaction: {
      deal_reference: Number(deal.id),
      title: deal.title,
      currency: deal.currency,
      reference_deal_value_minor: value,
      currency_minor_unit_digits: deal.currency === "USD" ? 2 : 0,
      jbro_fee_rate_bps: 250,
      jbro_fee_side: "JBRO's one agreed 2.5% fee stream only",
      first_trade_discount_minor: discount,
      max_collectible_fee_minor: Math.max(
        0,
        feeMicrounits(value, 250) - discount,
      ),
    },
    reward: {
      pool_percent_of_commission_received: deal.reward_share_pct,
      participant_pool_allocation_percent: contributor.allocation_pct,
      participant_role: contributor.role,
      participation_terms_reference: contributor.agreement_reference,
    },
    conditions,
  };
}

export async function contracts(db: Database, a: Action) {
  if (a.method === "GET" && a.path === "/api/partner/contracts") {
    const contracts = await partnerTransaction(
      db,
      a,
      (tx, id) =>
        tx.query(
          `select r.id,r.deal_id,r.version,r.status,r.agreement_text,r.agreement_sha256,
      d.title,${signatureFlags} from jbro_network_staging.reward_contracts r
      join jbro_network_staging.reward_contributors c on c.id=r.contributor_id
      join jbro_network_staging.reward_deals d on d.id=r.deal_id where c.application_id=$1 order by r.id desc limit 100`,
          [id],
        ),
    );
    return a.reply({ contracts });
  }
  const signature = a.path.match(
    /^\/api\/(admin|partner)\/contracts\/(\d+)\/(countersign|accept)$/,
  );
  if (
    a.method === "POST" && signature &&
    ((signature[1] === "admin") === (signature[3] === "countersign"))
  ) {
    const id = pathId(signature[2]);
    const isAdmin = signature[1] === "admin";
    const body = await a.payload();
    const { representative, hash } = assent(
      body,
      isAdmin ? "confirm_company_authority" : "confirm_authorized_signatory",
    );
    const [fingerprint, agent] = await signatureAudit(a);
    const record = async (tx: Tx, owner: number | null) => {
      const found = await one(
        tx,
        `select r.id,r.agreement_sha256,r.deal_id from jbro_network_staging.reward_contracts r
        join jbro_network_staging.reward_contributors c on c.id=r.contributor_id
        join jbro_network_staging.reward_deals d on d.id=r.deal_id
        where r.id=$1 and ($2::bigint is null or c.application_id=$2) and d.status='draft' for update of d,r`,
        id,
        owner,
      );
      require(found, "not_found_or_locked", 404);
      require(found.agreement_sha256 === hash, "document_changed", 409);
      const signer = isAdmin ? "jbro" : "partner";
      const row = await one(
        tx,
        `insert into jbro_network_staging.reward_contract_assents(contract_id,signer,application_id,representative,
        document_sha256,ip_hmac,user_agent) values($1,$2,$3,$4,$5,$6,$7)
        on conflict(contract_id,signer) do nothing returning id`,
        id,
        signer,
        owner,
        representative,
        hash,
        fingerprint,
        agent,
      );
      require(row, "already_accepted", 409);
      const other = await one(
        tx,
        "select 1 from jbro_network_staging.reward_contract_assents where contract_id=$1 and signer<>$2",
        id,
        signer,
      );
      if (other) {
        await tx.query(
          "update jbro_network_staging.reward_contracts set status='fully_signed',completed_at=now() where id=$1",
          [id],
        );
      }
      if (isAdmin) {
        await rewardAudit(
          tx,
          found.deal_id,
          "platform_countersigned",
          String(id),
        );
      }
      return a.reply({
        status: other ? "fully_signed" : "pending",
        contract_id: id,
      });
    };
    return isAdmin
      ? db.transaction((tx) => record(tx, null))
      : partnerTransaction(db, a, record);
  }
  const match = a.path.match(
    /^\/api\/admin\/rewards\/(\d+)\/contracts(?:\/(issue|finalize))?$/,
  );
  if (!match) return;
  const id = pathId(match[1]);
  if (a.method === "GET" && !match[2]) {
    const rows = await db.transaction((tx) =>
      tx.query(
        `select r.id,r.deal_id,r.contributor_id,r.version,r.status,r.agreement_sha256,r.agreement_text,
      r.completed_at,a.organization,c.application_id,c.role,c.allocation_pct,${signatureFlags} from jbro_network_staging.reward_contracts r
      join jbro_network_staging.reward_contributors c on c.id=r.contributor_id
      join jbro_network_staging.partner_applications a on a.id=c.application_id where r.deal_id=$1 order by r.id`,
        [id],
      )
    );
    return a.reply({
      contracts: rows.map((row) => ({
        ...row,
        completed_at: iso(row.completed_at),
      })),
    });
  }
  if (a.method !== "POST" || !match[2]) return;
  const body = await a.payload();
  if (match[2] === "issue") {
    require(
      body.confirm_legal_terms_reviewed === true,
      "legal_terms_review_confirmation_required",
    );
    return db.transaction(async (tx) => {
      const deal = await one(
        tx,
        `select d.id,d.title,d.deal_value_won,d.currency,d.reward_share_pct,d.status,
        coalesce(p.discount_won,0)::bigint as coupon_discount_won from jbro_network_staging.reward_deals d
        left join jbro_network_staging.promo_fee_coupons p on p.reward_deal_id=d.id where d.id=$1 for update of d`,
        id,
      );
      require(deal, "not_found", 404);
      require(deal.status === "draft", "deal_not_draft", 409);
      require(
        !await one(
          tx,
          "select 1 from jbro_network_staging.reward_contracts where deal_id=$1 limit 1",
          id,
        ),
        "contracts_already_issued",
        409,
      );
      const rows = await tx.query(
        `select c.id,c.application_id,c.role,c.allocation_pct,c.agreement_reference,a.organization
        from jbro_network_staging.reward_contributors c join jbro_network_staging.partner_applications a on a.id=c.application_id
        where c.deal_id=$1 and a.status='approved' order by c.id`,
        [id],
      );
      require(
        rows.reduce((n, row) => n + Number(row.allocation_pct), 0) === 100,
        "approved_allocations_must_total_100",
        409,
      );
      for (const row of rows) {
        const document = canonical(frozenTerms(deal, row));
        await tx.query(
          `insert into jbro_network_staging.reward_contracts(deal_id,contributor_id,agreement_text,agreement_sha256)
          values($1,$2,$3,$4)`,
          [id, row.id, document, await tokenHash(document)],
        );
      }
      await rewardAudit(tx, id, "platform_contracts_issued");
      return a.reply({ status: "pending", contracts_count: rows.length }, 201);
    });
  }
  require(
    body.confirm_all_party_authority_checked === true,
    "legal_verification_required",
  );
  return db.transaction(async (tx) => {
    const deal = await one(
      tx,
      "select id,status from jbro_network_staging.reward_deals where id=$1 for update",
      id,
    );
    require(deal, "not_found", 404);
    require(deal.status === "draft", "already_signed", 409);
    const linked = await one(
      tx,
      "select id,status from jbro_network_staging.deal_rooms where reward_deal_id=$1",
      id,
    );
    require(
      !linked || linked.status === "signed",
      "buyer_seller_sale_contract_not_signed",
      409,
    );
    const rows = await tx.query(
      `select r.id,r.status,r.agreement_sha256,(select count(*) from jbro_network_staging.reward_contract_assents s
      where s.contract_id=r.id and s.document_sha256=r.agreement_sha256) as signatures
      from jbro_network_staging.reward_contracts r where r.deal_id=$1 order by r.id`,
      [id],
    );
    const contribution = await one(
      tx,
      "select count(*) as n,coalesce(sum(allocation_pct),0) as total from jbro_network_staging.reward_contributors where deal_id=$1",
      id,
    );
    require(
      rows.length > 0 && rows.length === Number(contribution.n) &&
        Number(contribution.total) === 100 &&
        rows.every((r) =>
          r.status === "fully_signed" && Number(r.signatures) === 2
        ),
      "all_parties_must_sign",
      409,
    );
    const bundle = await tokenHash(
      rows.map((r) => r.agreement_sha256).join(""),
    );
    await tx.query(
      "update jbro_network_staging.reward_deals set status='signed',signed_reference=$2,signed_at=now() where id=$1",
      [id, "PLATFORM-SHA256-" + bundle.slice(0, 40)],
    );
    await rewardAudit(
      tx,
      id,
      "platform_agreements_finalized",
      bundle.slice(0, 40),
    );
    return a.reply({
      status: "signed",
      contract_count: rows.length,
      bundle_sha256: bundle,
    });
  });
}
