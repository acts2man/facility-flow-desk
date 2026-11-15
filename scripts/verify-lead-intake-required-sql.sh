#!/usr/bin/env bash
# Prove 20261115230000_lead_intake_required.sql against a throwaway PostgreSQL
# cluster (required Source/Payer on INSERT, fee rules, payer_not_known, one
# audit row per save, existing rows untouched). Nothing here touches live.
#
#   ./scripts/verify-lead-intake-required-sql.sh
#
# Order: fixture → snapshot → the migration (twice, to prove it re-runs
# cleanly; the snapshot is taken before the FIRST run) → behaviour.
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
T="$REPO/supabase/tests/lead_intake_required"
MIGRATION="$REPO/supabase/migrations/20261115230000_lead_intake_required.sql"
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
run -q -f "$T/00_local_fixture.sql" >/dev/null

# One session: snapshot (temp tables), the migration twice, then behaviour.
echo "→ snapshot + $(basename "$MIGRATION") (applied twice) + behaviour"
OUT="$(cat "$T/01_before.sql" "$MIGRATION" "$MIGRATION" "$T/02_rollback_test.sql" \
  | PGOPTIONS="-c client_min_messages=notice" run -q 2>&1)" || { echo "$OUT"; exit 1; }
NOTES="$(echo "$OUT" | sed -n 's/^psql:.*NOTICE:  //p; s/^NOTICE:  //p' | grep -E "^(PASS|FAIL)" || true)"
echo "$NOTES"
if echo "$NOTES" | grep -q "^FAIL"; then exit 1; fi
N="$(echo "$NOTES" | grep -c "^PASS" || true)"
echo "lead intake required: $N checks passed"
