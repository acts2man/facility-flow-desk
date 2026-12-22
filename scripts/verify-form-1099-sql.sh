#!/usr/bin/env bash
# Prove vendor.form_1099_type + get_form_1099_report() against a throwaway PostgreSQL
# cluster. Nothing here touches the live database.
#
#   ./scripts/verify-form-1099-sql.sh
#
# Order: fixture (table shapes + seed payees and payments) → the migration (twice, to
# prove it re-runs cleanly) → behaviour.
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55438}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/form_1099"
MIGRATION="$REPO/supabase/migrations/20261002194233_vendor_form_1099_type_and_report.sql"
# Phase 5 of the transportation build moves the report body into
# form_1099_report_rows(); the behaviour below must still pass unchanged.
PHASE5="$REPO/supabase/migrations/20261021035127_transportation_phase5_1099_tracking.sql"
BEFORE_LOAN="$REPO/supabase/migrations/20261222111700_form_1099_amount_before_loan.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55438}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "→ fixture"
run -q -f "$T/01_fixture.sql" >/dev/null
echo "→ $(basename "$MIGRATION") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION" >/dev/null
echo "→ $(basename "$PHASE5") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PHASE5" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PHASE5" >/dev/null
echo "→ $(basename "$BEFORE_LOAN") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$BEFORE_LOAN" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$BEFORE_LOAN" >/dev/null
echo "→ behaviour"
run -q -f "$T/02_behaviour.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /passed/p'
