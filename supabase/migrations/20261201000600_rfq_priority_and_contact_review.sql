alter table public.mf_rfq_items add column feed_quantity text;

create view jbro_trade.rfq_worklist with (security_invoker=true) as
select i.source, i.external_id, i.title, i.source_url, i.feed_quantity, q.deadline, q.private_verified,
  case when q.preferred_route='excluded' or q.deadline < current_date then 'closed'
       when q.private_verified and q.deadline is not null and nullif(trim(i.feed_quantity),'') is not null then 'priority'
       else 'verify' end as review_status
from public.mf_rfq_items i left join public.mf_rfq_qualification q using(source,external_id)
order by case when q.preferred_route='excluded' or q.deadline < current_date then 2
              when q.private_verified and q.deadline is not null and nullif(trim(i.feed_quantity),'') is not null then 0 else 1 end,
         q.deadline nulls last, i.source, i.external_id;

create view jbro_trade.contact_review with (security_invoker=true) as
with history as (
  select lower(trim(recipient)) as email, count(distinct message_id) as outbound_count,
         max(sent_at) as latest_sent, count(distinct thread_id) as threads
  from jbro_trade.mail_evidence group by 1
)
select h.*, d.party, c.review_after,
  case when c.dnc or c.hard_hold or exists (
    select 1 from public.mf_protected_entities p where p.normalized_email=h.email or p.normalized_domain=split_part(h.email,'@',2)
  ) then 'protected'
  when exists (select 1 from jbro_mail_gate.counterparty_scope s where s.party=d.party and (s.hard_hold or s.pending_reply)) then 'scope_review'
  when c.pending_reply then 'check_reply'
  when h.outbound_count>=3 then 'contact_limit_review'
  when c.review_after<=now() then 'review_due'
  when c.id is null then 'verify_identity'
  else 'existing_thread' end as review_status
from history h left join jbro_mail_gate.domain_map d on d.domain=split_part(h.email,'@',2)
left join jbro_mail_gate.counterparty c on c.id=d.party;
revoke all on jbro_trade.rfq_worklist,jbro_trade.contact_review from public,anon,authenticated;