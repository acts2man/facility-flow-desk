#!/usr/bin/env bash
# Prints the migration followed by the proof, as one batch for a rolled-back live run.
cd "$(dirname "$0")/../../.."
cat supabase/migrations/20261215213000_lead_followup_routing.sql
cat supabase/tests/lead_followup_routing/01_rollback_test.sql
