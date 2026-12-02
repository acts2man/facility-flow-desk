#!/usr/bin/env bash
# Prove 20261203130000_facility_lease_role_gate (and its rollback) on a throwaway PostgreSQL cluster. Nothing touches live.
#   ./scripts/verify-facility-lease-role-gate-sql.sh     (as root it re-runs itself as `nobody`: PostgreSQL refuses root)
# Then it proves the PROOF has teeth: seven deliberately broken copies of the migration (built from the committed file at run time, so they
# cannot go stale) must each make the proof fail. MIG / RB may be set to prove a different file; MUTATIONS=0 skips the broken-copy runs.
set -euo pipefail
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
if [ "$(id -u)" = 0 ]; then
  chmod -R a+rX "$REPO/supabase" "$REPO/scripts" 2>/dev/null || true
  exec runuser -u nobody -- env REPO="$REPO" HOME=/tmp bash "$REPO/scripts/$(basename "$0")"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
T="$REPO/supabase/tests/facility_lease_role_gate"
MIGF="${MIG:-$REPO/supabase/migrations/20261203130000_facility_lease_role_gate.sql}"
RBF="${RB:-$REPO/supabase/rollbacks/20261203130000_rollback_facility_lease_role_gate.sql}"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55559}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

# proof <migration-file> <label>  -> fresh database, fixture, proof. Output in $WORK/out.txt, exit status 0 only if it ran to the end clean.
proof() {
  local mig="$1" db="$2"
  createdb -h "$WORK/run" -p "$PORT" -U postgres "$db"
  run -d "$db" -q -f "$T/00_fixture.sql" >/dev/null
  set +e
  run -d "$db" -v mig="$mig" -v rb="$RBF" -f "$T/01_proof.sql" > "$WORK/raw_$db.txt" 2>&1
  local rc=$?
  set -e
  grep -E 'PASS|FAIL|ERROR|MATRIX|PROOF COMPLETE' "$WORK/raw_$db.txt" | sed -E 's/^(psql:[^ ]+ )?NOTICE:  //' > "$WORK/out_$db.txt" || true
  [ "$rc" = 0 ] && ! grep -qE 'FAIL|ERROR' "$WORK/out_$db.txt" && grep -q 'PROOF COMPLETE' "$WORK/out_$db.txt"
}

if proof "$MIGF" t; then :; else cat "$WORK/out_t.txt"; echo "FAIL: the proof did not pass on $MIGF"; exit 1; fi
cat "$WORK/out_t.txt"
N=$(grep -c PASS "$WORK/out_t.txt")
[ "$N" -ge 120 ] || { echo "FAIL: fewer than 120 PASS lines ($N)"; exit 1; }
echo "REAL MIGRATION: PROOF PASSED ($N checks)"

[ "${MUTATIONS:-1}" = 1 ] || { echo "ALL PROOFS PASSED ($N checks; broken-copy runs skipped)"; exit 0; }

# --- deliberately broken copies: each must be REJECTED by the proof ----------------------------------------------------------
mutate() {   # mutate <name> <perl -0pe expression>
  local name="$1" expr="$2" f="$WORK/mut_$1.sql"
  perl -0pe "$expr" "$MIGF" > "$f"
  cmp -s "$MIGF" "$f" && { echo "FAIL: mutation $name changed nothing (the proof of the proof is void)"; exit 1; }
  if proof "$f" "m_$name"; then
    echo "FAIL: broken copy '$name' PASSED the proof - the proof does not catch it"; exit 1
  fi
  echo "REJECTED broken copy '$name': $(grep -m1 -E 'FAIL|ERROR' "$WORK/out_m_$name.txt" | cut -c1-170)"
}
mutate read_open        's/using \(\(select public\.can_read_facility_lease\(\)\)\)/using (true)/'
mutate acct_can_write   's/select public\.can_run_payout\(\)\n/select (public.can_run_payout() or public._has_functional_role(array[\x27accounting_manager\x27]))\n/'
mutate no_active_check  's/(and exists \(\s+select 1 from public\.user_profile up\s+where up\.id = auth\.uid\(\)) and coalesce\(up\.is_active, false\)/$1/; s/(where up\.id = auth\.uid\(\))\n\s+and coalesce\(up\.is_active, false\)\n(\s+and public\.normalize_role)/$1\n$2/'
mutate additional_roles_read 's/and public\.normalize_role\(fa\.assigned_role\) in \(\x27accounting_manager\x27, \x27resident_services_coordinator\x27\)/and public._has_functional_role(array[\x27accounting_manager\x27,\x27resident_services_coordinator\x27])/'
mutate anon_can_call    's/revoke all on function public\.can_read_facility_lease\(\)\s+from public, anon;//'
# These two are built to slip past the migration's own self-check, so it is the PROOF (not the self-check) that has to reject them.
mutate read_open_masked 's/using \(\(select public\.can_read_facility_lease\(\)\)\)/using ((select public.can_read_facility_lease()) or 1 = 1)/'
mutate anon_regrant     's/\z/\ngrant execute on function public.can_read_facility_lease() to anon;\n/'
echo "ALL PROOFS PASSED ($N checks; 7 of 7 broken copies rejected)"
