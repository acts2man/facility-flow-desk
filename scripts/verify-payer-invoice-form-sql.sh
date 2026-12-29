#!/usr/bin/env bash
# Hospital pause + payer invoice form proof (migration 20261230020600), throwaway PostgreSQL.
#   1. the function bodies in live/ match production (md5 read 2026-12-29)
#   2. every MasterCare / other-payer bill is identical before and after the migration (applied twice), and after rollback
#   3. the hospital-pause cases match hand-worked totals and every form adds up to its invoice
# Run as a non-root user, e.g.: runuser -u postgres -- bash scripts/verify-payer-invoice-form-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"; t="$repo/supabase/tests/payer_invoice_form"
m="$repo/supabase/migrations/20261230020600_hospital_pause_and_payer_invoice_form.sql"
r="$repo/supabase/rollbacks/20261230020600_rollback_hospital_pause_and_payer_invoice_form.sql"
run() {
  local work; work="$(mktemp -d)"; local port="${PGPORT:-55497}"; local rc=0
  initdb -U postgres -A trust -E UTF8 --locale=C -D "$work/data" >/dev/null
  mkdir -p "$work/s"; pg_ctl -D "$work/data" -o "-k $work/s -p $port -c listen_addresses='' -c timezone=UTC" -l "$work/log" start >/dev/null
  local args=(); for f in "$@"; do args+=(-f "$f"); done
  PGOPTIONS='-c client_min_messages=notice' psql -h "$work/s" -p "$port" -U postgres -X -q -v ON_ERROR_STOP=1 "${args[@]}" || rc=1
  pg_ctl -D "$work/data" stop -m immediate >/dev/null; rm -rf "$work"; return $rc
}
base=("$t/fixture.sql" "$t/live/functions_live.sql" "$t/00_md5.sql")
before="$(run "${base[@]}" "$t/01_mastercare_unchanged.sql" 2>/dev/null)"
after="$(run "${base[@]}" "$m" "$m" "$t/01_mastercare_unchanged.sql" 2>/dev/null)"
back="$(run "${base[@]}" "$m" "$r" "$t/00_md5.sql" "$t/01_mastercare_unchanged.sql" 2>/dev/null)"
[ "$(wc -l <<<"$before")" -gt 50 ] || { echo "too few comparison lines"; exit 1; }
diff <(echo "$before") <(echo "$after") && echo "IDENTICAL: other payers, before vs after ($(wc -l <<<"$before") lines)"
diff <(sort -u <<<"$before") <(sort -u <<<"$back") && echo "IDENTICAL: after rollback"
run "${base[@]}" "$m" "$t/02_avfs_cases.sql"
