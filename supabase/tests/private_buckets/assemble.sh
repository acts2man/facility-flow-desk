#!/usr/bin/env bash
# Builds the one batch to run on live: migration text first, then the proof. The batch always ends in RAISE EXCEPTION (rolled back).
cd "$(dirname "$0")/../../.."
cat supabase/migrations/20261212173500_private_buckets_storage_policies.sql supabase/tests/private_buckets/01_policies_proof.sql
