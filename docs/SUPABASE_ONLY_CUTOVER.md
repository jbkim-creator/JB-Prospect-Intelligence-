# Supabase-only cutover

No Render access, deployment or paid infrastructure. Preserve existing production until replacement passes tests.

## Verified dependency inventory
Source: jbro-network-api/server.py on feature/jbro-global-network-portal. Existing API uses DATABASE_URL and PostgreSQL. Target Supabase information_schema query returned no matching tables for partner_applications, activity_events, partner_access, partner_opportunities, promo_fee_coupons, deal_execution_events, deal_rooms, reward_deals, deal_sale_contracts, reward_receipts. Do not assume legacy records are migrated.

## Cutover gates
1. Obtain authorized existing offline export or reconstruct from verified Gmail evidence; never invent historical rows.
2. Design isolated private schema, explicit grants, RLS, server-side authorization and audited partner/admin operations. Never expose service-role credentials to Pages.
3. Port all ten API operations, preserve request/response contracts, validate anonymous application rate limits and cross-partner access denial.
4. Verify GMV only from signed contracts and verified stages; receipts only from payment evidence.
5. Compare counts, test application/approval/access/revocation/opportunity lifecycle in isolated environment. Switch frontend only after successful tests and retain rollback.

Production database, security configuration and deployment unchanged. No Render queries or external mail.
