#!/usr/bin/env bash
# Anthem Recuperative Care track: run the real migration against a throwaway PostgreSQL cluster, twice, then the checks
# (which always end in RAISE EXCEPTION). Nothing here touches the live database.
# As root: runuser -u postgres -- bash scripts/verify-recup-track-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55449}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
T="$REPO/supabase/tests/recup_track"
M="$REPO/supabase/migrations/20261229153500_anthem_recup_track.sql"
run -f "$T/01_fixture.sql" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -f "$M" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -f "$M" >/dev/null
[ "$(run -tAc "select count(*) from payer_alias where canonical = 'anthem_recuperative'")" = 1 ] || { echo "FAIL payer count"; exit 1; }
out="$(run -v rsc_id=00000000-0000-0000-0000-00000000000a -f "$T/02_checks.sql" 2>&1 || true)"
echo "$out" | grep -o 'RECUP_PROOF.*' || { echo "$out"; exit 1; }
echo "$out" | grep -q 'fail=0' || exit 1
echo "all checks passed"
# a signed-in login and anon cannot touch the tables directly
for role in authenticated anon; do
  for tbl in recup_track recup_authorization recup_track_event recup_home recup_home_document recup_home_inspection recup_home_corrective_action; do
    if run -c "set role $role; select 1 from public.$tbl limit 1" >/dev/null 2>&1; then echo "FAIL $role can read $tbl"; exit 1; fi
  done
  if run -c "set role $role; select public.recup_due_items(null)" >/dev/null 2>&1; then echo "FAIL $role can run recup_due_items"; exit 1; fi
done
if run -c "set role anon; select public.recup_track_get(gen_random_uuid())" >/dev/null 2>&1; then echo "FAIL anon can call recup_track_get"; exit 1; fi
echo "direct table access refused for authenticated and anon"
