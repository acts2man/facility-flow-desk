#!/usr/bin/env bash
# Prints the single SQL text for the live dry run: begin; part A; the migration (verbatim); part B. There is NO commit.
# Paste it into ONE execute_sql call (or psql -f). It always ends in RAISE EXCEPTION, so everything is undone.
set -euo pipefail
D="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
printf 'begin;\n'
cat "$D/01_before_migration.sql"
cat "$D"/../../migrations/20261128010000_rls_close_money_billing_tables.sql
cat "$D/02_after_migration_and_report.sql"
