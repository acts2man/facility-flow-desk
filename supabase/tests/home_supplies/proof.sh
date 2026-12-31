#!/usr/bin/env bash
# Local PG16 proof for 20270103120000_home_supplies.sql (throwaway cluster, stubs for facility / scope fn). Touches nothing live.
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
create table public.overseer_rule(key text primary key, value jsonb not null, updated_at timestamptz default now());
create function public.effective_actor_uuid(u uuid) returns uuid language sql as \$\$ select u \$\$;
grant usage on schema public, auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
SQL
R -f "$REPO/supabase/migrations/20270103120000_home_supplies.sql"; R -f "$REPO/supabase/migrations/20270103120000_home_supplies.sql"
R <<'SQL'
set test.uid='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
create temp table t(ok bool, what text);
set role authenticated;
do $$ declare n int; r jsonb; it uuid; rq uuid; ok boolean;
begin
  n := public.home_supply_seed('11111111-1111-1111-1111-111111111111'); assert n = 12, 'seed 12';
  assert public.home_supply_seed('11111111-1111-1111-1111-111111111111') = 0, 'seed twice adds 0';
  begin perform public.home_supply_seed('22222222-2222-2222-2222-222222222222'); assert false; exception when insufficient_privilege then null; end;
  select (x->>'id')::uuid into it from jsonb_array_elements(public.home_supply_list('11111111-1111-1111-1111-111111111111')) x where x->>'name'='Dish soap';
  r := public.home_supply_count(it, 0); assert (r->>'low')::boolean and (r->>'order_qty')::numeric = 3, 'low -> request 3';
  r := public.home_supply_count(it, 0); perform public.home_supply_count(it, 0); reset role; assert (select count(*) from public.home_supply_request where item_id=it and status='requested') = 1, 'one open request'; set role authenticated;
  select (x->'request'->>'id')::uuid into rq from jsonb_array_elements(public.home_supply_list('11111111-1111-1111-1111-111111111111')) x where x->>'id' = it::text;
  perform public.home_supply_request_decide(rq,'approved');
  begin perform public.home_supply_request_decide(rq,'approved'); assert false; exception when invalid_parameter_value then null; end;
  perform public.home_supply_request_decide(rq,'received');
  reset role; assert (select on_hand from public.home_supply_item where id=it) = 3, 'received refills to max'; set role authenticated;
  r := public.home_supply_count(it, 3); assert not (r->>'low')::boolean;
  begin perform public.home_supply_count(it, -1); assert false; exception when invalid_parameter_value then null; end;
  assert not public.home_supply_enabled(), 'ships off';
  raise notice 'PASS functions as scoped login';
end $$;
reset role; set role anon;
do $$ begin begin perform public.home_supply_list('11111111-1111-1111-1111-111111111111'); assert false; exception when insufficient_privilege then null; end; raise notice 'PASS anon refused'; end $$;
reset role; set role authenticated;
do $$ begin begin perform count(*) from public.home_supply_item; assert false; exception when insufficient_privilege then null; end; raise notice 'PASS no direct table read'; end $$;
SQL
echo ALL DONE
