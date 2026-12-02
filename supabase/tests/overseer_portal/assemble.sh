#!/usr/bin/env bash
# Builds the ONE batch for the rolled-back proof: core migration, setup + "before" counts, migration 2, the tests ("after", always ends in RAISE).
set -e
d="$(cd "$(dirname "$0")" && pwd)"
cat "$d/../../migrations/20261203040000_overseer_portal_core.sql" "$d/01a_setup.sql" "$d/../../migrations/20261203040100_overseer_portal_resident_access.sql" "$d/01b_run.sql"
