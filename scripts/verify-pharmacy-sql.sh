#!/usr/bin/env bash
# Prove 20261209044500_resident_pharmacy.sql against a throwaway PostgreSQL cluster, as real roles (anon / authenticated).
# Nothing here touches live. The proof is a single DO block that ends in RAISE EXCEPTION, so it rolls itself back; a second
# run applies the migration for real on the scratch cluster (twice, to prove it re-runs cleanly) and re-checks the catalogue.
#
#   ./scripts/verify-pharmacy-sql.sh
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55447}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/pharmacy"
MIGRATION="$(ls "$REPO"/supabase/migrations/*_resident_pharmacy.sql)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55447}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "→ fixture"
run -q -f "$T/00_local_fixture.sql" >/dev/null

echo "→ rolled-back proof (migration embedded; every check as a real role)"
bash "$T/assemble.sh" > "$WORK/proof.sql"
OUT="$(run -q -f "$WORK/proof.sql" 2>&1 || true)"
echo "$OUT" | grep -E "^(PASS|FAIL|SKIP)" || { echo "$OUT"; exit 1; }
echo "$OUT" | grep -o "PHARMACY PROOF (always rolled back).*" | head -1 || { echo "$OUT"; exit 1; }
echo "$OUT" | grep -q "PHARMACY PROOF (always rolled back)" || { echo "$OUT"; exit 1; }
if echo "$OUT" | grep -q "^FAIL"; then echo "pharmacy proof: FAILED"; exit 1; fi
if echo "$OUT" | grep -q "^SKIP"; then echo "pharmacy proof: a check was SKIPPED (the fixture should supply every seat)"; exit 1; fi

echo "→ applied for real on the scratch cluster, twice (idempotent), then nothing left open"
run -q -f "$MIGRATION" >/dev/null
run -q -f "$MIGRATION" >/dev/null
run -tA -c "select 'pharmacy rows after two applies: ' || count(*) from public.pharmacy" 
run -tA -c "select count(*) from public.pharmacy" | grep -qx 5 || { echo "seed not idempotent"; exit 1; }
run -tA -c "select has_table_privilege('anon','public.pharmacy','select')" | grep -qx f || { echo "anon can select"; exit 1; }
echo "pharmacy proof: ALL PASSED"
