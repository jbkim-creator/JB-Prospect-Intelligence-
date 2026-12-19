-- JBRO Global Business Network 2.0: private, additive, manual review only.
create schema jbro_global_network_v2;
revoke all on schema jbro_global_network_v2 from public, anon, authenticated, service_role;

create table jbro_global_network_v2.work_ledger (
 id uuid primary key default gen_random_uuid(),
 work_key text not null unique check (length(btrim(work_key)) between 1 and 200),
 source_kind text not null check (source_kind in ('intake','partner_application','pilot_candidate','partner_registry','opportunity','match_line','closing_case','cash_case','research')),
 source_key text not null check (length(btrim(source_key))>0),
 owner_role text not null default 'GPT' check(owner_role in ('GPT','PICKLE','CEO')),
 engine text not null check(engine in ('CASH','GLOBAL_SALES','REFERRAL')),
 priority smallint not null default 2 check(priority between 0 and 3),
 title text not null check(length(btrim(title))>0),
 evidence_ref text not null check(length(btrim(evidence_ref))>0),
 next_action text not null check(length(btrim(next_action))>0),
 stage text not null default 'RESEARCH' check(stage in ('RESEARCH','PICKLE_REVIEW','HOLD','CEO_REVIEW','DONE')),
 protection_state text not null default 'UNVERIFIED' check(protection_state in ('UNVERIFIED','HOLD','DNC','REVIEWED')),
 due_at timestamptz,
 review_evidence text,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 check(stage <> 'DONE' or (review_evidence is not null and length(btrim(review_evidence))>0)),
 unique(source_kind,source_key)
);
alter table jbro_global_network_v2.work_ledger enable row level security;
revoke all on jbro_global_network_v2.work_ledger from public,anon,authenticated,service_role;
create index work_queue_idx on jbro_global_network_v2.work_ledger(engine,stage,priority,due_at);

create view jbro_global_network_v2.partner_crm with (security_invoker=true) as
 select 'partner_application'::text source_kind,id::text source_key,organization::text company,country::text,role::text partner_role,status::text source_status,created_at from jbro_network_staging.partner_applications
 union all select 'pilot_candidate',id::text,company,null::text,partner_role,stage,updated_at from jbro_network_staging.network_pilot_candidates
 union all select 'partner_registry',id,display_name,null::text,null::text,status,updated_at from public.mf_partner_registry
 union all select 'intake',id::text,company,country,request_type,status,created_at from public.jbro_global_intake;
create view jbro_global_network_v2.opportunity_exchange with (security_invoker=true) as
 select 'opportunity'::text source_kind,id::text source_key,title::text,category::text, country::text,status::text source_status,created_at from jbro_network_staging.partner_opportunities
 union all select 'intake',id::text,company||' — '||request_type,request_type,country,status,created_at from public.jbro_global_intake
 union all select 'closing_case',deal_key,title,sector,null::text,stage,updated_at from jbro_network_staging.closing_desk_cases;
create view jbro_global_network_v2.match_candidates with (security_invoker=true) as
 select b.id buy_id,s.id sell_id,b.mpn,b.manufacturer,b.quantity demand_quantity,s.quantity supply_quantity,
 b.verification buy_verification,s.verification sell_verification,b.case_key buy_case,s.case_key sell_case,
 'MANUAL_REVIEW_REQUIRED'::text review_status
 from jbro_network_staging.trade_match_lines b join jbro_network_staging.trade_match_lines s
 on b.side='buy' and s.side='sell' and upper(btrim(b.mpn))=upper(btrim(s.mpn))
 and upper(btrim(b.manufacturer))=upper(btrim(s.manufacturer))
 where b.active and s.active and btrim(b.mpn)<>'' and btrim(b.manufacturer)<>'' and b.quantity>0 and s.quantity>0
 and b.valid_until>=current_date and s.valid_until>=current_date;
create view jbro_global_network_v2.cash_priority with (security_invoker=true) as
 select case_key,title,progress,cash_priority,action_due_at,ceo_action,evidence_ref from jbro_trade.cash_case;
create view jbro_global_network_v2.business_dashboard with (security_invoker=true) as
 select 'partner_source_records'::text metric,count(*)::bigint value from jbro_global_network_v2.partner_crm
 union all select 'intake_pending',count(*) from public.jbro_global_intake where status='PENDING_REVIEW'
 union all select 'opportunity_source_records',count(*) from jbro_global_network_v2.opportunity_exchange
 union all select 'exact_match_candidates',count(*) from jbro_global_network_v2.match_candidates
 union all select 'existing_cash_cases',count(*) from jbro_trade.cash_case
 union all select 'work_open',count(*) from jbro_global_network_v2.work_ledger where stage not in ('DONE','HOLD')
 union all select 'work_hold',count(*) from jbro_global_network_v2.work_ledger where stage='HOLD' or protection_state in ('HOLD','DNC')
 union all select 'recorded_reward_receipts',count(*) from jbro_network_staging.reward_receipts
 union all select 'recorded_reward_settlements',count(*) from jbro_network_staging.reward_settlements;
revoke all on all tables in schema jbro_global_network_v2 from public,anon,authenticated,service_role;
comment on schema jbro_global_network_v2 is 'Private internal review only; existing sources are read-only. No send, form submission, purchase, payout or engine scheduling.';
comment on table jbro_global_network_v2.work_ledger is 'Manual GPT/PICKLE/CEO handoff; reviewed status is never contact authorization.';
