#!/usr/bin/env bash
# Throwaway-PG proof for 20261230071500_walkthrough_training_view.sql. Uses stub tables (NOT the real schema): it proves the gate logic only.
set -euo pipefail
if [ "$(id -u)" = 0 ]; then exec su -s /bin/bash nobody -c "REPO='$(cd "$(dirname "$0")/../../.." && pwd)' bash '$0'"; fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
REPO="${REPO:-$(cd "$(dirname "$0")/../../.." && pwd)}"
W=$(mktemp -d); trap 'pg_ctl -D $W/d stop -m immediate >/dev/null 2>&1; rm -rf $W' EXIT
initdb -U postgres -A trust -D $W/d >/dev/null; mkdir $W/r
pg_ctl -D $W/d -o "-k $W/r -p 55577 -c listen_addresses=''" -l $W/log start >/dev/null; sleep 2
P="psql -h $W/r -p 55577 -U postgres -v ON_ERROR_STOP=1 -q -t -A"
$P -d postgres <<'SQL'
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth; create schema storage;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('app.uid', true), '')::uuid $$;
create function storage.foldername(n text) returns text[] language sql as $$ select string_to_array(n, '/') $$;
create table storage.objects (name text, bucket_id text);
create table public.user_profile (id uuid primary key, is_active boolean);
create table public.overseer_cover (id serial primary key, covered_user_id uuid, covering_user_id uuid, starts_on date, ends_on date, note text, cancelled_at timestamptz);
create table public.walkthrough (id uuid primary key, overseer_id uuid, is_practice boolean, status text, week_start date, walkthrough_date date);
create table public.walkthrough_item (id uuid primary key, code text, label text, sort int);
create table public.walkthrough_answer (id uuid primary key default gen_random_uuid(), walkthrough_id uuid, item_id uuid, status text, note text, urgent boolean default false, photo_paths text[] default '{}', resident_label text);
create function public.overseer__today() returns date language sql as $$ select date '2026-12-29' $$;
create function public.overseer__week_start(d date) returns date language sql as $$ select date '2026-12-28' $$;
create function public.overseer__wt_json(w public.walkthrough) returns jsonb language sql as $$ select to_jsonb(w) $$;
insert into public.user_profile values
 ('00000000-0000-0000-0000-000000000001', true),  -- trainer
 ('00000000-0000-0000-0000-000000000002', true),  -- trainee
 ('00000000-0000-0000-0000-000000000003', true),  -- stranger
 ('00000000-0000-0000-0000-000000000004', false); -- inactive trainer
insert into public.walkthrough values
 ('10000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002',false,'draft','2026-12-28','2026-12-29'),
 ('10000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000002',true,'draft','2026-12-28','2026-12-29');
insert into public.walkthrough_item values ('20000000-0000-0000-0000-000000000001','A1','Item',1);
insert into public.walkthrough_answer(walkthrough_id,item_id,status) values ('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','met');
insert into public.overseer_cover(covered_user_id,covering_user_id,starts_on,ends_on,note) values
 ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000001','2026-12-29','2026-12-31','Training pair');
