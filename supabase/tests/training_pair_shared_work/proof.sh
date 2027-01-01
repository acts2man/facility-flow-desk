#!/usr/bin/env bash
# Throwaway-PostgreSQL proof for 20270105030000_training_pair_shared_work.sql. Tables are reduced copies (fixture.sql); every function is the real
# committed body (extract.py). Each check runs as the real `authenticated` / `anon` database role. Never touches live.
set -euo pipefail
if [ "$(id -u)" = 0 ]; then exec su -s /bin/bash nobody -c "REPO='$(cd "$(dirname "$0")/../../.." && pwd)' bash '$0'"; fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
REPO="${REPO:-$(cd "$(dirname "$0")/../../.." && pwd)}"; T="$REPO/supabase/tests/training_pair_shared_work"; S=20270105030000
W=$(mktemp -d); trap 'pg_ctl -D $W/d stop -m immediate >/dev/null 2>&1; rm -rf $W' EXIT
initdb -U postgres -A trust -D $W/d >/dev/null; mkdir $W/r
pg_ctl -D $W/d -o "-k $W/r -p 55581 -c listen_addresses=''" -l $W/log start >/dev/null; sleep 2
P="psql -h $W/r -p 55581 -U postgres -d postgres -v ON_ERROR_STOP=1 -q -t -A"
python3 "$T/extract.py" "$REPO/supabase/migrations" $S $W/f.sql
python3 - "$REPO/supabase/migrations/20261203180000_overseer_rules.sql" $W/rules.sql <<'PY'
import sys; s=open(sys.argv[1]).read(); i=s.index('insert into public.overseer_rule (key, value, note) values'); open(sys.argv[2],'w').write(s[i:s.index('on conflict (key) do nothing;',i)+29])
PY
$P -f "$T/fixture.sql" >/dev/null; $P -f $W/f.sql >/dev/null; $P -f $W/rules.sql >/dev/null; $P -f "$T/seed.sql" >/dev/null
MIG="$REPO/supabase/migrations/${S}_training_pair_shared_work.sql"; RB="$REPO/supabase/rollbacks/${S}_rollback_training_pair_shared_work.sql"
funcs() { $P -c "select p.proname || ' ' || md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname not in ('f','ans','take','sh') order by 1"; }
funcs > $W/before
echo "--- before the change"; $P -f "$T/before.sql" | tee $W/out
$P -1 -f "$MIG" >/dev/null 2>&1; $P -1 -f "$MIG" >/dev/null 2>&1   # applying twice changes nothing more
echo "--- after the change"; $P -f "$T/after.sql" | tee -a $W/out
$P -1 -f "$RB" >/dev/null 2>&1; funcs > $W/after
if diff <(cut -d' ' -f1,2 $W/before) <(cut -d' ' -f1,2 $W/after) >/dev/null; then echo "PASS rollback puts every function back as it was"; else echo "FAIL rollback"; diff $W/before $W/after || true; fi | tee -a $W/out
echo "pass: $(grep -c '^PASS' $W/out)  fail: $(grep -c '^FAIL' $W/out || true)"; ! grep -q '^FAIL' $W/out
