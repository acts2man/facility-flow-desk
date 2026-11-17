#!/usr/bin/env bash
# Prove the transportation rides Phase 1 schema, pricing, LLC and write-in vendor trigger against a throwaway PostgreSQL cluster.
# Nothing here touches the live database.
#
#   ./scripts/verify-transportation-rides-sql.sh
#
# Order: fixture (table shapes + rows) → the migration (twice, to prove
# it re-runs cleanly) → behaviour.
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55443}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/transportation_rides"
MIGRATION="$REPO/supabase/migrations/20261013171758_transportation_rides_phase1.sql"
DENTIST="$REPO/supabase/migrations/20261013193728_resident_dentist_and_pcp_address.sql"
PHASE3="$REPO/supabase/migrations/20261013194221_transportation_rides_phase3_pni_sync.sql"
PRICELOCK="$REPO/supabase/migrations/20261021035123_transport_paid_ride_price_lock.sql"
PHASE4="$REPO/supabase/migrations/20261021035125_transportation_payouts_phase4.sql"
PHASE5="$REPO/supabase/migrations/20261021035127_transportation_phase5_1099_tracking.sql"
PAYINGLLC="$REPO/supabase/migrations/20261117002022_transport_payout_paying_llc_override.sql"
PAYOUTHISTORY="$REPO/supabase/migrations/20261117190500_transport_payout_history.sql"
REPORT1099="$REPO/supabase/migrations/20261002194233_vendor_form_1099_type_and_report.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55443}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "→ fixture"
run -q -f "$T/01_fixture.sql" >/dev/null
echo "→ $(basename "$REPORT1099") (live 1099 report, which Phase 5 builds on)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$REPORT1099" >/dev/null
echo "→ $(basename "$MIGRATION") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION" >/dev/null
echo "→ $(basename "$DENTIST") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$DENTIST" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$DENTIST" >/dev/null
echo "→ $(basename "$PHASE3") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PHASE3" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PHASE3" >/dev/null
echo "→ $(basename "$PRICELOCK") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PRICELOCK" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PRICELOCK" >/dev/null
echo "→ $(basename "$PHASE4") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PHASE4" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PHASE4" >/dev/null
echo "→ $(basename "$PHASE5") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PHASE5" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PHASE5" >/dev/null
echo "→ $(basename "$PAYINGLLC") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PAYINGLLC" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PAYINGLLC" >/dev/null
echo "→ $(basename "$PAYOUTHISTORY") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PAYOUTHISTORY" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$PAYOUTHISTORY" >/dev/null
echo "→ behaviour"
run -q -f "$T/02_behaviour.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /passed/p; /ERROR/p'
run -q -f "$T/03_phase3_pni_sync.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /passed/p; /ERROR/p'
run -q -f "$T/03b_paid_ride_price_lock.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /passed/p; /ERROR/p'
run -q -f "$T/04_phase4_payouts.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /passed/p; /ERROR/p'
run -q -f "$T/05_phase5_1099.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /passed/p; /ERROR/p'
run -q -f "$T/06_payout_protections.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /passed/p; /ERROR/p'
run -q -f "$T/07_review3_charge_link_restore_future.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /PASS\|FAIL/p; /passed/p; /ERROR/p'
run -q -f "$T/08_review4_voided_charge_undated.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /PASS\|FAIL/p; /passed/p; /ERROR/p'
run -q -f "$T/09_review5_no_rebill_undated_check.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /PASS\|FAIL/p; /passed/p; /ERROR/p'
run -q -f "$T/10_review6_no_hard_delete_cleared_void_locked_fields.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /PASS\|FAIL/p; /passed/p; /ERROR/p'
run -q -f "$T/11_paying_llc_override.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /PASS\|FAIL/p; /passed/p; /ERROR/p'
run -q -f "$T/12_payout_history.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /PASS\|FAIL/p; /passed/p; /ERROR/p'
