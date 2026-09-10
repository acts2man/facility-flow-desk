#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# One-time migration-history reconcile.
#
# Prod was populated by the (now retired) Supabase GitHub integration, which
# applied migrations under its own re-stamped version numbers. So prod's
# schema_migrations does NOT contain the 14-digit versions of the files in
# supabase/migrations/. If `supabase db push` ran now it would treat every file
# as "pending" and try to re-run migrations that are already live.
#
# This script tells prod's history that each migration file already in the repo
# is applied, WITHOUT running its SQL — using the supported CLI repair command.
# After it runs, the first real `supabase db push` has nothing pending, and only
# genuinely new migrations get applied from then on.
#
# RUN ONCE, from the repo root, AFTER:
#   1. the Supabase GitHub integration's auto-apply is turned OFF, and
#   2. the apply-prod secrets exist locally in your shell.
#
# Required environment:
#   SUPABASE_ACCESS_TOKEN   — personal access token (supabase.com/dashboard/account/tokens)
#   SUPABASE_DB_PASSWORD    — the project's database password
#   SUPABASE_PROJECT_REF    — the production project ref (e.g. the db subdomain)
#
# Safe to re-run: repairing an already-applied version is a no-op.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

: "${SUPABASE_PROJECT_REF:?set SUPABASE_PROJECT_REF to the production project ref}"
: "${SUPABASE_ACCESS_TOKEN:?set SUPABASE_ACCESS_TOKEN}"
: "${SUPABASE_DB_PASSWORD:?set SUPABASE_DB_PASSWORD}"

command -v supabase >/dev/null 2>&1 || {
  echo "error: the Supabase CLI is not installed — https://supabase.com/docs/guides/cli" >&2
  exit 1
}

# Unique 14-digit versions, derived from the files themselves so this stays in
# sync with the repo. Files that share a version (grandfathered collisions) are
# repaired once.
mapfile -t versions < <(
  for f in "$REPO"/supabase/migrations/*.sql; do
    basename "$f" | grep -oE '^[0-9]{14}'
  done | sort -u
)

echo "Reconciling ${#versions[@]} unique migration versions as 'applied' on ${SUPABASE_PROJECT_REF}."
echo "This records history only; no migration SQL is executed."
echo

supabase link --project-ref "$SUPABASE_PROJECT_REF"

for v in "${versions[@]}"; do
  echo "  → repair --status applied ${v}"
  supabase migration repair --status applied "$v"
done

echo
echo "Done. Confirm the result with:"
echo "  supabase migration list"
echo "Every repo migration should now show as applied on both sides, with"
echo "nothing pending. You can then set the APPLY_PROD_ENABLED repo variable to"
echo "\"true\" to arm the apply-prod workflow."
