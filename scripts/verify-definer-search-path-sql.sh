#!/usr/bin/env bash
# Prove 20261212195200_definer_search_path_pg_temp (and its rollback) on a throwaway PostgreSQL cluster. Nothing touches live.
#   ./scripts/verify-definer-search-path-sql.sh     (as root it re-runs itself as `nobody`: PostgreSQL refuses root)
# MIG / RB may be overridden to prove the proof fails on a broken migration (scripts/mutate-definer-search-path-sql.sh).
set -euo pipefail
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
if [ "$(id -u)" = 0 ]; then
  chmod -R a+rX "$REPO/supabase" "$REPO/scripts" 2>/dev/null || true
  [ -n "${MIG:-}" ] && chmod a+r "$MIG" 2>/dev/null || true
  [ -n "${RB:-}" ] && chmod a+r "$RB" 2>/dev/null || true
  exec runuser -u nobody -- env REPO="$REPO" HOME=/tmp MIG="${MIG:-}" RB="${RB:-}" PGPORT="${PGPORT:-55559}" bash "$REPO/scripts/$(basename "$0")"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
T="$REPO/supabase/tests/definer_search_path"
L="$REPO/supabase/tests/facility_lease_payment_gate"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55559}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$L/00_fixture.sql" >/dev/null
run -d t -q -f "$T/00_fixture.sql" >/dev/null
set +e
run -d t -v mig="${MIG:-$REPO/supabase/migrations/20261212195200_definer_search_path_pg_temp.sql}" \
         -v rb="${RB:-$REPO/supabase/rollbacks/20261212195200_rollback_definer_search_path_pg_temp.sql}" \
         -v lg="$REPO/supabase/migrations/20261212191500_facility_lease_role_gate.sql" \
         -v lp="$REPO/supabase/migrations/20261212191600_facility_lease_payment_payout_seats_only.sql" \
         -f "$T/01_proof.sql" > "$WORK/raw.txt" 2>&1
RC=$?
set -e
grep -E 'PASS|FAIL|ERROR|MATRIX|DIFF|PROOF COMPLETE|search_path:' "$WORK/raw.txt" | sed -E 's/^(psql:[^ ]+ )?NOTICE:  //' | tee "$WORK/out.txt" || true
[ "$RC" = 0 ] || { echo "FAIL: psql exited $RC"; exit 1; }
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
grep -q 'PROOF COMPLETE' "$WORK/out.txt" || { echo "FAIL: proof did not run to the end"; exit 1; }
[ "$(grep -c 'PASS' "$WORK/out.txt")" -ge 60 ] || { echo "FAIL: fewer than 60 PASS lines ($(grep -c PASS "$WORK/out.txt"))"; exit 1; }
echo "ALL PROOFS PASSED ($(grep -c PASS "$WORK/out.txt") checks)"
