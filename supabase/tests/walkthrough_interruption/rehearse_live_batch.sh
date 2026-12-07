#!/usr/bin/env bash
# DRESS REHEARSAL of the live batch on a throwaway PostgreSQL cluster (the batch itself has NOT been run on live). Builds the base WITH
# #1422's migration (it is deployed on live, as the batch's A1 asserts), loads a fixture shaped like the live cast (06_rehearsal_fixture.sql), assembles the batch and runs it. Prints the report.
#   bash supabase/tests/walkthrough_interruption/rehearse_live_batch.sh
# A failure here can be the fixture's fault (it is not live); a PASS here proves the batch's SQL runs, not that live behaves the same.
set -euo pipefail
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55491}" bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/build_base.sh"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55491}"
trap 'wi_stop; rm -rf "$WORK"' EXIT
wi_start "$WORK" "$PORT"
wi_build_base
wi_psql base -q -f "$HERE/06_rehearsal_fixture.sql" >/dev/null
BATCH="$WORK/batch.sql"
bash "$HERE/assemble_proof.sh" "$BATCH" >&2
set +e
wi_psql base -q -f "$BATCH" 2>&1 | sed -e 's/^psql:[^ ]* //'
