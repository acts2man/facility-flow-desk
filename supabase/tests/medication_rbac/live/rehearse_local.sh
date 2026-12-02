#!/usr/bin/env bash
# LOCAL REHEARSAL of the live dry-run batch on a THROWAWAY cluster. Nothing touches Supabase.
#   bash supabase/tests/medication_rbac/live/rehearse_local.sh        (as root it re-runs itself as `nobody`)
# 1. builds the batch, 2. runs it exactly as the Supabase tool would (ONE simple query), 3. checks it ended in the planned error and
# changed NOTHING, 4. compares every matrix cell with the earlier proof, 5. breaks the batch seven ways and checks each stop.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../../../.." && pwd)"; L="$REPO/supabase/tests/medication_rbac/live"; T="$REPO/supabase/tests/medication_rbac"
if [ "$(id -u)" = 0 ]; then
  OUTD="${OUTD:-/tmp/rbac-live-out}"; rm -rf "$OUTD"; mkdir -p "$OUTD"; bash "$L/build_live_batch.sh" "$OUTD" > "$OUTD/build.log"; chmod -R a+rwX "$OUTD"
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
snap() { q -c "select md5(coalesce((select string_agg(x, '|' order by x) from (
    select 'fa:' || user_email || ':' || coalesce(assigned_role, '-') || ':' || coalesce(additional_roles::text, '-') x from public.functional_assignment
    union all select 'ufa:' || coalesce(user_id::text, '-') || ':' || facility_id from public.user_facility_access
    union all select 'med:' || id from public.medication union all select 'log:' || id from public.medication_log
    union all select 'pol:' || polrelid::regclass || ':' || polname || ':' || polcmd::text from pg_policy where polrelid in ('public.medication'::regclass, 'public.medication_log'::regclass)
    union all select 'fn:' || p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'overseer%' or p.proname like 'medication%')
    union all select 'schema:' || nspname from pg_namespace where nspname = 'rbac_t'
    union all select 'tbl:' || relname from pg_class where relname like 'medication_audit%'
    union all select 'trg:' || tgname from pg_trigger where not tgisinternal and tgrelid in ('public.medication'::regclass, 'public.medication_log'::regclass)
    union all select 'priv:' || has_table_privilege('authenticated', 'public.medication', 'DELETE')::text) s), ''))"; }
BASE="$(snap)"; echo "baseline state hash: $BASE"
run() { q -c "$(cat "$1")" 2>&1 | grep -E '^ERROR' | head -1 | cut -c1-400 || true; }
fullrun() { q -c "$(cat "$1")" > "$2" 2>&1 || true; }

echo; echo "=== 1. THE REAL BATCH, run as one simple query (how the Supabase tool sends it)"
fullrun "$B" "$OUTD/result.txt"
head -c 200 "$OUTD/result.txt" | head -2; echo "..."
echo "   FINISHED CORRECTLY lines: $(grep -c 'FINISHED CORRECTLY' "$OUTD/result.txt" || true)   END OF REPORT lines: $(grep -c 'END OF REPORT' "$OUTD/result.txt" || true)   ERROR lines: $(grep -c '^ERROR' "$OUTD/result.txt" || true)"
echo "   state hash after the run: $(snap)  ($( [ "$(snap)" = "$BASE" ] && echo UNCHANGED || echo '*** CHANGED ***'))"

echo; echo "=== 2. every matrix cell vs the earlier proof (S0 and S2, the 20 shared seats x the 21 shared cases)"
python3 - "$OUTD/result.txt" "$T/PROOF_RESULT_local.txt" <<'PY'
import re,sys
new=open(sys.argv[1]).read().split('\n'); old=open(sys.argv[2]).read().split('\n')
def mat(lines,start_pat,width,ncol,stop_pat=None):
    i=next(k for k,l in enumerate(lines) if re.search(start_pat,l)); out={}
    for l in lines[i+2:]:
        m=re.match(r'^(\d+)\s+(\S+)\s*\| (.*)$',l)
        if not m:
            if out: break
            continue
        cells=[l2.strip() for l2 in re.findall('.{%d}'%width, m.group(3).ljust(width*ncol))]
        out[m.group(2)]=cells
    return out
