#!/usr/bin/env bash
# Lapse-paused final invoice proof (migration 20261227054100), throwaway PostgreSQL.
# Runs 12 discharge / transfer cases against the LIVE function bodies (live/, md5-checked
# against production 2026-12-26), then again with the migration, and prints both.
# Run as a non-root user, e.g.: runuser -u postgres -- bash scripts/verify-lapse-paused-final-invoice-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"; t="$repo/supabase/tests/lapse_paused_final_invoice"
run() {
  local work; work="$(mktemp -d)"; local port="${PGPORT:-55493}"
  initdb -U postgres -A trust -E UTF8 --locale=C -D "$work/data" >/dev/null
  mkdir -p "$work/s"; pg_ctl -D "$work/data" -o "-k $work/s -p $port -c listen_addresses='' -c timezone=UTC" -l "$work/log" start >/dev/null
  local args=(); for f in "$@"; do args+=(-f "$f"); done
  psql -h "$work/s" -p "$port" -U postgres -X -q -v ON_ERROR_STOP=1 "${args[@]}" || { pg_ctl -D "$work/data" stop -m immediate >/dev/null; rm -rf "$work"; return 1; }
  pg_ctl -D "$work/data" stop -m immediate >/dev/null; rm -rf "$work"
}
base=("$t/fixture.sql" "$t/live/gdfi_live.sql" "$t/live/discharge_live.sql" "$t/live/transfer_live.sql")
echo "== BEFORE (live functions) =="; run "${base[@]}" "$t/scenarios.sql"
echo "== AFTER (with migration) ==";  run "${base[@]}" "$repo/supabase/migrations/20261227054100_lapse_paused_final_invoice.sql" "$t/scenarios.sql"
echo "== Unchanged cases (1, 6, 8, 9, 11): full invoice + line rows, before vs after, invoice numbers removed =="
b="$(run "${base[@]}" "$t/scenarios.sql" "$t/dump.sql" | sed -n '/first_name/,$p' | sed -E 's/LLC-A-INV-2026-[0-9]+//')"
a="$(run "${base[@]}" "$repo/supabase/migrations/20261227054100_lapse_paused_final_invoice.sql" "$t/scenarios.sql" "$t/dump.sql" | sed -n '/first_name/,$p' | sed -E 's/LLC-A-INV-2026-[0-9]+//')"
if [ "$a" = "$b" ]; then echo "IDENTICAL"; else echo "DIFFERENT"; diff <(echo "$b") <(echo "$a"); exit 1; fi
