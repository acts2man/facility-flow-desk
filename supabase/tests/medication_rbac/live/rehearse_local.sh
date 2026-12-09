#!/usr/bin/env bash
# LOCAL REHEARSAL of the live dry-run batch on a THROWAWAY cluster. Nothing touches Supabase.
#   bash supabase/tests/medication_rbac/live/rehearse_local.sh        (as root it re-runs itself as `nobody`)
# The batch is for the state AFTER the overseer portal (PR A, PR B, B2) is applied, so the throwaway cluster first gets a stand-in for that state:
# the real overseer migration pieces the two medication tables depend on (make_prestate.sh) and the eight ledger versions.
# 1. builds the batch, 2. runs it exactly as the Supabase tool would (ONE simple query), 3. checks it ended in the planned error, changed
# NOTHING, and that the report is small enough to come back whole, 4. compares every matrix cell with the local proof (live S0 = local S1, live S2 = local S2),
# and the shared harness functions with their local twins, 5. breaks the batch twenty ways and checks each stop.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../../../.." && pwd)"; L="$REPO/supabase/tests/medication_rbac/live"; T="$REPO/supabase/tests/medication_rbac"
if [ "$(id -u)" = 0 ]; then
  OUTD="${OUTD:-/tmp/rbac-live-out}"; rm -rf "$OUTD"; mkdir -p "$OUTD"; bash "$L/build_live_batch.sh" "$OUTD" > "$OUTD/build.log"; bash "$L/make_prestate.sh" "$OUTD/prestate.sql" >> "$OUTD/build.log"
  # VARIANT: the soft deadline set to 0 s, rebuilt WITH matching hashes (so only the deadline is "wrong")
  rm -rf "$OUTD/src_deadline0"; mkdir -p "$OUTD/src_deadline0"; cp "$L"/*.sql "$OUTD/src_deadline0/"
  sed -i 's/if secs > 40 then/if secs > 0 then/' "$OUTD/src_deadline0/20_scaffold.sql"
  LIVE_SRC="$OUTD/src_deadline0" bash "$L/build_live_batch.sh" "$OUTD/variant_deadline0" > "$OUTD/variant_deadline0.log"
  chmod -R a+rwX "$OUTD"
  exec su -s /bin/bash nobody -c "REPO='$REPO' OUTD='$OUTD' bash '$L/rehearse_local.sh'"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done; export PATH
OUTD="${OUTD:?}"; B="$OUTD/medication_rbac_live_batch.sql"
W="$(mktemp -d)"; P="${PGPORT:-55551}"; trap 'pg_ctl -D "$W/d" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$W"' EXIT
initdb -U postgres -A trust -D "$W/d" >/dev/null; mkdir "$W/run"
pg_ctl -D "$W/d" -o "-k $W/run -p $P -c listen_addresses=''" -l "$W/d/log" start >/dev/null; sleep 2
q() { psql -h "$W/run" -p "$P" -U postgres -d t -X -At "$@"; }
createdb -h "$W/run" -p "$P" -U postgres t
q -q -f "$T/00_fixture.sql" >/dev/null; q -q -f "$L/90_rehearsal_fixture.sql" >/dev/null
q -q -f "$OUTD/prestate.sql" >/dev/null           # the overseer portal as PR A / PR B leave the two medication tables
q -q -c "insert into supabase_migrations.schema_migrations values ('20261203040000','overseer_core',null),('20261203040100','overseer_resident_access',null),('20261203120000','overseer_database_locks',null),('20261203120100','overseer_storage_locks',null),('20261203150000','overseer_b2',null),('20261203155000','overseer_home_scope',null),('20261203155500','overseer_lock_fail_closed',null),('20261203172000','overseer_money_lock',null)" >/dev/null
snap() { q -c "select md5(coalesce((select string_agg(x, '|' order by x) from (
    select 'fa:' || user_email || ':' || coalesce(assigned_role, '-') || ':' || coalesce(additional_roles::text, '-') x from public.functional_assignment
    union all select 'ufa:' || coalesce(user_id::text, '-') || ':' || facility_id from public.user_facility_access
    union all select 'med:' || id from public.medication union all select 'log:' || id from public.medication_log
    union all select 'pol:' || polrelid::regclass || ':' || polname || ':' || polcmd::text from pg_policy where polrelid in ('public.medication'::regclass, 'public.medication_log'::regclass)
    union all select 'fn:' || p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'overseer%' or p.proname like 'medication%')
    union all select 'schema:' || nspname from pg_namespace where nspname = 'rbac_t'
    union all select 'tbl:' || relname from pg_class where relname like 'medication_audit%'
    union all select 'trg:' || tgname from pg_trigger where not tgisinternal and tgrelid in ('public.medication'::regclass, 'public.medication_log'::regclass)
    union all select 'lockfn:' || md5(prosrc) from pg_proc where oid = 'public.overseer_lock_applies()'::regprocedure
    union all select 'priv:' || has_table_privilege('authenticated', 'public.medication', 'DELETE')::text) s), ''))"; }
BASE="$(snap)"; echo "baseline state hash: $BASE"
run() { { q -c "$(cat "$1")" 2>&1 || true; } | { grep -m1 -E '^ERROR' || true; } | cut -c1-400; }
fullrun() { q -c "$(cat "$1")" > "$2" 2>&1 || true; }

echo; echo "=== 1. THE REAL BATCH, run as one simple query (how the Supabase tool sends it)"
fullrun "$B" "$OUTD/result.txt"
echo "   FINISHED CORRECTLY lines: $(grep -c 'FINISHED CORRECTLY' "$OUTD/result.txt" || true)   END OF REPORT lines: $(grep -c 'END OF REPORT' "$OUTD/result.txt" || true)   ERROR lines: $(grep -c '^ERROR' "$OUTD/result.txt" || true)"
echo "   state hash after the run: $(snap)  ($( [ "$(snap)" = "$BASE" ] && echo UNCHANGED || echo '*** CHANGED ***'))"
FM="$(md5sum "$B" | cut -d' ' -f1)"; G0="$(md5sum "$L/00_guard.sql" | cut -d' ' -f1)"; BS="$(perl -0pe 's/\n+\z//' "$L/05_bootstrap.sql" | md5sum | cut -d' ' -f1)"
getv() { { grep -m1 -F "$1" "$OUTD/result.txt" || true; } | sed 's/^[^:]*: //'; }
echo "   file md5 $FM"
echo "   delivered WHOLE : $(getv 'delivered WHOLE')"
echo "   delivered CORE  : $(getv 'delivered CORE')"
echo "   chars before/after the core: $(getv 'delivered chars BEFORE') // $(getv 'delivered chars AFTER')"
echo "   part-0 span md5 : $(getv 'delivered PART 0 md5') (file $G0)"
echo "   bootstrap span  : $(getv 'delivered BOOTSTRAP md5') (file $BS)"
echo "   elapsed (the batch's own clock): $(getv 'elapsed seconds since the batch started') s"
RB="$(sed -n '/^ERROR:  MEDICATION-RBAC LIVE DRY RUN FINISHED/,/^END OF REPORT/p' "$OUTD/result.txt" | wc -c)"
echo "   the report is $RB bytes; everything the tool would return (all notices, message, context) is $(wc -c < "$OUTD/result.txt") bytes; lines after END OF REPORT: $(sed -n '/^END OF REPORT/,$p' "$OUTD/result.txt" | wc -l)"

echo; echo "=== 2. every matrix cell vs the local proof (live S0 = local S1_overseer_only, live S2 = local S2_with_pr_c; shared seats x cases 1-25, case 22 counts every log row and depends on the data)"
echo "   expectations line: $({ grep -m1 -A1 '^== 0\. EXPECTATIONS' "$OUTD/result.txt" | tail -1; } || true)"
echo "   audit line: $({ grep -m1 '^AUDIT CHECKS' "$OUTD/result.txt"; } || true)"
python3 - "$OUTD/result.txt" "$T/PROOF_RESULT_local.txt" <<'PY'
import re,sys
new=open(sys.argv[1]).read().split('\n'); old=open(sys.argv[2]).read().split('\n')
def mat_new(pat):
    i=next(k for k,l in enumerate(new) if re.search(pat,l)); out={}
    for l in new[i+2:]:
        m=re.match(r'^(.*?) <= (.*)$',l)
        if not m:
            if out: break
            continue
        cells=m.group(1).split()
        for seat in [x.strip() for x in m.group(2).split(',')]: out[seat]=cells
    return out
def mat_old(pat):
    i=next(k for k,l in enumerate(old) if re.search(pat,l)); out={}
    for l in old[i+2:]:
        m=re.match(r'^(\d+)\s+(\S+)\s*\| (.*)$',l)
        if not m:
            if out: break
            continue
        out[m.group(2)]=m.group(3).split()
    return out
n0=mat_new(r'^== 6\. MATRIX S0_live_now'); n2=mat_new(r'^== 2\. MATRIX S2_with_pr_c')
o1=mat_old(r'^##### MATRIX S1_overseer_only'); o2=mat_old(r'^##### MATRIX S2_with_pr_c')
bad=0; tot=0
for name,(a,b) in {'S0=S1':(n0,o1),'S2':(n2,o2)}.items():
    for seat in a:
        if seat not in b: continue
        for c in range(25):
            if c==21: continue
            tot+=1
            if a[seat][c]!=b[seat][c]: bad+=1; print('   DIFF',name,seat,'case',c+1,'live',a[seat][c],'local',b[seat][c])
print(f'   seats compared: {len([s for s in n0 if s in o1])}   cells compared: {tot}   differing cells: {bad}')
print('   seats only in the live run:',[s for s in n0 if s not in o1],' only in the local proof:',[s for s in o1 if s not in n0])
PY
echo "   shared harness functions, live scaffold vs local proof files (must be identical):"
python3 - "$L/20_scaffold.sql" "$T/20_battery.sql" "$T/30_audit_and_report.sql" "$T/40_extra_checks.sql" <<'PY'
import re,sys
def grab(path,name):
    s=open(path).read(); m=re.search(r'create (?:or replace )?function rbac_t\.'+name+r'\(',s)
    if not m: return None
    i=m.start(); o=s.index('$$',i); c=s.index('$$',o+2); e=s.index(';',c)+1
    return re.sub(r'create (or replace )?function','create function',s[i:e])
live=sys.argv[1]; pairs={'m':sys.argv[2],'try':sys.argv[2],'cases':sys.argv[2],'abbr':sys.argv[2],'expected_tokens':sys.argv[2],'token_string':sys.argv[2],'check_expected':sys.argv[2],'try_msg':sys.argv[4],'as_seat':sys.argv[4],'audit_check':sys.argv[3]}
bad=0
for n,p in pairs.items():
    a=grab(live,n); b=grab(p,n)
    ok = a is not None and a==b
    if not ok: bad+=1; print('   DRIFT in',n)
print(f'   {len(pairs)} functions compared, {bad} differ')
PY

echo; echo "=== 3. the whole report exactly as the batch prints it"
sed -n '/^ERROR:  MEDICATION-RBAC LIVE DRY RUN FINISHED/,/^END OF REPORT/p' "$OUTD/result.txt" | cut -c1-200

echo; echo "=== 4. BREAK THE BATCH TWENTY WAYS (N1-N11, with N2b, N5b-e, N6b, N8a-c and N9b). Each must stop with its own message and leave the database exactly as it was."
chk() { echo "   -> state: $([ "$(snap)" = "$BASE" ] && echo UNCHANGED || echo '*** CHANGED ***')"; }
neg() { echo "[$1]"; }
neg "N1 one byte of my migration changed (constants untouched)"; sed 's/medication_select/medication_selecT/' "$B" > "$W/n1.sql"; run "$W/n1.sql" | cut -c1-260; chk
neg "N2 sha256 constant wrong, md5 right"; python3 - "$B" "$W/n2.sql" <<'PY'
import re,sys
s=open(sys.argv[1]).read(); ms=list(re.finditer(r"\$rbac_t\$, '([0-9a-f]{32})', '([0-9a-f]{64})'\);",s)); m=ms[-1]
bad=('0' if m.group(2)[0]!='0' else '1')+m.group(2)[1:]
open(sys.argv[2],'w').write(s[:m.start(2)]+bad+s[m.end(2):])
PY
run "$W/n2.sql" | cut -c1-300; chk
neg "N2b md5 constant wrong, sha256 right"; python3 - "$B" "$W/n2b.sql" <<'PY'
import re,sys
s=open(sys.argv[1]).read(); ms=list(re.finditer(r"\$rbac_t\$, '([0-9a-f]{32})', '([0-9a-f]{64})'\);",s)); m=ms[-1]
bad=('0' if m.group(1)[0]!='0' else '1')+m.group(1)[1:]
open(sys.argv[2],'w').write(s[:m.start(1)]+bad+s[m.end(1):])
PY
run "$W/n2b.sql" | cut -c1-200; chk
neg "N3 another session has medication locked"; (psql -h "$W/run" -p "$P" -U postgres -d t -X -q -c "begin; lock table public.medication in access share mode; select pg_sleep(8); commit;" >/dev/null 2>&1 &) ; sleep 2
run "$B" | cut -c1-260; sleep 7; chk
neg "N4 only 3 borrowable logins"; q -c "update public.user_profile set is_active = false where email in ('pool1@rehearsal.test','pool2@rehearsal.test','pool3@rehearsal.test','pool4@rehearsal.test','pool5@rehearsal.test')" >/dev/null
run "$B" | cut -c1-260; q -c "update public.user_profile set is_active = true where email like 'pool%@rehearsal.test'" >/dev/null; chk
neg "N5 the overseer portal is not applied (overseer_lock_applies() is missing)"; q -c "alter function public.overseer_lock_applies() rename to overseer_lock_applies_x" >/dev/null
run "$B" | cut -c1-260; q -c "alter function public.overseer_lock_applies_x() rename to overseer_lock_applies" >/dev/null; chk
neg "N5b medication_access_level() already exists (this migration is already applied)"; q -c "create function public.medication_access_level() returns text language sql as 'select null::text'" >/dev/null
run "$B" | cut -c1-260; q -c "drop function public.medication_access_level()" >/dev/null; chk
neg "N5c an audit trigger is missing"; q -c "drop trigger trg_medication_audit_write on public.medication" >/dev/null
run "$B" | cut -c1-260; q -c "create trigger trg_medication_audit_write after insert or update or delete on public.medication for each row execute function public.medication_audit_write()" >/dev/null; chk
neg "N5d an extra policy exists on medication"; q -c "create policy zz_extra on public.medication for select to authenticated using (true)" >/dev/null
run "$B" | cut -c1-260; q -c "drop policy zz_extra on public.medication" >/dev/null; chk
neg "N5e overseer_lock_applies() is the OLD (fail-open) version"; q -c "create or replace function public.overseer_lock_applies() returns boolean language sql stable security definer set search_path = public as 'select public.overseer__is_overseer()'" >/dev/null
run "$B" | cut -c1-260; awk '/^create or replace function public\.overseer_lock_applies\(\)/{p=1} p{print}' "$REPO"/supabase/migrations/*_overseer_lock_fail_closed.sql | q -q -f - >/dev/null; chk
neg "N6 ledger already holds a later version"; q -c "insert into supabase_migrations.schema_migrations values ('20261209999999','later',null)" >/dev/null
run "$B" | cut -c1-260; q -c "delete from supabase_migrations.schema_migrations where version = '20261209999999'" >/dev/null; chk
neg "N6b an overseer portal version (B2) is missing from the ledger"; q -c "delete from supabase_migrations.schema_migrations where version = '20261203150000'" >/dev/null
run "$B" | cut -c1-260; q -c "insert into supabase_migrations.schema_migrations values ('20261203150000','overseer_b2',null)" >/dev/null; chk
# N7 the planned final error is MISSING from the (unhashed) bootstrap: the batch runs to the end and then tries to commit. Must NOT commit.
neg "N7 planned final RAISE missing (the batch runs to the end and then tries to commit)"; grep -v "using errcode = 'P0777'" "$B" > "$W/n7.sql"; echo "   raise lines left: $(grep -c "using errcode = 'P0777'" "$W/n7.sql" || true)"; run "$W/n7.sql" | cut -c1-260; chk
for spec in "a:scaffold:s/rollback this attempt/rollback this attemp/" "b:run:s/FINISHED CORRECTLY (rolled back/FINISHED CORRECTLY (rolled bak/" "c:preflight:s/need at least 5/need at least 4/"; do
  id="${spec%%:*}"; rest="${spec#*:}"; want="${rest%%:*}"; expr="${rest#*:}"
  neg "N8$id typo inside the $want text"; sed "$expr" "$B" > "$W/n8$id.sql"
  q -c "$(cat "$W/n8$id.sql")" > "$W/n8$id.out" 2>&1 || true
  { grep -m1 -E '^ERROR' "$W/n8$id.out" | cut -c1-120; } || true; echo "   texts named by the check: $({ grep -E '^  (preflight|scaffold|run|mine|ovr_[a-z0-9_]+):' "$W/n8$id.out" || true; } | cut -d: -f1 | tr -d ' ' | tr '\n' ' ')(expected: $want)"; chk
done
neg "N9 lock_timeout typo in part 0 (9s instead of 3s)"; sed "s/set local lock_timeout = '3s';/set local lock_timeout = '9s';/" "$B" > "$W/n9.sql"; run "$W/n9.sql" | cut -c1-200; chk
neg "N9b statement_timeout typo in part 0 (120s instead of 50s)"; sed "s/set local statement_timeout = '50s';/set local statement_timeout = '120s';/" "$B" > "$W/n9b.sql"; run "$W/n9b.sql" | cut -c1-200; chk
neg "N10 commit guard never armed (the insert that arms it is missing)"; sed 's/^insert into commit_guard values (1);$//' "$B" > "$W/n10.sql"; run "$W/n10.sql" | cut -c1-200; chk
neg "N11 soft deadline reached (variant with a 0 s limit)"; run "$OUTD/variant_deadline0/medication_rbac_live_batch.sql" | cut -c1-260; chk
echo "[N12 statement_timeout semantics on this server: $(q -c 'show server_version')]"
q -c "set local statement_timeout = '1s'; select pg_sleep(0.6); select pg_sleep(0.6); select pg_sleep(0.6); select 'three 0.6 s statements = 1.8 s finished under a 1 s statement_timeout'" 2>&1 | tail -1 || true
t1=$(date +%s.%N); { q -c "set local statement_timeout = '2s'; do \$a\$ begin execute 'do \$b\$ begin perform pg_sleep(5); end \$b\$'; end \$a\$;" 2>&1 || true; } | grep -m1 ERROR | cut -c1-120; t2=$(date +%s.%N); echo "   nested DO with a 5 s sleep stopped after $(python3 -c "print(round($t2-$t1,1))") s under a 2 s statement_timeout"
echo; echo "REHEARSAL DONE"
