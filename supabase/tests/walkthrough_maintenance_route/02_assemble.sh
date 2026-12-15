#!/usr/bin/env bash
# Builds the second rolled-back batch: closing other task types behaves the same with and without the migration. Sends nothing.
set -e
d="$(cd "$(dirname "$0")" && pwd)"; root="$d/../../.."
out="${1:?usage: 02_assemble.sh OUT.sql}"
{ cat "$d/02_other_task_types_part_a.sql"; echo; cat "$root/supabase/migrations/20261204012000_walkthrough_maintenance_route.sql"; echo; cat "$d/02_other_task_types_part_c.sql"; } > "$out"
echo "$out $(wc -c < "$out") bytes sha256 $(sha256sum "$out" | cut -c1-16)"
