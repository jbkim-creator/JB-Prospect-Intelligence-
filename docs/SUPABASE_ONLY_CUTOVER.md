# JBRO Supabase-only cutover

Production uses GitHub Pages and the Supabase Edge Function
`jbro-network-staging`. The existing function and private schema names were
retained. Pull request #15 tracks the backend migration.

## Database

The source was read directly from the existing Neon database `jbro_os`.
The 23 source tables were reconciled in `jbro_network_staging`. The four
populated tables had 8 closing-desk cases, 5 pilot candidates, 11 matching
lines and 2 TradeQuest missions. The other 19 tables were empty at snapshot
time. The import compared complete rows before committing and carried forward
the identity sequences. A second row-by-row reconciliation passed just before
cutover.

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

## Production release

- Backend: `e29e53c76c19bd02e2ca5914add55b9b3070d2b6`, Edge Function v5.
- Pages: `27710631c488e5c481a372749e0ec286bd06eb0f` on `gh-pages`.
- Production Pages links the partner application, partner console and admin
  console to Supabase. The existing web and email inquiry flows remain available.
- The restricted role was tested against the hosted database. The core,
  TradeQuest and transaction checks covered access isolation, receipt-based
  settlements, document hashes, sale assents, signed contract exports and
  evidence-verified execution. Public Pages intake was verified in a browser.
- Keep the old source available for reconciliation. If rollback is needed,
  revert the Pages release with a forward commit and preserve all post-cutover
  Supabase records before changing intake routing.
