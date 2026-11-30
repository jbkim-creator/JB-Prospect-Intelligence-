create function jbro_web_intake.record_stage_dates() returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.stage in ('qualified', 'quoted', 'paid') and new.qualified_at is null then
    new.qualified_at := now();
  end if;
  if new.stage = 'paid' and new.paid_at is null then
    new.paid_at := now();
  end if;
  return new;
end;
$$;

revoke all on function jbro_web_intake.record_stage_dates() from public, anon, authenticated, service_role;

create trigger record_stage_dates before update of stage on jbro_web_intake.requests
for each row when (new.stage is distinct from old.stage)
execute function jbro_web_intake.record_stage_dates();

select cron.schedule('jbro-web-intake-expire', '30 18 * * *', $job$
  update jbro_web_intake.requests
  set data = '{}'::jsonb, client_hash = 'expired', alerted_at = coalesce(alerted_at, now())
  where received_at <= now() - interval '12 months' and client_hash <> 'expired';
$job$);
