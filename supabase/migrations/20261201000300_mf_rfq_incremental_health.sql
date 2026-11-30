-- Add incremental API cursor and per-source health to RFQ collection state.
alter table public.mf_rfq_feed_state
  add column if not exists cursor text,
  add column if not exists last_error text,
  add column if not exists consecutive_failures integer not null default 0,
  add column if not exists last_success_at timestamptz,
  add column if not exists successful_polls integer not null default 0;

alter table public.mf_rfq_feed_state
  drop constraint if exists mf_rfq_feed_state_consecutive_failures_check;
alter table public.mf_rfq_feed_state
  add constraint mf_rfq_feed_state_consecutive_failures_check
  check (consecutive_failures >= 0);

alter table public.mf_rfq_feed_state
  drop constraint if exists mf_rfq_feed_state_successful_polls_check;
alter table public.mf_rfq_feed_state
  add constraint mf_rfq_feed_state_successful_polls_check
  check (successful_polls >= 0);

-- OROBO documents this read-only incremental API for RFQ automations.
insert into public.mf_rfq_source_registry
  (source, feed_url, feed_host, terms_url, terms_status, enabled, access_basis)
values
  ('orobo', 'https://orobo.co/api/v1/changes.json?kinds=rfq', 'orobo.co',
   'https://orobo.co/agb?lang=en', 'approved', true,
   'Official incremental RFQ API; public data only, no buyer identity; read-only polling and attribution to OROBO.')
on conflict (source) do update
set feed_url = excluded.feed_url,
    feed_host = excluded.feed_host,
    terms_url = excluded.terms_url,
    terms_status = excluded.terms_status,
    enabled = excluded.enabled,
    access_basis = excluded.access_basis,
    updated_at = now();
