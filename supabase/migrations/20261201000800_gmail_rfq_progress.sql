create table jbro_trade.gmail_rfq (
 source text not null default 'gmail' check(source='gmail'),
 external_id text primary key,
 buyer_email text not null check(buyer_email=lower(trim(buyer_email))),
 buyer_ref text not null check(buyer_ref=upper(trim(buyer_ref)) and buyer_ref<>''),
 buyer_thread text not null,
 fee_evidence text,
 payment_evidence text,
 unique(buyer_email,buyer_ref),
 foreign key(source,external_id) references public.mf_rfq_items(source,external_id)
);
create table jbro_trade.gmail_rfq_event (
 external_id text not null references jbro_trade.gmail_rfq,
 supplier_email text not null check(supplier_email=lower(trim(supplier_email))),
 message_id text not null,
 thread_id text not null,
 occurred_at timestamptz not null,
 event_type text not null check(event_type in ('requested','replied','quoted','declined','bounced')),
 evidence_url text not null,
 primary key(external_id,supplier_email,message_id)
);
alter table jbro_trade.gmail_rfq enable row level security;
alter table jbro_trade.gmail_rfq_event enable row level security;
create view jbro_trade.gmail_rfq_progress with(security_invoker=true) as
select r.external_id, r.buyer_email,r.buyer_ref,r.buyer_thread,i.title,r.fee_evidence,r.payment_evidence,
 e.supplier_email,e.event_type,e.occurred_at,e.evidence_url
from jbro_trade.gmail_rfq r join public.mf_rfq_items i using(source,external_id)
left join (select distinct on(external_id,supplier_email) * from jbro_trade.gmail_rfq_event
 order by external_id,supplier_email,occurred_at desc,message_id desc) e using(external_id);
revoke all on jbro_trade.gmail_rfq,jbro_trade.gmail_rfq_event,jbro_trade.gmail_rfq_progress from public,anon,authenticated;