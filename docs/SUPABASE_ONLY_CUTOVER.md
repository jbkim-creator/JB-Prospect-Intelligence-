# JBRO Supabase-only cutover

Runtime target: GitHub Pages plus the existing Supabase Edge Function
`jbro-network-staging`. Pull request #15 is a staging release candidate.
Do not switch the production frontend before the cutover checks pass.

## Staging database

The source was read directly from the existing Neon database `jbro_os`.
The 23 source tables were reconciled in `jbro_network_staging`. The four
populated tables had 8 closing-desk cases, 5 pilot candidates, 11 matching
lines and 2 TradeQuest missions. The other 19 tables were empty at snapshot
time. The import compared complete rows before committing and carried forward
the identity sequences. Reconcile again at cutover to catch later source writes.

The Edge Function must use `jbro_network_staging_login`, which inherits the
private API role. The adapter rejects any other database identity. The schema
uses RLS. The browser roles lack schema usage and the login cannot read or
write the existing DNC table. The import did not change the DNC records.

## Server configuration

Configure the restricted login's password and the following values in the
Supabase dashboard's Edge Function Secrets. Keep the server values out of Git,
workflow logs, frontend assets and chat.

| Name | Value |
| --- | --- |
| JBRO_NETWORK_STAGING_DATABASE_URL | Supabase TLS direct or session-pooler URL for the restricted login |
| JBRO_NETWORK_STAGING_ADMIN_TOKEN | Independent server-side admin token of at least 32 characters |
| JBRO_NETWORK_STAGING_ORIGIN | Exact HTTPS origin of the portal |
| JBRO_NETWORK_STAGING_PARTNER_PORTAL | Full HTTPS partner-workspace URL returned with invitations |

The readiness route reports 200 only when the correct database role can query
the private schema. The API validates its own admin and partner bearer tokens.
Partner credentials are stored as hashes and are replaced on renewal. Intake
has a database-backed rate limit and requires consent. RFQ submission requires
explicit confirmation that it contains no confidential information.

## Verification and release

1. Run the Deno workflow. It checks request contracts and exercises the router
   against PostgreSQL in PGlite with the restricted role. It includes tenant
   isolation, credential rotation, revocation, RFQ review, closing-desk fee
   evidence and matching.
2. After adding Secrets, verify HTTPS readiness and repeat the application,
   approval, issuance, RFQ, review and revocation flow over the deployed
   staging endpoint. Use synthetic records and remove them from staging after
   verification.
3. This branch ports the server's core partner and admin endpoints, FIRST10K and
   GMV reports, Closing Desk, matching, Sales Queue and TradeQuest. Port and verify the
   rewards, promotion, contract, Deal Room and execution endpoints
   before switching the existing admin and partner consoles.
4. Verify database coverage, authorization, document integrity, commission
   evidence rules, frontend form behavior and rollback. Compare the Neon source
   with Supabase one final time, then update the GitHub Pages bindings and verify
   the public page and authenticated journeys.
