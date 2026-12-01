#!/usr/bin/env bash
# Prove 20261201054500_facility_lease_payment_payout_seats_only (and its rollback) on a throwaway PostgreSQL cluster. Nothing touches live.
#   ./scripts/verify-facility-lease-payment-gate-sql.sh     (as root it re-runs itself as `nobody`: PostgreSQL refuses root)
set -euo pipefail
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
if [ "$(id -u)" = 0 ]; then
  chmod -R a+rX "$REPO/supabase" "$REPO/scripts" 2>/dev/null || true
  exec runuser -u nobody -- env REPO="$REPO" HOME=/tmp bash "$REPO/scripts/$(basename "$0")"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
T="$REPO/supabase/tests/facility_lease_payment_gate"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55558}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$T/00_fixture.sql" >/dev/null
# The proof reads the migration and the rollback itself (\i), so what is tested is the committed files.
# MIG / RB may be overridden to prove the proof itself fails on a broken migration (mutation check)
set +e
run -d t -v mig="${MIG:-$REPO/supabase/migrations/20261201054500_facility_lease_payment_payout_seats_only.sql}" \
         -v rb="${RB:-$REPO/supabase/rollbacks/20261201054500_rollback_facility_lease_payment_payout_seats_only.sql}" \
         -f "$T/01_proof.sql" > "$WORK/raw.txt" 2>&1
RC=$?
set -e
grep -E 'PASS|FAIL|ERROR|MATRIX|PROOF COMPLETE' "$WORK/raw.txt" | sed -E 's/^(psql:[^ ]+ )?NOTICE:  //' | tee "$WORK/out.txt" || true
[ "$RC" = 0 ] || { echo "FAIL: psql exited $RC"; exit 1; }
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
grep -q 'PROOF COMPLETE' "$WORK/out.txt" || { echo "FAIL: proof did not run to the end"; exit 1; }
[ "$(grep -c 'PASS' "$WORK/out.txt")" -ge 80 ] || { echo "FAIL: fewer than 80 PASS lines ($(grep -c PASS "$WORK/out.txt"))"; exit 1; }
echo "ALL PROOFS PASSED ($(grep -c PASS "$WORK/out.txt") checks)"
