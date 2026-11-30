create schema if not exists jbro_web_intake;
revoke all on schema jbro_web_intake from public, anon, authenticated;
grant usage on schema jbro_web_intake to service_role;

create table jbro_web_intake.requests (
  receipt text primary key default ('JB-' || upper(encode(extensions.gen_random_bytes(8), 'hex'))),
  request_key uuid not null unique,
  client_hash text not null,
  kind text not null check (kind in ('rfq', 'asset-sale', 'paid-sourcing')),
  language text not null check (language in ('ko', 'en')),
  origin_page text not null check (origin_page in ('home', 'company', 'source-rescue', 'direct')),
  channel text not null check (channel in ('direct', 'email', 'whatsapp')),
  data jsonb not null,
  stage text not null default 'new' check (stage in ('new', 'qualified', 'quoted', 'paid', 'closed')),
  received_at timestamptz not null default now(),
  qualified_at timestamptz,
  paid_at timestamptz,
  alerted_at timestamptz
);

alter table jbro_web_intake.requests enable row level security;
revoke all on jbro_web_intake.requests from public, anon, authenticated, service_role;
grant select, insert on jbro_web_intake.requests to service_role;

create index requests_client_received_idx on jbro_web_intake.requests (client_hash, received_at);
create index requests_received_idx on jbro_web_intake.requests (received_at);
create index requests_pending_alert_idx on jbro_web_intake.requests (received_at) where alerted_at is null;

create function public.submit_website_intake(
  p_request_key uuid, p_client_hash text, p_kind text, p_language text,
  p_origin_page text, p_channel text, p_data jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  existing jbro_web_intake.requests%rowtype;
  new_receipt text;
  recent_since timestamptz := now() - interval '1 hour';
begin
  perform pg_advisory_xact_lock(hashtextextended('website-intake:' || p_request_key::text, 0));

  select * into existing from jbro_web_intake.requests where request_key = p_request_key;
  if found then
    if (existing.kind, existing.language, existing.origin_page, existing.channel, existing.data)
      is distinct from (p_kind, p_language, p_origin_page, p_channel, p_data) then
      return jsonb_build_object('status', 'conflict');
    end if;
    return jsonb_build_object('status', 'accepted', 'receipt', existing.receipt);
  end if;

  perform pg_advisory_xact_lock(hashtextextended('website-intake:rate', 0));
  if (select count(*) from jbro_web_intake.requests where received_at >= recent_since and client_hash = p_client_hash) >= 8
    or (select count(*) from jbro_web_intake.requests where received_at >= recent_since) >= 120 then
    return jsonb_build_object('status', 'limited');
  end if;

  insert into jbro_web_intake.requests (request_key, client_hash, kind, language, origin_page, channel, data)
  values (p_request_key, p_client_hash, p_kind, p_language, p_origin_page, p_channel, p_data)
  returning receipt into new_receipt;

  return jsonb_build_object('status', 'accepted', 'receipt', new_receipt);
end;
$$;

revoke all on function public.submit_website_intake(uuid, text, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.submit_website_intake(uuid, text, text, text, text, text, jsonb) to service_role;

notify pgrst, 'reload schema';
