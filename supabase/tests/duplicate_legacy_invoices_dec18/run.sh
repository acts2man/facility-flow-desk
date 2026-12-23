#!/usr/bin/env bash
# Local PG16 proof for 20261221231000: normal run, a guard case (something attached to one duplicate
# payment -> that pair is skipped, the other still runs), and a second apply (no-op).
# Run as: runuser -u postgres -- bash supabase/tests/duplicate_legacy_invoices_dec18/run.sh
set -euo pipefail
D=$(cd "$(dirname "$0")" && pwd); M="$D/../../migrations/20261221231000_remove_duplicate_legacy_invoices_155232_155018.sql"
for t in normal guard rerun; do
  psql -q -X -c "drop database if exists dupproof" -c "create database dupproof" >/dev/null
  psql -q -X -v ON_ERROR_STOP=1 -d dupproof -f "$D/schema.sql" -f "$D/seed.sql"
  echo "===== $t"
  [ "$t" = guard ] && psql -q -X -d dupproof -c "insert into payment_allocation values ('5021de7f-d062-4422-9854-8187777cd553')"
  echo "-- BEFORE"; psql -q -X -d dupproof -f "$D/report.sql"
  psql -q -X -v ON_ERROR_STOP=1 -d dupproof -f "$M"
  [ "$t" = rerun ] && { echo "-- second apply"; psql -q -X -v ON_ERROR_STOP=1 -d dupproof -f "$M"; }
  echo "-- AFTER"; psql -q -X -d dupproof -f "$D/report.sql"
done
