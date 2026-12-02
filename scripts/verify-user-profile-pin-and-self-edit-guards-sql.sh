#!/usr/bin/env bash
# Prove 20261202093000_user_profile_pin_and_self_edit_guards (and its rollback) on a throwaway PostgreSQL cluster. Nothing touches live.
#   ./scripts/verify-user-profile-pin-and-self-edit-guards-sql.sh     (as root it re-runs itself as `nobody`: PostgreSQL refuses root)
set -euo pipefail
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
if [ "$(id -u)" = 0 ]; then
  chmod -R a+rX "$REPO/supabase" "$REPO/scripts" 2>/dev/null || true
  exec runuser -u nobody -- env REPO="$REPO" HOME=/tmp bash "$REPO/scripts/$(basename "$0")"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
T="$REPO/supabase/tests/user_profile_pin_and_self_edit_guards"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55557}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
M="$REPO/supabase/migrations"
# The fixture loads the REAL guard files in LIVE ORDER; the third one (mfa_required default true) replaces the account-field guard with the version live runs now.
run -d t -q -v mig_roleemail="$M/20261009021721_guard_role_and_email_edits.sql" -v mig_account="$M/20261009030049_guard_user_account_fields.sql" -v mig_mfa="$M/20261124013238_mfa_required_default_true.sql" -f "$T/00_fixture.sql" >/dev/null
# The proof reads the migration and the rollback itself (\i), so what is tested is the committed files.
run -d t -v mig="$M/20261202093000_user_profile_pin_and_self_edit_guards.sql" -v rb="$REPO/supabase/rollbacks/20261202093000_rollback_user_profile_pin_and_self_edit_guards.sql" -f "$T/01_proof.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
[ "$(grep -c PASS "$WORK/out.txt")" -ge 105 ] || { echo "FAIL: fewer than 105 PASS lines ($(grep -c PASS "$WORK/out.txt"))"; exit 1; }
echo "ALL PROOFS PASSED ($(grep -c PASS "$WORK/out.txt") checks)"
