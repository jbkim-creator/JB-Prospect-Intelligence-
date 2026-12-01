import type { Database } from "./repository.ts";

type Row = Record<string, unknown>;

class InputError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const keyPattern = /^[A-Z0-9][A-Z0-9_-]{2,63}$/;
const closingColumns = [
  "deal_key",
  "sector",
  "title",
  "stage",
  "source_ref",
  "blocker",
  "next_action",
  "due_date",
  "fee_state",
  "fee_evidence",
  "handoff_ref",
  "currency",
  "indicative_value_minor",
] as const;
const matchingColumns = [
  "line_key",
  "side",
  "mpn",
  "manufacturer",
  "quantity",
  "currency",
  "unit_price",
  "basis",
  "verification",
  "valid_until",
  "source_ref",
  "case_key",
] as const;
const inactiveStages = "('lost','on_hold','handoff')";
const inScopeLines = `select l.* from jbro_network_staging.trade_match_lines l
  join jbro_network_staging.closing_desk_cases c on c.deal_key=l.case_key
  where l.active and c.stage not in ${inactiveStages} order by l.id desc limit $1`;

function fields(data: Row) {
  return (key: string, limit: number, required = false) => {
    const value = Object.hasOwn(data, key) ? data[key] : "";
    if (typeof value !== "string") throw new InputError(key);
    const clean = value.trim();
    if (clean.length > limit || (required && !clean)) throw new InputError(key);
    return clean;
  };
}

function validDate(value: string, error: string) {
  if (!value) return null;
  const d = new Date(value);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000") ||
    Number.isNaN(d.valueOf()) || d.toISOString().slice(0, 10) !== value
  ) {
    throw new InputError(error);
  }
  return value;
}

function closingInput(data: Row) {
  const field = fields(data);
  const dealKey = field("deal_key", 64, true).toUpperCase();
  const sector = field("sector", 30, true);
  const stage = field("stage", 30, true);
  const feeState = field("fee_state", 30, true);
  if (
    !keyPattern.test(dealKey) ||
    !["semiconductor", "industrial", "vehicle", "infrastructure", "other"]
      .includes(sector) ||
    ![
      "intake",
      "qualified",
      "quote_received",
      "negotiation",
      "fee_agreed",
      "order_pending",
      "handoff",
      "on_hold",
      "lost",
    ].includes(stage) ||
    !["unconfirmed", "proposed", "written_agreement", "waived"].includes(
      feeState,
    )
  ) {
    throw new InputError("invalid_key_sector_stage_or_fee_state");
  }
  const title = field("title", 160, true);
  const source = field("source_ref", 240, true);
  const blocker = field("blocker", 600, true);
  const action = field("next_action", 600, true);
  const feeEvidence = field("fee_evidence", 240);
  const handoff = field("handoff_ref", 240);
  const feeApproved = feeState === "written_agreement" || feeState === "waived";
  if (feeApproved && !feeEvidence) {
    throw new InputError("fee_evidence_required");
  }
  if (stage === "fee_agreed" && !feeApproved) {
    throw new InputError("fee_agreement_required");
  }
  if (stage === "handoff" && !handoff) {
    throw new InputError("handoff_reference_required");
  }
  const due = validDate(field("due_date", 10), "invalid_due_date");
  if (!due && !["on_hold", "lost", "handoff"].includes(stage)) {
    throw new InputError("due_date_required");
  }
  const currency = field("currency", 3);
  const amount = field("indicative_value", 24);
  if (
    Boolean(currency) !== Boolean(amount) ||
    (currency && !["USD", "KRW"].includes(currency))
  ) {
    throw new InputError("currency_and_amount_must_be_paired");
  }
  let minor: string | null = null;
  if (amount) {
    if (!/^\d{1,13}(?:\.\d{1,2})?$/.test(amount)) {
      throw new InputError("invalid_indicative_value");
    }
    const [whole, fraction = ""] = amount.split(".");
    if (currency === "KRW" && /[1-9]/.test(fraction)) {
      throw new InputError("invalid_indicative_value");
    }
    const units = currency === "USD"
      ? BigInt(whole + fraction.padEnd(2, "0"))
      : BigInt(whole);
    if (units <= 0n || units > 10n ** 15n) {
      throw new InputError("invalid_indicative_value");
    }
    minor = units.toString();
  }
  const revision = data.revision;
  if (
    revision != null &&
    (!Number.isSafeInteger(revision) || Number(revision) < 1)
  ) {
    throw new InputError("invalid_revision");
  }
  return {
    revision,
    values: [
      dealKey,
      sector,
      title,
      stage,
      source,
      blocker,
      action,
      due,
      feeState,
      feeEvidence,
      handoff,
      currency || null,
      minor,
    ],
  };
}

