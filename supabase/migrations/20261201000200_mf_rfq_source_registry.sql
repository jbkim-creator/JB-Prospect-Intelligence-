-- Register only public Atom/RSS feeds after reviewing their access terms.
-- The collector reads enabled + approved sources only and remains read-only.
create table if not exists public.mf_rfq_source_registry (
  source text primary key
    check (source ~ '^[a-z0-9][a-z0-9_-]{0,49}$'),
  feed_url text not null check (feed_url ~ '^https://'),
  feed_host text not null,
  terms_url text,
  terms_status text not null default 'review'
    check (terms_status = any (array['review','approved','blocked'])),
  enabled boolean not null default false,
  access_basis text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.mf_rfq_source_registry enable row level security;
revoke all on table public.mf_rfq_source_registry from anon, authenticated;
grant all on table public.mf_rfq_source_registry to service_role;

alter table public.mf_rfq_feed_state
  drop constraint if exists mf_rfq_feed_state_source_check;
alter table public.mf_rfq_feed_state
  add constraint mf_rfq_feed_state_source_check
  check (source ~ '^[a-z0-9][a-z0-9_-]{0,49}$');

insert into public.mf_rfq_source_registry
  (source, feed_url, feed_host, terms_url, terms_status, enabled, access_basis)
values
  ('netroq', 'https://netroq.com/feed/rfq.xml', 'netroq.com',
   'https://netroq.com/', 'approved', true,
   'Public Atom feed; read-only polling with conditional requests; no offers or buyer PII.')
on conflict (source) do update
set feed_url = excluded.feed_url,
    feed_host = excluded.feed_host,
    terms_url = excluded.terms_url,
    terms_status = excluded.terms_status,
    enabled = excluded.enabled,
    access_basis = excluded.access_basis,
    updated_at = now();