SQL
$P -d postgres -f "$REPO/supabase/migrations/20261230071500_walkthrough_training_view.sql" 2>&1 | grep -v "^SET$" || true
pass=0; fail=0
chk() { # name role uid owner expect(ok|deny)
  local out; out=$($P -d postgres -c "set role $2; select set_config('app.uid','$3',false); select public.walkthrough_training_view('$4')" 2>&1 || true)
  local got=deny; echo "$out" | grep -q '"ok"' && got=ok
  if [ "$got" = "$5" ]; then pass=$((pass+1)); echo "PASS $1"; else fail=$((fail+1)); echo "FAIL $1: $out"; fi
}
T=00000000-0000-0000-0000-000000000001; E=00000000-0000-0000-0000-000000000002; S=00000000-0000-0000-0000-000000000003; I=00000000-0000-0000-0000-000000000004
chk "trainer reads trainee" authenticated $T $E ok
chk "stranger refused" authenticated $S $E deny
chk "trainee reading trainer (not covered that way) refused" authenticated $E $T deny
chk "anon refused" anon "" $E deny
chk "no login refused" authenticated "" $E deny
$P -d postgres -c "insert into public.overseer_cover(covered_user_id,covering_user_id,starts_on,ends_on,note) values ('$S','$T','2026-12-29','2026-12-31',null)"
chk "plain vacation cover refused" authenticated $T $S deny
$P -d postgres -c "insert into public.overseer_cover(covered_user_id,covering_user_id,starts_on,ends_on,note) values ('$S','$T','2026-12-01','2026-12-20','Training pair')"
chk "expired training window refused" authenticated $T $S deny
$P -d postgres -c "insert into public.overseer_cover(covered_user_id,covering_user_id,starts_on,ends_on,note,cancelled_at) values ('$S','$T','2026-12-29','2026-12-31','Training pair', now())"
chk "ended (cancelled) training window refused" authenticated $T $S deny
$P -d postgres -c "insert into public.overseer_cover(covered_user_id,covering_user_id,starts_on,ends_on,note) values ('$S','$I','2026-12-29','2026-12-31','Training pair')"
chk "inactive trainer refused" authenticated $I $S deny
# practice walkthrough is never shown, and only the real one is returned
n=$($P -d postgres -c "set role authenticated; select set_config('app.uid','$T',false); select jsonb_array_length(public.walkthrough_training_view('$E')->'walkthroughs')" | tail -1)
[ "$n" = 1 ] && { pass=$((pass+1)); echo "PASS practice excluded"; } || { fail=$((fail+1)); echo "FAIL practice excluded ($n)"; }
ph() { $P -d postgres -c "set role $1; select set_config('app.uid','$2',false); select public.walkthrough_training_can_read_photo('$3')" | tail -1; }
[ "$(ph authenticated $T 10000000-0000-0000-0000-000000000001/x.jpg)" = t ] && { pass=$((pass+1)); echo "PASS trainer photo"; } || { fail=$((fail+1)); echo "FAIL trainer photo"; }
[ "$(ph authenticated $S 10000000-0000-0000-0000-000000000001/x.jpg)" = f ] && { pass=$((pass+1)); echo "PASS stranger photo refused"; } || { fail=$((fail+1)); echo "FAIL stranger photo"; }
[ "$(ph authenticated $T 10000000-0000-0000-0000-000000000002/x.jpg)" = f ] && { pass=$((pass+1)); echo "PASS practice photo refused"; } || { fail=$((fail+1)); echo "FAIL practice photo"; }
$P -d postgres -c "insert into public.walkthrough values ('10000000-0000-0000-0000-000000000003','$E',false,'draft','2026-12-21','2026-12-22'),('10000000-0000-0000-0000-000000000004','$E',false,'cancelled','2026-12-28','2026-12-29')"
[ "$(ph authenticated $T 10000000-0000-0000-0000-000000000003/x.jpg)" = f ] && { pass=$((pass+1)); echo "PASS old-week photo refused"; } || { fail=$((fail+1)); echo "FAIL old-week photo"; }
[ "$(ph authenticated $T 10000000-0000-0000-0000-000000000004/x.jpg)" = f ] && { pass=$((pass+1)); echo "PASS cancelled photo refused"; } || { fail=$((fail+1)); echo "FAIL cancelled photo"; }
$P -d postgres -c "update public.user_profile set is_active=false where id='$E'"
chk "inactive trainee refused" authenticated $T $E deny
$P -d postgres -c "update public.user_profile set is_active=true where id='$E'"
# anon has no EXECUTE on any of the three
for f in "walkthrough_training_view('$E')" "walkthrough_training_can_view('$E')" "walkthrough_training_can_read_photo('a/b')"; do
  r=$($P -d postgres -c "set role anon; select public.$f" 2>&1 || true)
  echo "$r" | grep -q "permission denied" && { pass=$((pass+1)); echo "PASS anon no execute $f"; } || { fail=$((fail+1)); echo "FAIL anon execute $f: $r"; }
done
echo "RESULT $pass pass, $fail fail"; [ $fail = 0 ]