function matchingInput(data: Row) {
  const field = fields(data);
  const key = field("line_key", 64, true).toUpperCase();
  const side = field("side", 8, true);
  const mpn = field("mpn", 96, true).toUpperCase();
  const manufacturer = field("manufacturer", 80).toUpperCase();
  if (
    !keyPattern.test(key) || !["buy", "sell"].includes(side) ||
    !/^[A-Z0-9][A-Z0-9._/+()-]{0,95}$/.test(mpn)
  ) {
    throw new InputError("invalid_key_side_or_mpn");
  }
  const qty = field("quantity", 12);
  if (qty && (!/^\d{1,12}$/.test(qty) || Number(qty) <= 0)) {
    throw new InputError("invalid_quantity");
  }
  const currency = field("currency", 3);
  const price = field("unit_price", 24);
  if (
    Boolean(currency) !== Boolean(price) ||
    (currency && !["USD", "KRW"].includes(currency))
  ) throw new InputError("currency_price_pair");
  if (
    price && (!/^\d{1,10}(?:\.\d{1,6})?$/.test(price) || !/[1-9]/.test(price))
  ) throw new InputError("invalid_price");
  const basis = field("basis", 120);
  const verification = field("verification", 20, true);
  if (!["reported", "document_reviewed"].includes(verification)) {
    throw new InputError("invalid_verification");
  }
  const until = validDate(field("valid_until", 10), "invalid_valid_until");
  const source = field("source_ref", 240, true);
  const caseKey = field("case_key", 64, true).toUpperCase();
  if (!keyPattern.test(caseKey)) throw new InputError("invalid_case_key");
  return [
    key,
    side,
    mpn,
    manufacturer,
    qty || null,
    currency || null,
    price || null,
    basis,
    verification,
    until,
    source,
    caseKey,
  ];
}

function dateOnly(value: unknown) {
  return value instanceof Date
    ? value.toISOString().slice(0, 10)
    : value ?? null;
}

function serializeCase(row: Row) {
  const { indicative_value_minor: minor, ...fields } = row;
  let value = "";
  if (minor !== null) {
    const amount = BigInt(String(minor));
    if (row.currency === "USD") {
      const fraction = (amount % 100n).toString().padStart(2, "0").replace(
        /0+$/,
        "",
      );
      value = String(amount / 100n) + (fraction ? "." + fraction : "");
    } else {
      value = String(amount);
    }
  }
  return {
    ...fields,
    due_date: dateOnly(row.due_date),
    indicative_value: value,
  };
}

function serializeLine(row: Row) {
  return {
    ...row,
    valid_until: dateOnly(row.valid_until),
    unit_price: row.unit_price === null ? null : String(row.unit_price),
  };
}

function comparePrice(value: unknown) {
  const [whole, fraction = ""] = String(value).split(".");
  return BigInt(whole + fraction.padEnd(6, "0"));
}

function candidates(lines: Row[], today: string) {
  const sellers = new Map<unknown, Row[]>();
  for (const line of lines.filter((line) => line.side === "sell")) {
    const group = sellers.get(line.mpn) ?? [];
    group.push(line);
    sellers.set(line.mpn, group);
  }
  return lines.filter((line) => line.side === "buy").flatMap((buy) =>
    (sellers.get(buy.mpn) ?? []).flatMap((sell) => {
      if (
        buy.manufacturer && sell.manufacturer &&
        buy.manufacturer !== sell.manufacturer
      ) return [];
      const flags = [];
      for (
        const [side, line] of [["buyer", buy], ["supplier", sell]] as const
      ) {
        if (!line.manufacturer) flags.push(side + "_manufacturer_unknown");
        if (!line.quantity) flags.push(side + "_quantity_unknown");
        if (!line.valid_until) flags.push(side + "_validity_unknown");
        else if (String(dateOnly(line.valid_until)) < today) {
          flags.push(side + "_expired");
        }
        if (line.verification !== "document_reviewed") {
          flags.push(side + "_evidence_pending");
        }
      }
      const qty = buy.quantity && sell.quantity
        ? Math.min(Number(buy.quantity), Number(sell.quantity))
        : null;
      if (qty !== null && Number(sell.quantity) < Number(buy.quantity)) {
        flags.push("partial_quantity");
      }
      if (buy.unit_price === null || sell.unit_price === null) {
        flags.push("price_missing");
      } else if (buy.currency !== sell.currency) {
        flags.push("currency_mismatch");
      } else if (!buy.basis || buy.basis !== sell.basis) {
        flags.push("price_basis_not_comparable");
      } else if (comparePrice(buy.unit_price) < comparePrice(sell.unit_price)) {
        flags.push("price_gap");
      }
      const status: keyof typeof priorities = flags.some((f) =>
          f.endsWith("_expired")
        )
        ? "expired"
        : flags.length
        ? "review_required"
        : "commercial_candidate";
      return [{
        buy_key: buy.line_key,
        sell_key: sell.line_key,
        mpn: buy.mpn,
        buy_case: buy.case_key,
        sell_case: sell.case_key,
        overlap_quantity: qty,
        status,
        flags,
      }];
    })
  );
}

