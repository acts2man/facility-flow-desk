#!/usr/bin/env bash
# Prove staff.payout_deposit_* against a throwaway PostgreSQL cluster. Nothing
# here touches the live database.
#
#   ./scripts/verify-payout-deposit-holder-sql.sh
#
# Order: the 1099 fixture + the real 1099 migration (so get_form_1099_report is
# the function production runs) → this suite's fixture → the deposit-holder
# migration (twice, to prove it re-runs cleanly) → behaviour.
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55439}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/payout_deposit_holder"
F1099="$REPO/supabase/tests/form_1099/01_fixture.sql"
M1099="$REPO/supabase/migrations/20261002194233_vendor_form_1099_type_and_report.sql"
MIGRATION="$REPO/supabase/migrations/20261006204454_staff_payout_deposit_holder.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55439}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "→ 1099 fixture + $(basename "$M1099")"
run -q -f "$F1099" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$M1099" >/dev/null
echo "→ fixture"
run -q -f "$T/01_fixture.sql" >/dev/null
echo "→ $(basename "$MIGRATION") (applied twice)"
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION" >/dev/null
PGOPTIONS="-c client_min_messages=warning" run -q -f "$MIGRATION" >/dev/null
echo "→ behaviour"
run -q -f "$T/02_behaviour.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /passed/p'
