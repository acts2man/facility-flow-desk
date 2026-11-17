#!/usr/bin/env bash
# Prove apply_vendor_rules (debit-only, business LLCs not split) on a throwaway cluster.
#   ./scripts/verify-vendor-rules-debit-census-sql.sh
set -euo pipefail
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55444}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/vendor_rules_debit_census"
M="$REPO/supabase/migrations"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55444}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
run -q -f "$T/01_fixture.sql" >/dev/null
# the census functions + the previous apply_vendor_rules, then the change under test (twice)
PGOPTIONS="-c client_min_messages=warning" run -q -f "$M/20260911202110_split_expenses_by_census.sql" >/dev/null
for i in 1 2; do PGOPTIONS="-c client_min_messages=warning" run -q -f "$M/20261111010500_apply_vendor_rules_debit_only_business_llcs.sql" >/dev/null; done
run -q -f "$T/02_behaviour.sql" 2>&1 | sed -n 's/^psql:.*NOTICE:  //p; /FAIL/p'
