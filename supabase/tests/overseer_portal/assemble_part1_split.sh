#!/usr/bin/env bash
# Re-run of the Part 1 sections whose output was cut. Usage: assemble_part1_split.sh 1a | 1b. Each ends in RAISE; nothing persists.
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"
case "$1" in
  1a) last="$d/01c_migration2_run.sql";;
  1b) last="$d/01d_mar_audit_run.sql";;
  *) echo "usage: $0 1a|1b" >&2; exit 2;;
esac
cat "$m/20261203040000_overseer_portal_core.sql" "$d/01a_setup.sql" "$m/20261203040100_overseer_portal_resident_access.sql" "$last"
