#!/usr/bin/env bash
# Prove 20261212180300_ungated_writers_gate.sql on a throwaway PostgreSQL cluster with real roles. Nothing touches the live database.
#   runuser -u postgres -- bash scripts/verify-ungated-writers-gate-sql.sh      (initdb refuses to run as root)
# Order: fixture -> BEFORE state (the rollback file = live's bodies, md5-checked against live) -> migration (twice) -> behaviour
#        -> rollback -> md5 back to live.
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/ungated_writers_gate"
M="$REPO/supabase/migrations/20261212180300_ungated_writers_gate.sql"
R="$REPO/supabase/rollbacks/20261212180300_rollback_ungated_writers_gate.sql"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55442}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$T/01_fixture.sql" >/dev/null
run -d t -q -f "$R" >/dev/null                                   # BEFORE = live's bodies
run -d t -f "$T/02_before.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | sed 's/^psql:[^ ]* NOTICE:  //' | tee "$WORK/out.txt"
run -d t -q -f "$M" >/dev/null
run -d t -q -f "$M" >/dev/null && echo "PASS: migration applies twice (idempotent)" | tee -a "$WORK/out.txt"
run -d t -f "$T/03_after.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | sed 's/^psql:[^ ]* NOTICE:  //' | tee -a "$WORK/out.txt"
run -d t -q -f "$R" >/dev/null
run -d t -At -c "
 select case when public.t_body_md5('sync_resident_billing_flags') = '0c53f0a8f8a4d063cbb9b26d270babaf'
              and public.t_body_md5('ensure_mc_lt_billing_on_wrap') = '72b52616c814a253ddc4538ba790868b'
              and public.t_body_md5('save_insurance_mailing_address') = '890c6f4c633bec586257b23a0bc99416'
              and public.t_body_md5('list_internal_chat_users') = '4c8ed434d07e905d65e3f23c05c09dd9'
              and (select prosrc not like '%G access guard%' from pg_proc where proname = 'sync_resident_billing_flags')
              and (select pronargdefaults = 1 from pg_proc where proname = 'sync_resident_billing_flags')
              and has_function_privilege('authenticated', 'public.ensure_pay_periods(integer)', 'execute')
              and has_function_privilege('authenticated', 'public.record_email_delivery_event(text,text,text,text,text,text,text,timestamptz,jsonb)', 'execute')
             then 'PASS: rollback restores live bodies and grants' else 'FAIL: rollback does not restore live' end" | tee -a "$WORK/out.txt"
echo "---"; grep -cE 'PASS' "$WORK/out.txt" | sed 's/^/PASS count: /'
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
echo "ALL PROOFS PASSED"
