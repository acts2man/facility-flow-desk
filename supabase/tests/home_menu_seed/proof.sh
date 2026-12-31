#!/usr/bin/env bash
# Local PG16 proof for 20270103170500_home_menu_starter_seed.sql (throwaway cluster, stubbed user tables). Touches nothing live.
set -euo pipefail
if [ "$(id -u)" = "0" ]; then S="$(mktemp -d)"; chown nobody "$S"; exec runuser -u nobody -- env TMPDIR="$S" HOME="$S" bash "$0"; fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
REPO="$(cd "$(dirname "$0")/../../.." && pwd)"; W="$(mktemp -d)"; P=55471
trap 'pg_ctl -D "$W/d" stop -m immediate >/dev/null 2>&1||true; rm -rf "$W"' EXIT
initdb -U postgres -A trust -D "$W/d" >/dev/null; mkdir "$W/r"
pg_ctl -D "$W/d" -o "-k $W/r -p $P -c listen_addresses=''" -l "$W/d/log" start >/dev/null; sleep 2
R() { psql -h "$W/r" -p $P -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
R <<SQL
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth; create function auth.uid() returns uuid language sql as \$\$ select nullif(current_setting('test.uid',true),'')::uuid \$\$;
create table public.user_profile(id uuid primary key, email text, is_active boolean);
create table public.functional_assignment(user_email text, assigned_role text);
insert into public.user_profile values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','exec@x',true),('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','cg@x',true);
insert into public.functional_assignment values ('exec@x','executive_director'),('cg@x','caregiver');
create table public.overseer_rule(key text primary key, value jsonb not null, updated_at timestamptz default now());
create function public.effective_actor_uuid(u uuid) returns uuid language sql as \$\$ select u \$\$;
grant usage on schema public, auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
SQL
R -f "$REPO/supabase/migrations/20270103170000_home_menu_recipes.sql"
R -f "$REPO/supabase/migrations/20270103170500_home_menu_starter_seed.sql"
R -f "$REPO/supabase/migrations/20270103170500_home_menu_starter_seed.sql"
R <<'SQL'
do $$ begin
  assert (select count(*) from public.menu_recipe) = 10, 'ten recipes once';
  assert (select count(*) from public.menu_cycle_slot) = 70, '14 days x 5 slots';
  assert (select count(*) from public.menu_cycle_slot where recipe_id is not null) = 11, 'linked slots';
end $$;
set test.uid='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'; set role authenticated;
do $$ begin assert jsonb_array_length(public.menu_cycle_get()->'slots') = 70, 'exec reads draft'; end $$;
reset role; set test.uid='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'; set role authenticated;
do $$ begin
  begin perform public.menu_cycle_get(); assert false, 'caregiver must be refused while draft'; exception when insufficient_privilege then null; end;
end $$;
reset role; update public.overseer_rule set value='true'::jsonb where key='page_open.home_menu'; set test.uid='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'; set role authenticated;
do $$ begin assert jsonb_array_length(public.menu_cycle_get()->'slots') = 70, 'caregiver reads after switch'; assert not (public.menu_cycle_get()->>'can_edit')::boolean, 'cannot edit'; end $$;
reset role; set test.uid=''; set role anon;
do $$ begin begin perform public.menu_cycle_get(); assert false; exception when insufficient_privilege then null; end; end $$;
SQL
echo ALL DONE
