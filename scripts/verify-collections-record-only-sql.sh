#!/usr/bin/env bash
# Throwaway PostgreSQL 16 proof for 20261216223000_collections_record_only.sql
# (on top of 20261216222000, which adds the 'note' outcome it writes).
# Run as root: bash scripts/verify-collections-record-only-sql.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN=/usr/lib/postgresql/16/bin
DIR="$(mktemp -d)"; chown postgres "$DIR"
trap 'runuser -u postgres -- "$BIN/pg_ctl" -D "$DIR/data" stop -m fast >/dev/null 2>&1 || true; rm -rf "$DIR"' EXIT
runuser -u postgres -- "$BIN/initdb" -D "$DIR/data" -A trust >/dev/null
runuser -u postgres -- "$BIN/pg_ctl" -D "$DIR/data" -o "-p 54398 -k $DIR -c listen_addresses=''" -l "$DIR/log" start >/dev/null
P=(runuser -u postgres -- psql -h "$DIR" -p 54398 -v ON_ERROR_STOP=1 -q -d postgres)
"${P[@]}" -f "$ROOT/supabase/tests/collections_notes_in_history/00_local_schema.sql"
"${P[@]}" -f "$ROOT/supabase/tests/collections_record_only/00_local_extra.sql"
"${P[@]}" -f "$ROOT/supabase/migrations/20261216222000_collections_notes_in_history.sql"
"${P[@]}" -f "${MIGRATION:-$ROOT/supabase/migrations/20261216223000_collections_record_only.sql}"
"${P[@]}" -f "$ROOT/supabase/tests/collections_record_only/02_local_checks.sql"
