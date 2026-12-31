#!/usr/bin/env bash
# Throwaway-PG proof for 20261230073500_training_pair_120_days.sql (stub dependencies; proves the length rule only).
set -euo pipefail
if [ "$(id -u)" = 0 ]; then exec su -s /bin/bash nobody -c "REPO='$(cd "$(dirname "$0")/../../.." && pwd)' bash '$0'"; fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
REPO="${REPO:-$(cd "$(dirname "$0")/../../.." && pwd)}"
W=$(mktemp -d); trap 'pg_ctl -D $W/d stop -m immediate >/dev/null 2>&1; rm -rf $W' EXIT
initdb -U postgres -A trust -D $W/d >/dev/null; mkdir $W/r
pg_ctl -D $W/d -o "-k $W/r -p 55578 -c listen_addresses=''" -l $W/log start >/dev/null; sleep 2
P="psql -h $W/r -p 55578 -U postgres -v ON_ERROR_STOP=1 -q -t -A"
$P -d postgres <<'SQL'
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select '00000000-0000-0000-0000-00000000000a'::uuid $$;
create function public.overseer__today() returns date language sql as $$ select date '2026-12-29' $$;
create function public.effective_actor_uuid(u uuid) returns uuid language sql as $$ select u $$;
create function public.is_exec() returns boolean language sql as $$ select true $$;
create function public.normalize_role(r text) returns text language sql as $$ select r $$;
create table public.user_profile (id uuid primary key, email text, is_active boolean);
create table public.functional_assignment (user_email text, assigned_role text, created_at timestamptz default now());
create table public.facility (id uuid primary key, home_number int);
create function public.overseer__own_homes_of(u uuid) returns setof uuid language sql as $$ select id from public.facility $$;
create table public.user_coverage (id uuid primary key default gen_random_uuid(), covered_user_id uuid, covering_user_id uuid, starts_on date, ends_on date, note text, created_by uuid);
create table public.overseer_cover (id uuid primary key default gen_random_uuid(), covered_user_id uuid, covering_user_id uuid, starts_on date not null, ends_on date not null, note text, user_coverage_id uuid, created_by uuid, cancelled_at timestamptz,
  training boolean generated always as (coalesce(note,'')='Training pair') stored,
  constraint overseer_cover_window_check check (ends_on >= starts_on and ends_on - starts_on <= 29));
insert into public.user_profile values ('00000000-0000-0000-0000-000000000001','trainer@x',true),('00000000-0000-0000-0000-000000000002','trainee@x',true);
insert into public.functional_assignment values ('trainer@x','home_overseer'),('trainee@x','home_overseer');
insert into public.facility values (gen_random_uuid(),7);
SQL
$P -d postgres -f "$REPO/supabase/migrations/20261230073500_training_pair_120_days.sql" 2>&1 | grep -v "^SET$" || true
pass=0; fail=0
T=00000000-0000-0000-0000-000000000001; E=00000000-0000-0000-0000-000000000002
set_() { $P -d postgres -c "select (public.overseer_cover_set('$E','$T','$1','$2',$3,$4)->>'ok')||coalesce(' '||(public.overseer_cover_set('$E','$T','$1','$2',$3,true)->>'error'),'')"; }
ok() { # name start end note(sql) dry expect-prefix
  r=$($P -d postgres -c "select public.overseer_cover_set('$E','$T','$2','$3',$4,$5)->>'ok'")
  [ "$r" = "$6" ] && { pass=$((pass+1)); echo "PASS $1"; } || { fail=$((fail+1)); echo "FAIL $1 (got $r)"; }; }
ok "training 92 days ok (dry)" 2026-12-29 2027-03-31 "'Training pair'" true true
ok "training 120 days ok (dry)" 2026-12-29 2027-04-27 "'Training pair'" true true
ok "training 121 days refused" 2026-12-29 2027-04-28 "'Training pair'" true false
ok "vacation 30 days ok" 2026-12-29 2027-01-27 "null" true true
ok "vacation 31 days refused" 2026-12-29 2027-01-28 "null" true false
ok "other note 60 days refused" 2026-12-29 2027-02-26 "'Training pair 2'" true false
ok "training 120 days real write" 2026-12-29 2027-04-27 "'Training pair'" false true
r=$($P -d postgres -c "insert into public.overseer_cover(covered_user_id,covering_user_id,starts_on,ends_on,note) values ('$E','$T','2026-12-29','2027-02-26',null)" 2>&1 || true)
echo "$r" | grep -q "overseer_cover_window_check" && { pass=$((pass+1)); echo "PASS table check refuses 60-day vacation row"; } || { fail=$((fail+1)); echo "FAIL table check: $r"; }
r=$($P -d postgres -c "insert into public.overseer_cover(covered_user_id,covering_user_id,starts_on,ends_on,note) values ('$E','$T','2026-12-29','2027-05-01','Training pair')" 2>&1 || true)
echo "$r" | grep -q "overseer_cover_window_check" && { pass=$((pass+1)); echo "PASS table check refuses 124-day training row"; } || { fail=$((fail+1)); echo "FAIL table check 2: $r"; }
r=$($P -d postgres -c "set role anon; select public.overseer_cover_set('$E','$T','2026-12-29','2026-12-30',null,true)" 2>&1 || true)
echo "$r" | grep -q "permission denied" && { pass=$((pass+1)); echo "PASS anon no execute"; } || { fail=$((fail+1)); echo "FAIL anon: $r"; }
echo "RESULT $pass pass, $fail fail"; [ $fail = 0 ]
