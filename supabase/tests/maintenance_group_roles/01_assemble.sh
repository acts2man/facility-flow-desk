#!/usr/bin/env bash
# Builds the rolled-back batch: part A (setup, today's functions), the migration, part C (after, compare, report). Sends nothing.
set -e
d="$(cd "$(dirname "$0")" && pwd)"; root="$d/../../.."
out="${1:?usage: 01_assemble.sh OUT.sql}"
{ cat "$d/01_part_a.sql"; echo; cat "$root/supabase/migrations/20261204043000_maintenance_group_exec_office_manager.sql"; echo; cat "$d/01_part_c.sql"; } > "$out"
echo "$out $(wc -c < "$out") bytes sha256 $(sha256sum "$out" | cut -c1-16)"