n0=mat(new,r'^== MATRIX S0_live_today',9,22); n2=mat(new,r'^== MATRIX S2_with_pr_c',9,22)
o0=mat(old,r'^##### MATRIX S0_live_today',8,21); o2=mat(old,r'^##### MATRIX S2_with_pr_c',8,21)
bad=0; tot=0
for name,(a,b) in {'S0':(n0,o0),'S2':(n2,o2)}.items():
    for seat in a:
        if seat not in b: continue
        for c in range(21):
            tot+=1
            if a[seat][c]!=b[seat][c]: bad+=1; print('   DIFF',name,seat,'case',c+1,'new',a[seat][c],'old',b[seat][c])
print(f'   seats compared: {len([s for s in n0 if s in o0])}   cells compared: {tot}   differing cells: {bad}')
print('   seats only in the new run:',[s for s in n0 if s not in o0],' only in the old:',[s for s in o0 if s not in n0])
PY

echo; echo "=== 3. the report the batch prints (everything but the matrices)"
grep -v -E '^[0-9]+ +[a-zA-Z_]+ +\| ' "$OUTD/result.txt" | grep -v '^ord ' | head -90

echo; echo "=== 4. BREAK THE BATCH SEVEN WAYS. Each must stop with its own message and leave the database exactly as it was."
chk() { echo "   -> state: $([ "$(snap)" = "$BASE" ] && echo UNCHANGED || echo '*** CHANGED ***')"; }
neg() { echo "[$1]"; }
# N1 text altered but constants left alone
neg "N1 one byte of my migration changed (constants untouched)"; sed 's/medication_select/medication_selecT/' "$B" > "$W/n1.sql"; run "$W/n1.sql" | cut -c1-260; chk
# N2 only the sha256 constant is wrong (md5 still right)
neg "N2 sha256 constant wrong, md5 right"; python3 - "$B" "$W/n2.sql" <<'PY'
import re,sys
s=open(sys.argv[1]).read(); ms=list(re.finditer(r"\$rbac_t\$, '([0-9a-f]{32})', '([0-9a-f]{64})'\);",s)); m=ms[-1]
bad=('0' if m.group(2)[0]!='0' else '1')+m.group(2)[1:]
open(sys.argv[2],'w').write(s[:m.start(2)]+bad+s[m.end(2):])
PY
run "$W/n2.sql" | cut -c1-300; chk
neg "N2b md5 constant wrong, sha256 right"; python3 - "$B" "$W/n2b.sql" <<'PY2'
import re,sys
s=open(sys.argv[1]).read(); ms=list(re.finditer(r"\$rbac_t\$, '([0-9a-f]{32})', '([0-9a-f]{64})'\);",s)); m=ms[-1]
bad=('0' if m.group(1)[0]!='0' else '1')+m.group(1)[1:]
open(sys.argv[2],'w').write(s[:m.start(1)]+bad+s[m.end(1):])
PY2
run "$W/n2b.sql" | cut -c1-200; chk
# N3 another session holds a lock on medication
neg "N3 another session has medication locked"; (psql -h "$W/run" -p "$P" -U postgres -d t -X -q -c "begin; lock table public.medication in access share mode; select pg_sleep(8); commit;" >/dev/null 2>&1 &) ; sleep 2
run "$B" | cut -c1-260; sleep 7; chk
# N4 too few borrowable logins
neg "N4 only 3 borrowable logins"; q -c "update public.user_profile set is_active = false where email in ('pool1@rehearsal.test','pool2@rehearsal.test','pool3@rehearsal.test','pool4@rehearsal.test','pool5@rehearsal.test')" >/dev/null
run "$B" | cut -c1-260; q -c "update public.user_profile set is_active = true where email like 'pool%@rehearsal.test'" >/dev/null; chk
# N5 an overseer function already exists
neg "N5 overseer__role() already exists"; q -c "create function public.overseer__role() returns text language sql as 'select 1::text'" >/dev/null
run "$B" | cut -c1-260; q -c "drop function public.overseer__role()" >/dev/null; chk
# N6 ledger max not earlier than my stamp
neg "N6 ledger already holds a later version"; q -c "insert into supabase_migrations.schema_migrations values ('20261204000001','later',null)" >/dev/null
run "$B" | cut -c1-260; q -c "delete from supabase_migrations.schema_migrations where version = '20261204000001'" >/dev/null; chk
# N7 the planned final error is missing (a cut-off send): must NOT commit
neg "N7 final RAISE removed (simulates a cut-off send)"; grep -v "raise exception '%', rep using errcode = 'P0777';" "$B" > "$W/n7.sql"
echo "   planned-raise lines left: $(grep -c "using errcode = 'P0777'" "$W/n7.sql" || true)"; run "$W/n7.sql" | cut -c1-260; chk
echo; echo "REHEARSAL DONE"
