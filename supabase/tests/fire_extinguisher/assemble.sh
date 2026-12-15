#!/usr/bin/env bash
# Builds the one rolled-back live batch: the migration (minus its DROP ... IF EXISTS lines and the facility_document
# constraint swap, which the MCP will not run unattended and which are no-ops / proven separately), then checks.sql.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mig="$here/../../migrations/20261215183500_fire_extinguisher_service.sql"
{
  sed -e '/^drop \(policy\|trigger\) if exists/d' -e '/^alter table public.facility_document /,/;$/d' "$mig"
  cat "$here/checks.sql"
} > "${1:-/tmp/fire_extinguisher_proof.sql}"
echo "wrote ${1:-/tmp/fire_extinguisher_proof.sql}"
