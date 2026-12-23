#!/usr/bin/env bash
# Throwaway PostgreSQL 16 proof for 20261216222000_collections_notes_in_history.sql.
# Run as root: bash scripts/verify-collections-notes-history-sql.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN=/usr/lib/postgresql/16/bin
DIR="$(mktemp -d)"; chown postgres "$DIR"
trap 'runuser -u postgres -- "$BIN/pg_ctl" -D "$DIR/data" stop -m fast >/dev/null 2>&1 || true; rm -rf "$DIR"' EXIT
runuser -u postgres -- "$BIN/initdb" -D "$DIR/data" -A trust >/dev/null
runuser -u postgres -- "$BIN/pg_ctl" -D "$DIR/data" -o "-p 54399 -k $DIR -c listen_addresses=''" -l "$DIR/log" start >/dev/null
P=(runuser -u postgres -- psql -h "$DIR" -p 54399 -v ON_ERROR_STOP=1 -q -d postgres)
T="$ROOT/supabase/tests/collections_notes_in_history"
"${P[@]}" -f "$T/00_local_schema.sql"
"${P[@]}" -f "${MIGRATION:-$ROOT/supabase/migrations/20261216222000_collections_notes_in_history.sql}"
"${P[@]}" -f "$T/02_local_checks.sql"
