#!/usr/bin/env bash
# Prove 20261209161500_maintenance_proof_photos on a THROWAWAY PostgreSQL cluster. Nothing here touches the live database.
#   bash scripts/verify-maintenance-proof-sql.sh
# Order: fixture -> the REAL functions cut out of their migrations -> baseline probes (what live does today) -> migration (twice) ->
# the same probes with the switch OFF (must equal the baseline) -> checks (one transaction, ROLLBACK) -> rollback file -> probes again
# (must equal the baseline, and every new object must be gone) -> migration again -> checks again.
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/maintenance_proof"
M="$REPO/supabase/migrations"
MIG="${MIGRATION_FILE:-$M/20261209161500_maintenance_proof_photos.sql}"
RB="$REPO/supabase/rollbacks/20261209161500_rollback_maintenance_proof_photos.sql"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55451}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
if [ "$(id -u)" = 0 ]; then chown postgres "$WORK"; PGRUN="runuser -u postgres --"; else PGRUN=""; fi
$PGRUN initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"; [ -n "$PGRUN" ] && chown postgres "$WORK/run"
$PGRUN pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
fail=0

echo "→ fixture"; run -q -f "$T/01_fixture.sql" >/dev/null
echo "→ the real functions, cut from their migrations"
for spec in \
  "20261109171449_effective_actor_identity_mapping.sql effective_actor_uuid" \
  "20261203040000_overseer_portal_core.sql overseer__role" "20261203040000_overseer_portal_core.sql overseer__is_leadership" \
  "20261203040000_overseer_portal_core.sql overseer__is_member" "20261203040000_overseer_portal_core.sql overseer__photo_ok" \
  "20261203040000_overseer_portal_core.sql overseer__setting" "20261203040000_overseer_portal_core.sql overseer_can_upload_photo" \
  "20261203040000_overseer_portal_core.sql overseer_can_read_photo" "20261203040000_overseer_portal_core.sql task_walkthrough_item_guard" \
  "20261203040000_overseer_portal_core.sql maintenance_close" "20261203155500_overseer_lock_fail_closed.sql overseer_lock_applies" \
  "20261203120100_overseer_portal_storage_locks.sql overseer_visible_doc_types" "20261203120100_overseer_portal_storage_locks.sql overseer_url_decode" \
  "20261203120100_overseer_portal_storage_locks.sql overseer_can_read_object" "20261203120100_overseer_portal_storage_locks.sql overseer_can_add_object" \
  "20261203120100_overseer_portal_storage_locks.sql overseer_can_change_object"; do
  set -- $spec
  python3 -I "$T/extract_fn.py" "$M/$1" "$2" | run -q -f - >/dev/null || { echo "could not load $2 from $1" >&2; exit 2; }
done
run -q -f "$T/01b_policies_and_helpers.sql" >/dev/null
run -q -f "$T/02_seed.sql" >/dev/null
run -q -f "$T/03_probes.sql" >/dev/null
probes() { run -qAt -c "begin; select probe from public.proof_probes(); rollback;"; }

echo "→ baseline probes (what live does today, before the migration)"
probes > "$WORK/before.txt"; cat "$WORK/before.txt"
echo "→ migration"; run -q -f "$MIG" >/dev/null 2>"$WORK/m1.err" || { cat "$WORK/m1.err" >&2; exit 1; }
echo "→ the same migration a second time (must be a clean re-run)"; run -q -f "$MIG" >/dev/null 2>"$WORK/m2.err" || { cat "$WORK/m2.err" >&2; echo "re-run failed" >&2; exit 1; }
echo "→ probes with the switch OFF (must equal the baseline)"
probes > "$WORK/off.txt"
if diff -u "$WORK/before.txt" "$WORK/off.txt"; then echo "PASS  switch OFF: every probe identical to today ($(wc -l < "$WORK/off.txt") probes)"; else echo "FAIL  switch OFF differs from baseline"; fail=1; fi
echo "→ checks"
run -q -f "$T/04_checks.sql" | tee "$WORK/checks1.txt" | grep -v '^$' | grep -v 'rows)' || true
grep -q '^ *PASS' "$WORK/checks1.txt" || fail=1
if grep -q '^ *FAIL' "$WORK/checks1.txt"; then fail=1; fi

echo "→ rollback file"; run -q -f "$RB" >/dev/null 2>"$WORK/rb.err" || { cat "$WORK/rb.err" >&2; exit 1; }
left="$(run -qAt -c "select count(*) from pg_proc where proname like 'maintenance\_proof%' escape '\\'") $(run -qAt -c "select count(*) from pg_class where relname like 'maintenance_proof%'") $(run -qAt -c "select count(*) from public.overseer_portal_settings where key='maintenance_proof_enabled'")"
if [ "$left" = "0 0 0" ]; then echo "PASS  rollback leaves no function, table or switch row"; else echo "FAIL  rollback left objects: $left"; fail=1; fi
probes > "$WORK/after_rb.txt"
if diff -u "$WORK/before.txt" "$WORK/after_rb.txt"; then echo "PASS  after rollback every probe equals the baseline"; else echo "FAIL  rollback does not restore the baseline"; fail=1; fi
echo "→ migration again after the rollback, checks again"
run -q -f "$MIG" >/dev/null
run -q -f "$T/04_checks.sql" > "$WORK/checks2.txt"
if grep -q '^ *FAIL' "$WORK/checks2.txt"; then echo "FAIL  second run of the checks"; grep '^ *FAIL' "$WORK/checks2.txt"; fail=1; else echo "PASS  second run: $(grep -c '^ *PASS' "$WORK/checks2.txt") checks pass"; fi
[ "$fail" = 0 ] && echo "ALL GOOD" || { echo "FAILURES"; exit 1; }
