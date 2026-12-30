#!/usr/bin/env bash
# Run the W-9 link and My Profile migrations and the My Profile proof against a throwaway
# PostgreSQL cluster. Nothing here touches the live database.
#
#   bash scripts/verify-my-profile-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55438}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -E UTF8 --locale=C.UTF-8 -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
cd "$REPO"
echo "→ fixture";   run -q -f supabase/tests/tax_info_links/01_fixture.sql >/dev/null
echo "→ migration"; run -q -f supabase/migrations/20261231124500_tax_info_request_links.sql >/dev/null
echo "→ fixture 2";  run -q -f supabase/tests/my_profile/00_fixture.sql >/dev/null
echo "→ my profile"; run -q -f supabase/migrations/20261231131500_my_profile_contact_tax.sql >/dev/null
echo "→ re-apply";  run -q -f supabase/migrations/20261231131500_my_profile_contact_tax.sql >/dev/null
echo "→ behaviour"; run -q -f supabase/tests/my_profile/01_behaviour.sql 2>&1 | sed -n 's/.*NOTICE:  //p;/ALL PASS/p;/ERROR/p'
echo "→ fixture 3"; run -q -f supabase/tests/my_profile/02_fixture_part2.sql >/dev/null
echo "→ part 2";    run -q -f supabase/migrations/20261231162000_my_profile_start_days_off_unavailability_trainings.sql >/dev/null
echo "→ re-apply";  run -q -f supabase/migrations/20261231162000_my_profile_start_days_off_unavailability_trainings.sql >/dev/null
echo "→ behaviour 2"; run -q -f supabase/tests/my_profile/03_behaviour_part2.sql 2>&1 | sed -n 's/.*NOTICE:  //p;/ALL PASS/p;/ERROR/p'