const priorities = { commercial_candidate: 0, review_required: 1, expired: 2 };
const stageWeights = new Map([
  ["order_pending", 35],
  ["fee_agreed", 32],
  ["negotiation", 28],
  ["quote_received", 25],
  ["qualified", 12],
  ["intake", 5],
]);
const emptyCounts = () => ({
  exact_pairs: 0,
  review_required: 0,
  expired: 0,
  commercial_candidate: 0,
});
const compareString = (a: unknown, b: unknown) =>
  String(a) < String(b) ? -1 : Number(String(a) > String(b));

function salesQueue(cases: Row[], lines: Row[]) {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const byCase = new Map<unknown, ReturnType<typeof emptyCounts>>();
  for (
    const pair of candidates(
      lines.slice(0, 500),
      new Date().toISOString().slice(0, 10),
    )
  ) {
    for (const key of new Set([pair.buy_case, pair.sell_case])) {
      const counts = byCase.get(key) ?? emptyCounts();
      counts.exact_pairs++;
      counts[pair.status]++;
      byCase.set(key, counts);
    }
  }
  const items = cases.slice(0, 500).flatMap((item) => {
    const stage = String(item.stage);
    let score = stageWeights.get(stage);
    if (score === undefined) return [];
    const due = dateOnly(item.due_date);
    const days = due
      ? (Date.parse(String(due)) - Date.parse(today)) / 86_400_000
      : null;
    const reasons = ["stage:" + stage];
    if (days !== null && days <= 2) {
      const [points, reason] = days < 0
        ? [40, "overdue"] as const
        : days === 0
        ? [30, "due_today"] as const
        : [18, "due_within_two_days"] as const;
      score += points;
      reasons.push(reason);
    }
    const matching = byCase.get(item.deal_key) ?? emptyCounts();
    if (item.sector === "semiconductor") {
      score += 15;
      reasons.push("semiconductor_focus");
    }
    if (matching.exact_pairs) {
      score += 8;
      reasons.push("exact_mpn_candidates");
    }
    if (
      ["unconfirmed", "proposed"].includes(String(item.fee_state)) &&
      ["negotiation", "fee_agreed", "order_pending"].includes(stage)
    ) {
      score += 7;
      reasons.push("fee_protection_pending");
    }
    return [{
      ...item,
      due_date: due,
      days_to_due: days,
      score,
      priority: days !== null && days <= 0
        ? "urgent"
        : score >= 55
        ? "high"
        : "normal",
      reasons,
      matching,
      decision: "review_required",
      dispatch_permitted: false,
    }];
  });
  items.sort((a, b) =>
    Number(b.priority === "urgent") - Number(a.priority === "urgent") ||
    b.score - a.score ||
    compareString(a.due_date ?? "9999-12-31", b.due_date ?? "9999-12-31") ||
    compareString((a as Row).deal_key, (b as Row).deal_key)
  );
  return {
    items: items.slice(0, 200),
    summary: {
      in_scope: items.length,
      shown: Math.min(200, items.length),
      urgent: items.filter((item) => item.priority === "urgent").length,
      high: items.filter((item) => item.priority === "high").length,
      semiconductor:
        items.filter((item) => (item as Row).sector === "semiconductor").length,
    },
    case_limit: 500,
    line_limit: 500,
    case_scope_truncated: cases.length > 500,
    line_scope_truncated: lines.length > 500,
    as_of: today,
    timezone: "Asia/Seoul",
    definition:
      "Rule-based private recommendations. Source references and recent sent/draft mail must be checked before outreach. No dispatch or automatic stage change.",
  };
}

