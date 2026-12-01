import { runTransactionFlow } from "./transaction_test_flow.ts";
import { PGlite } from "npm:@electric-sql/pglite@0.3.15";
import { router } from "./router.ts";
import type { Database } from "./repository.ts";

const origin = "https://example.invalid";
const admin = "test-admin-secret-".repeat(3);
const endpoint = origin + "/functions/v1/jbro-network-staging";

function equal(actual: unknown, expected: unknown) {
  if (actual !== expected) {
    throw Error(`Expected ${String(expected)}, received ${String(actual)}`);
  }
}

Deno.test("partner approval, RFQ isolation, credential rotation and DB writes", async () => {
  const pg = await PGlite.create();
  try {
    await pg.exec(
      "create role anon; create role authenticated; create role service_role; create role jbro_network_staging_api;",
    );
    const core = await Deno.readTextFile(
      new URL("./private_schema_draft.sql", import.meta.url),
    );
    await pg.exec(core.replaceAll("jbro_network", "jbro_network_staging"));
    await pg.exec(
      await Deno.readTextFile(new URL("./staging_schema.sql", import.meta.url)),
    );
    await pg.exec(`
      grant usage on schema jbro_network_staging to jbro_network_staging_api;
      grant usage on all sequences in schema jbro_network_staging to jbro_network_staging_api;
      grant select,insert,update on jbro_network_staging.partner_applications,
        jbro_network_staging.partner_access,jbro_network_staging.partner_opportunities to jbro_network_staging_api;
      grant insert on jbro_network_staging.activity_events to jbro_network_staging_api;
      create policy api on jbro_network_staging.partner_applications to jbro_network_staging_api using (true);
      create policy api on jbro_network_staging.partner_access to jbro_network_staging_api using (true);
      create policy api on jbro_network_staging.partner_opportunities to jbro_network_staging_api using (true);
      create policy api on jbro_network_staging.activity_events for insert to jbro_network_staging_api with check (true);
    `);
    await pg.exec(
      await Deno.readTextFile(
        new URL("./staging_operations_grants.sql", import.meta.url),
      ),
    );
    await pg.exec(
      await Deno.readTextFile(
        new URL("./staging_tradequest_grants.sql", import.meta.url),
      ),
    );
    await pg.exec(
      await Deno.readTextFile(
        new URL("./staging_transactions_grants.sql", import.meta.url),
      ),
    );
    const db: Database = {
      transaction: (fn) =>
        pg.transaction(async (tx) => {
          await tx.exec("set local role jbro_network_staging_login");
          return fn({
            query: async (query, params) =>
              (await tx.query<Record<string, unknown>>(query, params)).rows,
          });
        }),
    };
    const api = router(db, origin, admin, () => Promise.resolve(true));
    async function call(
      path: string,
      method: string,
      expected: number,
      token?: string,
      body?: unknown,
    ) {
      const headers = new Headers({
        Origin: origin,
        "Content-Type": "application/json",
      });
      if (token) headers.set("Authorization", "Bearer " + token);
      const response = await api(
        new Request(endpoint + path, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      );
      equal(response.status, expected);
      return response.json();
    }
    for (const name of ["first", "second"]) {
      await call("/api/partner-applications", "POST", 201, undefined, {
        organization: `Staging test ${name}`,
        email: `${name}@example.invalid`,
        role: "Buyer",
        country: "KR",
        summary: "Synthetic partner request.",
        consent: true,
      });
    }
    await call("/api/admin/applications", "GET", 401);
    const all = await call("/api/admin/applications", "GET", 200, admin);
    equal(all.applications.length, 2);
    await call("/api/admin/applications/1/issue-access", "POST", 409, admin);
    const accessTokens = [];
    for (const id of [1, 2]) {
      await call(`/api/admin/applications/${id}`, "PATCH", 200, admin, {
        status: "approved",
      });
      const issued = await call(
        `/api/admin/applications/${id}/issue-access`,
        "POST",
        200,
        admin,
      );
      accessTokens.push(issued.access_token);
    }
    const [first, second] = accessTokens;
    const profile = await call("/api/partner/me", "GET", 200, first);
    equal(profile.partner.email, "first@example.invalid");
    const rfq = {
      category: "buy_requirement",
      title: "Test equipment RFQ",
      country: "KR",
      summary:
        "Request for a synthetic equipment quotation for integration validation.",
    };
    await call("/api/partner/opportunities", "POST", 400, first, {
      ...rfq,
      application_id: 2,
    });
    const submission = await call(
      "/api/partner/opportunities",
      "POST",
      201,
      first,
      {
        ...rfq,
        application_id: 2,
        confirm_nonconfidential: true,
      },
    );
    equal(submission.reference, "JBRO-O-000001");
    equal(
      (await call("/api/partner/opportunities", "GET", 200, first))
        .opportunities.length,
      1,
    );
    equal(
      (await call("/api/partner/opportunities", "GET", 200, second))
        .opportunities.length,
      0,
    );
    await call("/api/admin/opportunities/1", "PATCH", 200, admin, {
      status: "qualified",
    });
    equal(
      (await call("/api/admin/opportunities", "GET", 200, admin))
        .opportunities[0].status,
      "qualified",
    );
    const mission = await call(
      "/api/admin/tradequest/missions",
      "POST",
      201,
      admin,
      {
        title: "Synthetic mission",
        description: "A synthetic mission for the staged TradeQuest workflow.",
        category: "industrial",
        reward_xp: 40,
      },
    );
    const missionPath = "/api/admin/tradequest/missions/" + mission.mission_id;
    equal(
      (await call("/api/partner/tradequest", "GET", 200, first)).missions
        .length,
      0,
    );
    await call(missionPath, "PATCH", 200, admin, { state: "open" });
    const missionClaim = "/api/partner/tradequest/" + mission.mission_id +
      "/claim";
    const answer = {
      contribution: "This contribution contains only synthetic test data.",
      nonconfidential: true,
    };
    const claim = await call(missionClaim, "POST", 201, first, answer);
    await call(missionClaim, "POST", 409, first, answer);
    equal(
      (await call("/api/partner/tradequest", "GET", 200, second)).missions[0]
        .my_claim_state,
      null,
    );
    const review = "/api/admin/tradequest/claims/" + claim.claim_id;
    await call(review, "PATCH", 200, admin, { state: "verified" });
    await call(review, "PATCH", 409, admin, { state: "verified" });
    equal((await call("/api/partner/tradequest", "GET", 200, first)).xp, 40);
    equal((await call("/api/partner/tradequest", "GET", 200, second)).xp, 0);
    const replaced = await call(
      "/api/admin/applications/1/issue-access",
      "POST",
      200,
      admin,
    );
    await call("/api/partner/me", "GET", 401, first);
    await call("/api/partner/me", "GET", 200, replaced.access_token);
    await call("/api/admin/applications/1/revoke-access", "POST", 200, admin);
    await call("/api/partner/me", "GET", 401, replaced.access_token);
    await call("/api/admin/gmv-kpis", "GET", 401, second);
    const kpis = await call("/api/admin/gmv-kpis", "GET", 200, admin);
    equal(Number(kpis.counts.qualified_opportunities), 1);
    const funnel = await call("/api/admin/first10k-funnel", "GET", 200, admin);
    equal(funnel.totals.applications, 2);
    equal(
      (await pg.query("select * from jbro_network_staging.activity_events"))
        .rows.length,
      10,
    );

    const desk = {
      deal_key: "TEST-RFQ",
      sector: "industrial",
      title: "RFQ test record",
      stage: "negotiation",
      source_ref: "Synthetic internal ref",
      blocker: "Need supplier",
      next_action: "Check availability",
      due_date: "2099-01-01",
      fee_state: "proposed",
      currency: "USD",
      indicative_value: "150.25",
    };
    await call("/api/admin/closing-desk", "POST", 400, admin, {
      ...desk,
      stage: "fee_agreed",
    });
    const created = await call(
      "/api/admin/closing-desk",
      "POST",
      201,
      admin,
      desk,
    );
    equal(created.case.indicative_value, "150.25");
    await call("/api/admin/closing-desk/1", "PATCH", 200, admin, {
      ...desk,
      revision: 1,
    });
    await call("/api/admin/closing-desk/1", "PATCH", 409, admin, {
      ...desk,
      revision: 1,
    });
    const line = {
      mpn: "TEST-123",
      manufacturer: "TEST CO",
      quantity: "5",
      currency: "USD",
      unit_price: "3.25",
      basis: "FCA",
      verification: "document_reviewed",
      valid_until: "2099-01-01",
      source_ref: "Synthetic internal ref",
      case_key: "TEST-RFQ",
    };
    for (const side of ["buy", "sell"]) {
      await call("/api/admin/matching/lines", "POST", 201, admin, {
        ...line,
        side,
        line_key: "LINE-" + side,
      });
    }
    equal(
      (await call("/api/admin/matching/candidates", "GET", 200, admin))
        .candidates[0].status,
      "commercial_candidate",
    );
    const queue = await call("/api/admin/sales-queue", "GET", 200, admin);
    equal(queue.items[0].matching.exact_pairs, 1);
    equal(queue.items[0].dispatch_permitted, false);
    await call("/api/admin/matching/lines/2/archive", "POST", 200, admin);
    equal(
      (await call("/api/admin/matching/candidates", "GET", 200, admin))
        .total_in_scope,
      0,
    );
    await runTransactionFlow(call, admin, "syntheticqa");
  } finally {
    await pg.close();
  }
});
