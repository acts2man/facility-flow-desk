#!/usr/bin/env bash
# Local PG16 proof for 20270103121000_home_supplies_caregiver_count_and_task.sql (on top of 20270103120000) (throwaway cluster, stubs for facility / scope fn). Touches nothing live.
set -euo pipefail
if [ "$(id -u)" = "0" ]; then S="$(mktemp -d)"; chown nobody "$S"; exec runuser -u nobody -- env TMPDIR="$S" HOME="$S" bash "$0"; fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
REPO="$(cd "$(dirname "$0")/../../.." && pwd)"; W="$(mktemp -d)"; P=55461
trap 'pg_ctl -D "$W/d" stop -m immediate >/dev/null 2>&1||true; rm -rf "$W"' EXIT
initdb -U postgres -A trust -D "$W/d" >/dev/null; mkdir "$W/r"
pg_ctl -D "$W/d" -o "-k $W/r -p $P -c listen_addresses=''" -l "$W/d/log" start >/dev/null; sleep 2
R() { psql -h "$W/r" -p $P -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
R <<SQL
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth; create function auth.uid() returns uuid language sql as \$\$ select nullif(current_setting('test.uid',true),'')::uuid \$\$;
create table public.facility(id uuid primary key); insert into public.facility values ('11111111-1111-1111-1111-111111111111'),('22222222-2222-2222-2222-222222222222');
create function public.maintenance_review_scope_ok(f uuid) returns boolean language sql as \$\$ select auth.uid() is not null and f = '11111111-1111-1111-1111-111111111111' \$\$;
create function public.effective_actor_uuid(u uuid) returns uuid language sql as \$\$ select u \$\$;
grant usage on schema public, auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
SQL
R <<SQL
create table public.user_profile(id uuid primary key, email text, is_active boolean);
create table public.user_facility_access(user_id uuid, user_email text, facility_id uuid);
alter table public.facility add column home_number text; update public.facility set home_number='7';
create table public.task(id uuid primary key default gen_random_uuid(), title text, description text, acceptance_criteria text, due_date date,
  priority text, source text, task_type text, assigned_to uuid, assigned_by uuid, reviewer_id uuid, status text, source_entity_type text,
  source_entity_id uuid, facility_id uuid, last_activity_at timestamptz, closed_at timestamptz);
create table if not exists public.overseer_rule(key text primary key, value jsonb not null, updated_at timestamptz default now());
create function public.staff_onboarding_recipients(f uuid, k text) returns table(user_id uuid, routed_as text) language sql as \$\$ select 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::uuid, 'overseer'::text union all select 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'::uuid, 'overseer'::text \$\$;
insert into public.user_profile values ('cccccccc-cccc-cccc-cccc-cccccccccccc','cg@x',true),('dddddddd-dddd-dddd-dddd-dddddddddddd','other@x',true);
insert into public.user_facility_access values ('cccccccc-cccc-cccc-cccc-cccccccccccc','cg@x','22222222-2222-2222-2222-222222222222');
SQL
R -f "$REPO/supabase/migrations/20270103120000_home_supplies.sql" >/dev/null
# the stubbed maintenance scope only allows home 1111; make the caregiver's home 2222 count-only via user_facility_access
R -f "$REPO/supabase/migrations/20270103121000_home_supplies_caregiver_count_and_task.sql"; R -f "$REPO/supabase/migrations/20270103121000_home_supplies_caregiver_count_and_task.sql"
R -c "insert into public.home_supply_item(facility_id,name,min_qty,max_qty) values ('22222222-2222-2222-2222-222222222222','Gloves',2,6)"
R <<'SQL'
set role authenticated;
do $$ declare it uuid; r jsonb; req uuid; ok boolean;
begin
  perform set_config('test.uid','cccccccc-cccc-cccc-cccc-cccccccccccc',false);
  select (x->>'id')::uuid into it from jsonb_array_elements(public.home_supply_count_list('22222222-2222-2222-2222-222222222222')) x;
  assert it is not null, 'caregiver lists own home';
  assert not (public.home_supply_count_list('22222222-2222-2222-2222-222222222222')->0 ? 'min_qty'), 'no min/max shown to counter';
  r := public.home_supply_count(it, 1); assert (r->>'low')::boolean, 'low';
  begin perform public.home_supply_list('22222222-2222-2222-2222-222222222222'); assert false; exception when insufficient_privilege then null; end;
  begin perform public.home_supply_request_decide(gen_random_uuid(),'approved'); assert false; exception when insufficient_privilege then null; end;
  perform set_config('test.uid','dddddddd-dddd-dddd-dddd-dddddddddddd',false);
  begin perform public.home_supply_count(it, 5); assert false; exception when insufficient_privilege then null; end;
  perform set_config('test.uid','cccccccc-cccc-cccc-cccc-cccccccccccc',false);
  r := public.home_supply_mark_low(it); assert (r->>'low')::boolean, 'mark low';
  raise notice 'PASS caregiver counts own home only, cannot see orders or approve, stranger refused';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.task where task_type='supply_order' and status='pending') = 2, 'one task per recipient (two overseers: both get it)';
  assert (select count(distinct assigned_to) from public.task where task_type='supply_order') = 2, 'distinct recipients';
  raise notice 'PASS one overseer task';
end $$;
SELECT set_config('test.uid','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',false);
SQL
echo ALL DONE