export async function operations(
  db: Database,
  method: string,
  path: string,
  payload: () => Promise<Row>,
  reply: (body: unknown, status?: number) => Response,
): Promise<Response | undefined> {
  try {
    if (method === "GET") {
      if (path === "/api/admin/closing-desk") {
        return reply(
          await db.transaction(async (tx) => {
            const rows = await tx.query(
              `select * from jbro_network_staging.closing_desk_cases
          order by (stage in ${inactiveStages}), due_date asc nulls last, updated_at desc limit 200`,
              [],
            );
            const counts = await tx.query(
              "select stage,count(*)::int as n from jbro_network_staging.closing_desk_cases group by stage",
              [],
            );
            return {
              cases: rows.map(serializeCase),
              counts: Object.fromEntries(counts.map((r) => [r.stage, r.n])),
              limit: 200,
              definition:
                "Indicative case information only, never completed GMV or collected fees.",
            };
          }),
        );
      }
      if (path === "/api/admin/matching/lines") {
        return reply(
          await db.transaction(async (tx) => ({
            lines: (await tx.query(
              "select * from jbro_network_staging.trade_match_lines order by id desc limit 200",
              [],
            )).map(serializeLine),
            limit: 200,
          })),
        );
      }
      if (path === "/api/admin/matching/candidates") {
        return reply(
          await db.transaction(async (tx) => {
            const lines = await tx.query(inScopeLines, [500]);
            const pairs = candidates(
              lines,
              new Date().toISOString().slice(0, 10),
            );
            pairs.sort((a, b) =>
              priorities[a.status] - priorities[b.status] ||
              a.flags.length - b.flags.length ||
              compareString(a.mpn, b.mpn) ||
              compareString(a.buy_key, b.buy_key) ||
              compareString(a.sell_key, b.sell_key)
            );
            return {
              candidates: pairs.slice(0, 200),
              total_in_scope: pairs.length,
              lines_in_scope: lines.length,
              line_limit: 500,
              candidate_limit: 200,
              definition:
                "Exact MPN candidates only, not AI inference, orders, GMV or compliance clearance.",
            };
          }),
        );
      }
      if (path === "/api/admin/sales-queue") {
        return reply(
          await db.transaction(async (tx) => {
            const cases = await tx.query(
              `select deal_key,title,sector,stage,due_date,fee_state,blocker,next_action,source_ref,revision
          from jbro_network_staging.closing_desk_cases where stage not in ${inactiveStages}
          order by due_date asc nulls last,id limit 501`,
              [],
            );
            return salesQueue(cases, await tx.query(inScopeLines, [501]));
          }),
        );
      }
    }
    const caseId = path.match(/^\/api\/admin\/closing-desk\/(\d+)$/)?.[1];
    if (
      (method === "POST" && path === "/api/admin/closing-desk") ||
      (method === "PATCH" && caseId)
    ) {
      const { revision, values } = closingInput(await payload());
      if (caseId && revision == null) throw new InputError("revision_required");
      const [row] = await db.transaction((tx) =>
        caseId
          ? tx.query(
            `update jbro_network_staging.closing_desk_cases set
          ${closingColumns.slice(1).map((c, i) => `${c}=$${i + 2}`).join(",")},
          revision=revision+1,updated_at=now() where deal_key=$1 and id=$14 and revision=$15 returning *`,
            [...values, caseId, revision],
          )
          : tx.query(
            `insert into jbro_network_staging.closing_desk_cases(${
              closingColumns.join(",")
            })
          values (${closingColumns.map((_, i) => "$" + (i + 1)).join(",")})
          on conflict(deal_key) do nothing returning *`,
            values,
          )
      );
      if (!row) {
        throw new InputError(
          caseId ? "stale_revision_or_missing_case" : "duplicate_deal_key",
          409,
        );
      }
      return reply({ case: serializeCase(row) }, caseId ? 200 : 201);
    }
    if (method === "POST" && path === "/api/admin/matching/lines") {
      const values = matchingInput(await payload());
      const row = await db.transaction(async (tx) => {
        const [caseRow] = await tx.query(
          "select deal_key from jbro_network_staging.closing_desk_cases where deal_key=$1",
          [values.at(-1)],
        );
        if (!caseRow) throw new InputError("unknown_case_key");
        const [line] = await tx.query(
          `insert into jbro_network_staging.trade_match_lines(${
            matchingColumns.join(",")
          })
          values (${matchingColumns.map((_, i) => "$" + (i + 1)).join(",")})
          on conflict(line_key) do nothing returning *`,
          values,
        );
        if (!line) throw new InputError("duplicate_line_key", 409);
        return line;
      });
      return reply({ line: serializeLine(row) }, 201);
    }
    const lineId = path.match(/^\/api\/admin\/matching\/lines\/(\d+)\/archive$/)
      ?.[1];
    if (method === "POST" && lineId) {
      const [row] = await db.transaction((tx) =>
        tx.query(
          "update jbro_network_staging.trade_match_lines set active=false where id=$1 and active returning id",
          [lineId],
        )
      );
      if (!row) throw new InputError("not_found_or_archived", 404);
      return reply({ archived: true });
    }
  } catch (error) {
    if (error instanceof InputError) {
      return reply({ error: error.message }, error.status);
    }
    throw error;
  }
}
