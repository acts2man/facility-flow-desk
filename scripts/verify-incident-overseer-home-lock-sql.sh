#!/usr/bin/env bash
# Proves the incident_report overseer home lock (and its rollback) on a throwaway PostgreSQL cluster. Nothing touches live.
#   ./scripts/verify-incident-overseer-home-lock-sql.sh    (as root it re-runs itself as a normal user)
set -euo pipefail
if [ -z "${T:-}" ]; then
  REPO="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
  if [ "$(id -u)" = "0" ]; then
    id pgtest >/dev/null 2>&1 || useradd -m pgtest
    COPY="$(mktemp -d)"; cp "$REPO"/supabase/tests/incident_overseer_home_lock/*.sql "$COPY/"
    cp "$REPO"/supabase/migrations/*_incident_report_overseer_home_lock.sql "$COPY/mig.sql"
    cp "$REPO"/supabase/rollbacks/*_rollback_incident_report_overseer_home_lock.sql "$COPY/rb.sql"
    cp "${BASH_SOURCE[0]:-$0}" "$COPY/run.sh"; chmod -R a+rX "$COPY"
    rc=0; su pgtest -s /bin/bash -c "T='$COPY' bash '$COPY/run.sh'" || rc=$?; rm -rf "$COPY"; exit $rc
  fi
  T="$REPO/supabase/tests/incident_overseer_home_lock"
  cp "$(ls "$REPO"/supabase/migrations/*_incident_report_overseer_home_lock.sql)" "$T/.mig.tmp"; fi
MIG="${T}/mig.sql"; RB="${T}/rb.sql"
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done; export PATH
WORK="$(mktemp -d)"; PORT="${PGPORT:-55583}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null; mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null; sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -d t -q -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -f "$T/00_fixture.sql" >/dev/null
echo "--- BEFORE the migration: the hole (overseer 1 should see every home) ---"
psql -h "$WORK/run" -p "$PORT" -U postgres -d t -At -c "set request.jwt.claim.sub='00000000-0000-0000-0000-000000000002'; set role authenticated; select 'before: overseer 2 (home C only) sees ' || count(*) || ' of 5 reports' from public.incident_report"
run -f "$MIG"; run -f "$MIG"   # applying twice must be harmless
psql -h "$WORK/run" -p "$PORT" -U postgres -d t -At -f "$T/10_checks.sql" 2>&1 | tee "$WORK/after.txt" | grep -E '^(PASS|FAIL)'
! grep -q '^FAIL' "$WORK/after.txt" || { echo "FAIL found"; exit 1; }
[ "$(grep -c '^PASS' "$WORK/after.txt")" -ge 18 ] || { echo "FAIL: fewer than 18 PASS lines"; exit 1; }
run -f "$RB"
n="$(run -At -c "select count(*) from pg_policies where tablename='incident_report' and policyname='incident_report_overseer_home_lock'")"
[ "$n" = "0" ] || { echo "FAIL: rollback left the policy"; exit 1; }
echo "ALL PROOFS PASSED"
