#!/usr/bin/env bash
# Prove the notes INSERT stamp (20261212115000_notes_insert_stamp.sql) on a throwaway PostgreSQL cluster. Nothing here touches the live database.
# The same checks run once BEFORE the migration (negative control: the holes are open and the proof notices) and once AFTER, then the rollback file is
# applied and the checks run a third time (they must fail the same way as before the migration).
#
#   bash scripts/verify-notes-insert-stamp-sql.sh
set -euo pipefail
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55461}" bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/notes_insert_stamp"
MIG="$(ls "$REPO"/supabase/migrations/*_notes_insert_stamp.sql | head -1)"
ROLLBACK="$(ls "$REPO"/supabase/rollbacks/*_rollback_notes_insert_stamp.sql | head -1)"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55461}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres "$@"; }
run -q -v ON_ERROR_STOP=1 -f "$T/00_local_fixture.sql" >/dev/null
checks() { run -q -f "$T/01_local_checks.sql" 2>"$WORK/stderr.txt"; }
echo "=== BEFORE the migration (negative control: expect failures) ==="
checks > "$WORK/before.txt"; grep '^TOTAL=' "$WORK/before.txt"
grep -q 'FAIL=0$' <(grep '^TOTAL=' "$WORK/before.txt") && { echo "NEGATIVE CONTROL FAILED: the checks pass without the migration"; exit 1; }
echo "=== AFTER the migration ==="
run -q -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null
checks > "$WORK/after.txt"; cat "$WORK/after.txt"
grep -q '^TOTAL=' "$WORK/after.txt" || { echo "HARNESS FAILED (no TOTAL line)"; exit 2; }
grep -qE 'FAIL=0$' <(grep '^TOTAL=' "$WORK/after.txt") || { echo "PROOF FAILED"; exit 1; }
echo "=== applying the migration a second time (must be idempotent) ==="
run -q -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null
checks > "$WORK/again.txt"; grep -qE 'FAIL=0$' <(grep '^TOTAL=' "$WORK/again.txt") || { echo "SECOND APPLY FAILED"; exit 1; }
grep '^TOTAL=' "$WORK/again.txt"
echo "=== ROLLBACK file, then the checks again (must fail like before) ==="
run -q -v ON_ERROR_STOP=1 -f "$ROLLBACK" >/dev/null
checks > "$WORK/rolled.txt"; grep '^TOTAL=' "$WORK/rolled.txt"
[ "$(grep -c ' | PASS$' "$WORK/rolled.txt")" = "$(grep -c ' | PASS$' "$WORK/before.txt")" ] || { echo "ROLLBACK DID NOT RESTORE THE OLD BEHAVIOUR"; exit 1; }
echo "ALL PASS"
