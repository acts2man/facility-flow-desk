-- Local proof for 20270104161000_med_bottle_read.sql (stubs only what the migration calls).
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table public.resident (id uuid primary key default gen_random_uuid());
create or replace function public.med_list_can_review() returns boolean language sql stable as $$ select coalesce(current_setting('test.can_edit', true), 'off') = 'on' $$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant select on public.resident to authenticated;
grant execute on function public.med_list_can_review() to authenticated;
insert into public.resident default values;
create table public.overseer_rule (key text primary key, value jsonb not null, note text);
\i supabase/migrations/20270104161000_med_bottle_read.sql
\i supabase/migrations/20270104161000_med_bottle_read.sql
create temp table r(n text, ok boolean);
grant all on r to authenticated;
select set_config('test.res', (select id::text from public.resident limit 1), false);
set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
-- no edit rights: refused with 42501
do $$ begin
  begin perform public.med_bottle_read_start(current_setting('test.res')::uuid); insert into r values ('refused without edit rights', false);
  exception when sqlstate '42501' then insert into r values ('refused without edit rights', true); end;
end $$;
select set_config('test.can_edit', 'on', false);
insert into r select 'switch off by default: refused', (public.med_bottle_read_start(current_setting('test.res')::uuid)->>'reason') = 'switched_off';
insert into r select 'switch seeded false', not public.bottle_scan_enabled();
reset role;
update public.overseer_rule set value = 'true'::jsonb where key = 'bottle_scan_enabled';
set role authenticated;
insert into r select 'allowed with edit rights', (public.med_bottle_read_start(current_setting('test.res')::uuid)->>'ok')::boolean;
-- unknown resident
do $$ begin
  begin perform public.med_bottle_read_start(gen_random_uuid()); insert into r values ('unknown resident refused', false);
  exception when sqlstate '22023' then insert into r values ('unknown resident refused', true); end;
end $$;
-- 39 more -> 40 in the hour, the 41st is rate limited
do $$ declare i int; begin for i in 1..39 loop perform public.med_bottle_read_start(current_setting('test.res')::uuid); end loop; end $$;
insert into r select 'login limit: 41st is rate_limited', (public.med_bottle_read_start(current_setting('test.res')::uuid)->>'reason') = 'rate_limited';
-- table is closed to the signed-in role
do $$ begin
  begin perform count(*) from public.med_bottle_read; insert into r values ('table not readable by signed-in role', false);
  exception when insufficient_privilege then insert into r values ('table not readable by signed-in role', true); end;
end $$;
-- no sign-in
select set_config('request.jwt.claim.sub', '', false);
do $$ begin
  begin perform public.med_bottle_read_start(current_setting('test.res')::uuid); insert into r values ('signed-out refused', false);
  exception when sqlstate '42501' then insert into r values ('signed-out refused', true); end;
end $$;
reset role;
-- anon cannot execute
select 'anon cannot execute' as n, not has_function_privilege('anon', 'public.med_bottle_read_start(uuid)', 'execute') as ok
union all select 'rls on', relrowsecurity from pg_class where oid = 'public.med_bottle_read'::regclass
union all select n, ok from r;
select count(*) filter (where not ok) as failed, count(*) as total from (
  select not has_function_privilege('anon', 'public.med_bottle_read_start(uuid)', 'execute') as ok
  union all select relrowsecurity from pg_class where oid = 'public.med_bottle_read'::regclass
  union all select ok from r) t;
