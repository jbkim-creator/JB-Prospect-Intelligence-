# Global Business Network 2.0 — internal operator workflow

This additive migration introduces a private SQL review layer. It does not alter existing tables, Edge Functions, website forms, sales controls, cash cases, or automations. It never authorizes an external communication or transaction.

## Operator dashboard
Open the existing Supabase project notebook named **JBRO Global Business Network 2.0**. Run its six saved read-only cells for dashboard, partner CRM, opportunity exchange, exact-match candidates, common handoff ledger, and the original cash case list.

Counts denote source records, not verified unique organizations or confirmed orders. Matching is exact manufacturer and part number, positive quantities, active lines and current validity. A match is only a candidate for manual review.

## Handoff
- GPT: evidence-based research, source references, scope, and next action in work_ledger.
- PICKLE: independently verify entity, consent, existing relationship/DNC/duplicate protections, specifications and terms. Record review evidence; do not infer approval from a handoff.
- CEO: decision when necessary; original approval mechanism remains authoritative.
- The ledger is manually maintained via the existing privileged SQL connection. It has no public client privileges or external action endpoints. Work stages do not send, purchase, submit forms, or settle fees.
- Existing three engines retain priority. CASH source is read-only. No scheduler or app is added.
- No private deal records or credentials belong in GitHub.

## Verification
Migration uses invoker-secured views, private schema, RLS on the new table, explicit public/client-role privilege revocation. Database transaction smoke test covers insert, duplicate rejection, completion-evidence requirement and assignment handoff; rolled back. Verify using the saved notebook. 
SQL migration history is the deployed version; avoid reapplying on the production project. To disable, stop using the notebook and ledger; preserve its data. No destructive rollback without operator review.

## Scope boundaries
This is the internal Supabase notebook MVP, not a separate public dashboard or a partner login system. External integrations require a separately verified access model; no service-role key should be given to a browser or external agent.
