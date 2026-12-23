-- Run as postgres; each block switches to the authenticated role with a chosen auth.uid().
create or replace function pg_temp.ok(c boolean, t text) returns void language plpgsql as $$
begin raise notice '%: %', case when c then 'PASS' else 'FAIL' end, t; end $$;
create or replace function pg_temp.flags(r text) returns int language sql as $$
  select count(*)::int from public.resident_billing_flag where resident_id = r::uuid and dismissed_at is null $$;
