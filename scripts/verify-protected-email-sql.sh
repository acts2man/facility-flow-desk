#!/usr/bin/env bash
# Prove the protected email log and limit warning (migration *_protected_email_send_log_and_limit_warning.sql) on a THROWAWAY
# PostgreSQL cluster, on top of the REAL phone-notice queue migration. Nothing touches the live database.
#   ./scripts/verify-protected-email-sql.sh
# PostgreSQL refuses to run as root; as root this re-runs itself as `nobody`.
set -euo pipefail
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
if [ "$(id -u)" = 0 ]; then exec su -s /bin/bash nobody -c "REPO='$REPO' bash '$REPO/scripts/verify-protected-email-sql.sh'"; fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
T="$REPO/supabase/tests/protected_email_limit"; M="$REPO/supabase/migrations"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55571}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -w -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
RUN=(psql -h "$WORK/run" -p "$PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -X -q)
"${RUN[@]}" -f "$T/00_fixture.sql" -f "$M"/*_task_push_queue.sql -f "$M"/*_protected_email_send_log_and_limit_warning.sql -f "$T/10_checks.sql" >/dev/null
"${RUN[@]}" -At -c "select case when pass then 'PASS' else 'FAIL' end || ' | ' || name || case when pass then '' else '   <<< ' || coalesce(detail, '') end from t.out order by ord"
FAILS=$("${RUN[@]}" -At -c "select count(*) from t.out where not pass"); TOTAL=$("${RUN[@]}" -At -c "select count(*) from t.out")
echo ""; echo "PROTECTED EMAIL: $TOTAL checks, $FAILS failed"
[ "$FAILS" = 0 ]
