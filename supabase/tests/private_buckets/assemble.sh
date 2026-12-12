#!/usr/bin/env bash
# Builds the one batch that is run on live inside a single execute_sql call (always ends in RAISE EXCEPTION, so nothing persists):
# setup + probe of TODAY's policies + the migration + probe of the NEW policies + comparison.
set -euo pipefail
d="$(cd "$(dirname "$0")" && pwd)"
cat "$d/00_setup.sql"
echo "select pg_temp.zz_probe('before');"
cat "$d/../../migrations/20261212194700_private_buckets_storage_policies.sql"
echo "select pg_temp.zz_probe('after');"
cat "$d/02_final.sql"
