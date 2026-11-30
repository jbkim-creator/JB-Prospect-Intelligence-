-- Persist conditional HTTP validators for the read-only NetROQ public RFQ feed.
create table if not exists public.mf_rfq_feed_state (
  source text primary key check (source = 'netroq'),
  etag text,
  last_modified text,
  checked_at timestamptz not null default now(),
  last_status integer,
  last_item_count integer not null default 0 check (last_item_count >= 0)
);

alter table public.mf_rfq_feed_state enable row level security;
revoke all on table public.mf_rfq_feed_state from anon, authenticated;
grant all on table public.mf_rfq_feed_state to service_role;
