#!/usr/bin/env bash
# Prove the notes direct-UPDATE lock (20261212060500_notes_close_direct_update.sql) on a throwaway PostgreSQL cluster.
# Nothing here touches the live database. The same DO block that ran on live (supabase/tests/notes_close_direct_update/01_live_dry_run.sql.in)
# runs here against a fixture that reproduces live's pre-migration state, once BEFORE the migration (negative control: the holes are open
# and the proof notices) and once AFTER. Section H (approval-task sync) needs live-only tables and runs on live only.
#
#   bash scripts/verify-notes-close-direct-update-sql.sh
set -euo pipefail
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55451}" bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/notes_close_direct_update"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55451}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres "$@"; }
run -q -v ON_ERROR_STOP=1 -f "$T/00_local_fixture.sql" >/dev/null
SECS="${SECTIONS:-ABCDEFGIM}"
for mode in false true; do
  S="$SECS"; [ "$mode" = "false" ] && S="${SECS//M/}"   # metadata checks only make sense once the migration is applied
  echo "=== apply_migration=$mode sections=$S ==="
  bash "$T/assemble.sh" "$mode" "$S" > "$WORK/batch.sql"
  # the batch always ends in RAISE EXCEPTION; its text is the report
  run -q -f "$WORK/batch.sql" 2>&1 | sed -e 's/^psql:[^ ]* ERROR:  //' > "$WORK/out.txt" || true
  if [ "$mode" = "true" ]; then cat "$WORK/out.txt"; else grep -E '^(APPLY|TOTAL|--- seats)' "$WORK/out.txt" || head -20 "$WORK/out.txt"; fi
  if [ "$mode" = "true" ]; then
    grep -q '^TOTAL=' "$WORK/out.txt" || { echo "HARNESS FAILED (no TOTAL line)"; exit 2; }
    grep -qE 'FAIL=0$' <(grep '^TOTAL=' "$WORK/out.txt") || { echo "PROOF FAILED"; exit 1; }
    ! grep -q HARNESS_ERR "$WORK/out.txt" || { echo "HARNESS_ERR in probes"; exit 2; }
  fi
done
echo "ALL PASS"
