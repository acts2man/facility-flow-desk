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
#   2. the apply-prod secret exists locally in your shell.
#
# Required environment (PREFERRED — token-free, matches apply-prod):
#   SUPABASE_DB_URL         — the production IPv4 session-mode pooler connection
#                             string (Supabase dashboard → Connect → Session
#                             pooler; URL-encode the password). Nothing expires.
#
# Legacy fallback (only if SUPABASE_DB_URL is not set): the old access-token path.
#   SUPABASE_ACCESS_TOKEN   — personal access token (supabase.com/dashboard/account/tokens)
#   SUPABASE_DB_PASSWORD    — the project's database password
#   SUPABASE_PROJECT_REF    — the production project ref (e.g. the db subdomain)
# Prefer SUPABASE_DB_URL: the token path exists only for continuity and relies on
# a credential that expires (max 1 year).
#
# Safe to re-run: repairing an already-applied version is a no-op.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Pick the auth mode. SUPABASE_DB_URL (direct connection string) is preferred and
# needs no `supabase link` and no access token. If it is absent, fall back to the
# legacy link + access-token path so an in-flight setup does not break.
USE_DB_URL=0
if [ -n "${SUPABASE_DB_URL:-}" ]; then
  USE_DB_URL=1
else
  : "${SUPABASE_PROJECT_REF:?set SUPABASE_DB_URL (preferred) or SUPABASE_PROJECT_REF for the legacy token path}"
  : "${SUPABASE_ACCESS_TOKEN:?set SUPABASE_DB_URL (preferred) or SUPABASE_ACCESS_TOKEN for the legacy token path}"
  : "${SUPABASE_DB_PASSWORD:?set SUPABASE_DB_URL (preferred) or SUPABASE_DB_PASSWORD for the legacy token path}"
fi

command -v supabase >/dev/null 2>&1 || {
  echo "error: the Supabase CLI is not installed — https://supabase.com/docs/guides/cli" >&2
  exit 1
}

# ── WILL-RUN: versions that are NOT repaired, so the first `supabase db push`
#    actually applies them. These carry schema/function changes that are NOT yet
#    in prod. Everything else in supabase/migrations is marked applied.
#
#    20260910170000_reconcile_deposit_guard_pni_and_payment_cash — installs the
#      two cash-not-deposited guards on top of the current live reconcile RPC.
#      (Its predecessors 20260720130100 and 20260824140400 are marked applied and
#      never run; this is the one that lands the change.)
#
#    NOTE: the pending-PR migrations (#753 20260907130000, #788 20260910150000,
#    #793 20260910160000) are NOT in this repo yet — they will-run on their own
#    when those PRs merge AFTER this reconcile. Do not add them here.
WILL_RUN=(
  20260910170000
)

is_will_run() { local v; for v in "${WILL_RUN[@]}"; do [ "$v" = "$1" ] && return 0; done; return 1; }

# Unique 14-digit versions, derived from the files themselves so this stays in
# sync with the repo. Files that share a version (grandfathered collisions) are
# repaired once. The WILL_RUN versions above are excluded.
mapfile -t versions < <(
  for f in "$REPO"/supabase/migrations/*.sql; do
    basename "$f" | grep -oE '^[0-9]{14}'
  done | sort -u
)

to_repair=()
for v in "${versions[@]}"; do
  if is_will_run "$v"; then
    echo "  · will-run (NOT repaired): ${v}"
  else
    to_repair+=("$v")
  fi
done

if [ "$USE_DB_URL" -eq 1 ]; then
  echo "Reconciling ${#to_repair[@]} migration versions as 'applied' via SUPABASE_DB_URL (token-free)"
else
  echo "Reconciling ${#to_repair[@]} migration versions as 'applied' on ${SUPABASE_PROJECT_REF} (legacy token path)"
fi
echo "(${#WILL_RUN[@]} version(s) held back to will-run). This records history only; no SQL is executed."
echo

# In db-url mode, `migration repair` connects directly with --db-url — no link,
# no access token. In legacy mode, link first so repair can find the project.
repair() { supabase migration repair --status applied "$1" --db-url "$SUPABASE_DB_URL"; }
if [ "$USE_DB_URL" -ne 1 ]; then
  supabase link --project-ref "$SUPABASE_PROJECT_REF"
  repair() { supabase migration repair --status applied "$1"; }
fi

for v in "${to_repair[@]}"; do
  echo "  → repair --status applied ${v}"
  repair "$v"
done

echo
echo "Done. Confirm the result with:"
echo "  supabase migration list"
echo "Every repaired version should show applied on both sides; the WILL_RUN"
echo "version(s) should show as LOCAL-only (pending). Only then set the"
echo "APPLY_PROD_ENABLED repo variable to \"true\" to arm apply-prod — the first"
echo "push then applies the will-run migration(s) and nothing else."
