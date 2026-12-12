#!/usr/bin/env bash
# Prints the ONE batch to run on live (always rolls back): begin; probe + before-state; the migration FILE
# as committed; the checks; rollback. Usage: bash assemble_pin_proof.sh > batch.sql
set -euo pipefail
D="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
M="$(ls "$D"/../../migrations/*_pin_status_docs_flag_team_lead_pin.sql)"
echo "begin;"
cat "$D/02_pin_flags_pre.sql"
cat "$M"
cat "$D/03_pin_flags_post.sql"
echo "rollback;"
