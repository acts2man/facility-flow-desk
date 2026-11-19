#!/usr/bin/env bash
# Prove the service-commitment migrations against a throwaway PostgreSQL
# cluster. Nothing here touches live.
#
#   ./scripts/verify-service-commitment-sql.sh
#
# Order: fixture -> record-only migration (applied TWICE, must re-run cleanly
# and must not disturb existing rows) -> record-only proof -> gate migration
# (TWICE) -> gate proof. Each proof ends in RAISE EXCEPTION on purpose; its
# text is the report.
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55461}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/service_commitment"
REC="${REC_FILE:-$REPO/supabase/migrations/20261119051500_record_service_commitment_objects.sql}"
GATE="${GATE_FILE:-$REPO/supabase/migrations/20261119052500_service_commitment_status_gate.sql}"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55461}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres "$@"; }

# Run a proof file and FAIL THE SCRIPT if it reports any FAIL line or if psql
# exits for a reason other than the deliberate RAISE EXCEPTION.
#
# Each proof ends in `raise exception` on purpose, so psql always exits 3. The
# earlier version of this script swallowed that with `set +e` and a pipe into
# sed, which made the exit status sed's — so the CI step passed no matter what
# the assertions said. Verified by reverting the fix: the suite reported
# 3 FAIL and the script still exited 0. Never pipe a proof without checking
# PIPESTATUS, and never trust the report text alone.
report() {
  local file="$1" range="$2" out rc
  out="$(psql -h "$WORK/run" -p "$PORT" -U postgres -f "$file" 2>&1)"; rc=$?
  printf '%s\n' "$out" | sed -n "$range"
  if printf '%s\n' "$out" | grep -q '^FAIL'; then
    echo "FAIL: $(basename "$file") reported at least one failing assertion." >&2
    exit 1
  fi
  if ! printf '%s\n' "$out" | grep -q '^==== .* PASS, 0 FAIL ====$'; then
    echo "FAIL: $(basename "$file") produced no clean summary line (psql exit $rc). Full output:" >&2
    printf '%s\n' "$out" >&2
    exit 1
  fi
}

echo "→ fixture"
run -q -v ON_ERROR_STOP=1 -f "$T/00_local_fixture.sql" >/dev/null

echo "→ record-only migration, applied twice (must re-run cleanly)"
run -q -v ON_ERROR_STOP=1 -f "$REC" >/dev/null
# Seed a row BETWEEN the two applies: the second apply must leave it untouched,
# which is the live-safety property that matters (184 real rows).
run -q -v ON_ERROR_STOP=1 -c "insert into public.service_day_shortfall (person_name, service_date, day_fraction) values ('Proof Person','2026-03-02',1.0);" >/dev/null
run -q -v ON_ERROR_STOP=1 -f "$REC" >/dev/null
surviving="$(run -tA -c "select count(*) from public.service_day_shortfall;" | tr -d '[:space:]')"
echo "   rows surviving the second apply: $surviving (must be 1)"
if [ "$surviving" != "1" ]; then
  echo "FAIL: the second apply did not preserve the seeded row." >&2
  exit 1
fi

echo
echo "→ record-only proof"
report "$T/01_record_only_rollback_test.sql" '/==== record-only/,/====$/p'

# The gate migration is OPTIONAL only because this script ships in the
# record-only commit, which may land on main by itself. But a SILENTLY skipped
# proof is how a green build hides a missing test: if the file is absent the
# skip must be loud, and if the caller named one explicitly it must exist.
if [ -n "${GATE_FILE:-}" ] && [ ! -r "$GATE" ]; then
  echo "FAIL: GATE_FILE was set to '$GATE' but that file is not readable." >&2
  exit 1
fi
if [ ! -r "$GATE" ]; then
  echo
  echo "########################################################################"
  echo "# SKIPPED: the gate migration is not on this branch, so the gate proof #"
  echo "# did not run. Only the record-only proof above was executed.          #"
  echo "#   expected: $GATE"
  echo "########################################################################"
fi
if [ -r "$GATE" ]; then
  echo
  echo "→ gate migration, applied twice (must re-run cleanly)"
  run -q -v ON_ERROR_STOP=1 -f "$GATE" >/dev/null
  run -q -v ON_ERROR_STOP=1 -f "$GATE" >/dev/null
  echo
  echo "→ gate proof"
  report "$T/02_gate_rollback_test.sql" '/==== gate/,/====$/p'
fi

echo
if [ -r "$GATE" ]; then
  echo "ALL PROOFS PASSED (record-only + gate)"
else
  echo "RECORD-ONLY PROOF PASSED; GATE PROOF SKIPPED (see the banner above)"
fi
