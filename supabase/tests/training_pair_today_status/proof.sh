#!/usr/bin/env bash
# Throwaway-PostgreSQL proof for 20270105040000_training_pair_today_status.sql, on the training_pair_shared_work fixture and seed.
# Both functions are first brought to the bodies live ran on 2027-01-01 (md5 checked). Never touches live.
set -euo pipefail
if [ "$(id -u)" = 0 ]; then exec su -s /bin/bash nobody -c "REPO='$(cd "$(dirname "$0")/../../.." && pwd)' bash '$0'"; fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
REPO="${REPO:-$(cd "$(dirname "$0")/../../.." && pwd)}"; B="$REPO/supabase/tests/training_pair_shared_work"; T="$REPO/supabase/tests/training_pair_today_status"; S=20270105040000
W=$(mktemp -d); trap 'pg_ctl -D $W/d stop -m immediate >/dev/null 2>&1; rm -rf $W' EXIT
initdb -U postgres -A trust -D $W/d >/dev/null; mkdir $W/r
pg_ctl -D $W/d -o "-k $W/r -p 55582 -c listen_addresses=''" -l $W/log start >/dev/null; sleep 2
P="psql -h $W/r -p 55582 -U postgres -d postgres -v ON_ERROR_STOP=1 -q -t -A"
sed "s/^maintenance_proof__can_review/overseer_today overseer_tuesday_ranking overseer__current_homes &/" "$B/extract.py" > $W/extract.py
python3 $W/extract.py "$REPO/supabase/migrations" 20270105030000 $W/f.sql
python3 - "$REPO/supabase/migrations/20261203180000_overseer_rules.sql" $W/rules.sql <<'PY'
import sys; s=open(sys.argv[1]).read(); i=s.index('insert into public.overseer_rule (key, value, note) values'); open(sys.argv[2],'w').write(s[i:s.index('on conflict (key) do nothing;',i)+29])
PY
$P -f "$B/fixture.sql" >/dev/null; $P -f $W/f.sql >/dev/null; $P -f $W/rules.sql >/dev/null; $P -f "$B/seed.sql" >/dev/null
$P -1 -f "$REPO/supabase/migrations/20270105030000_training_pair_shared_work.sql" >/dev/null 2>&1
$P -f "$T/live_shape.sql" | tee $W/out
MIG="$REPO/supabase/migrations/${S}_training_pair_today_status.sql"; RB="$REPO/supabase/rollbacks/${S}_rollback_training_pair_today_status.sql"
funcs() { $P -c "select proname || ' ' || md5(pg_get_functiondef(oid)) from pg_proc where pronamespace='public'::regnamespace and prokind='f' order by 1"; }
funcs > $W/before
echo "--- before"; $P -f "$T/before.sql" | tee -a $W/out
$P -1 -f "$MIG" >/dev/null; $P -1 -f "$MIG" >/dev/null; funcs > $W/mid
[ "$(diff $W/before $W/mid | grep -c '^>')" = 2 ] && echo "PASS exactly two functions changed" | tee -a $W/out || echo "FAIL changed set" | tee -a $W/out
echo "--- after"; $P -f "$T/after.sql" | tee -a $W/out
$P -1 -f "$RB" >/dev/null; $P -1 -f "$RB" >/dev/null; funcs > $W/after
diff $W/before $W/after >/dev/null && echo "PASS rollback puts every function back" | tee -a $W/out || { echo "FAIL rollback" | tee -a $W/out; diff $W/before $W/after || true; }
echo "pass: $(grep -c '^PASS' $W/out)  fail: $(grep -c '^FAIL' $W/out || true)"; ! grep -q '^FAIL' $W/out
