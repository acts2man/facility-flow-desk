#!/usr/bin/env bash
# Prove the walkthrough pause / stop migration against a throwaway PostgreSQL cluster. Nothing here touches live.
#
#   ./scripts/verify-walkthrough-interruption-sql.sh            # prints the full report
#   MIGRATION_FILE=/path/to/patched.sql ./scripts/...           # used by the mutation script
#   ONLY_PROOF=1 ./scripts/...                                  # skip the rollback and static checks (mutation runs)
#
# Load order (every file is the REAL one, nothing re-typed):
#   shims -> PR #1422's fixture -> Slice 1 core -> S1 rules -> force_urgent -> the visit migration -> real helper functions cut out of their
#   migrations -> live-only helpers -> task policies and triggers -> PR #1422's migration (task_extension_approvers lives there)
#   -> reference md5 of every walkthrough_* / overseer* / visit_* body -> THIS migration, applied twice -> proof.
# Then: the rollback is run on a copy and the four restored functions are compared byte for byte with the originals.
# The proof ends in RAISE EXCEPTION on purpose; its text is the report.
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55481}" \
       MIGRATION_FILE="${MIGRATION_FILE:-}" ONLY_PROOF="${ONLY_PROOF:-}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/walkthrough_interruption"
MIGRATION="${MIGRATION_FILE:-$(ls "$REPO"/supabase/migrations/*_walkthrough_pause_stop.sql | head -1)}"
ROLLBACK="$(ls "$REPO"/supabase/rollbacks/*_rollback_walkthrough_pause_stop.sql | head -1)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55481}"
# shellcheck source=/dev/null
source "$T/build_base.sh"
trap 'wi_stop; rm -rf "$WORK"' EXIT

echo "→ migration: $MIGRATION"
echo "   sha256 $(sha256sum "$MIGRATION" | cut -d' ' -f1)  md5 $(md5sum "$MIGRATION" | cut -d' ' -f1)  $(wc -c < "$MIGRATION") bytes"
wi_start "$WORK" "$PORT"
echo "→ prerequisite chain (real files, ending with PR #1422's migration)"
wi_build_base
echo "   built"

run() { psql -h "$WORK/run" -p "$PORT" -U postgres "$@"; }
echo "→ reference md5 of every walkthrough_* / overseer* / visit_* function body, and the overseer_rule rows (before this migration)"
wi_psql base -q >/dev/null <<'SQL'
create schema proof_ref;
create table proof_ref.fn_md5 as
  select p.oid::regprocedure::text as sig, md5(p.prosrc) as body
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and (p.proname like 'walkthrough\_%' or p.proname like 'overseer%' or p.proname like 'visit\_%');
create table proof_ref.rule_hash as select md5(coalesce(string_agg(r::text, '|' order by r::text), '')) as h, count(*) as n from public.overseer_rule r;
SQL
echo "   $(wi_psql base -qAt -c 'select count(*) from proof_ref.fn_md5') function bodies, $(wi_psql base -qAt -c 'select n from proof_ref.rule_hash') overseer_rule rows"

wi_psql postgres -q -c 'create database proofdb template base' >/dev/null
echo "→ the migration, applied twice (must be clean and idempotent)"
for i in 1 2; do
  wi_psql proofdb -q -f "$MIGRATION" >/dev/null 2>"$WORK/mig$i.err" || { cat "$WORK/mig$i.err"; echo "MIGRATION FAILED on application $i"; exit 3; }
  grep -v '^NOTICE' "$WORK/mig$i.err" | grep -i 'error' && { echo "MIGRATION ERRORS on application $i"; exit 3; } || true
done
echo "   clean"
echo "→ the migration wrote nothing to overseer_rule (the switch stays what it was)"
H=$(wi_psql proofdb -qAt -c "select md5(coalesce(string_agg(r::text, '|' order by r::text), '')) from public.overseer_rule r")
[ "$H" = "$(wi_psql proofdb -qAt -c 'select h from proof_ref.rule_hash')" ] && echo "   overseer_rule identical before and after" || { echo "   FAIL: overseer_rule changed"; exit 4; }
echo "   page_open.visit_guide now: $(wi_psql proofdb -qAt -c "select coalesce((select value::text from public.overseer_rule where key = 'page_open.visit_guide'), '(no row)')")"

echo "→ proof"
set +e
psql -h "$WORK/run" -p "$PORT" -U postgres -d proofdb -v ON_ERROR_STOP=0 -q -f "$T/01_proof.sql" >"$WORK/proof.out" 2>&1
set -e
grep -v '^NOTICE' "$WORK/proof.out" | sed -e 's/^psql:[^:]*:[0-9]*: //' | grep -v '^$' | grep -v '^CONTEXT:' | grep -v '^PL/pgSQL' || true
RESULT="$(grep -o 'RESULT: [0-9]* PASS, [0-9]* FAIL' "$WORK/proof.out" | tail -1 || true)"
[ -n "$RESULT" ] || { echo "NO RESULT LINE (the proof did not reach its report)"; exit 5; }
FAILS="$(echo "$RESULT" | sed -E 's/.*, ([0-9]+) FAIL/\1/')"

if [ -z "${ONLY_PROOF:-}" ]; then
  echo "→ rollback: applied on a copy, then the four restored functions must equal the originals byte for byte, and every new object must be gone"
  wi_psql postgres -q -c 'create database rbdb template base' >/dev/null
  wi_psql rbdb -q -f "$MIGRATION" >/dev/null
  wi_psql rbdb -q -f "$ROLLBACK" >/dev/null || { echo "ROLLBACK FAILED"; exit 6; }
  DIFF="$(wi_psql rbdb -qAt <<'SQL'
select coalesce(string_agg(r.sig, ', '), '') from proof_ref.fn_md5 r left join pg_proc p on p.oid::regprocedure::text = r.sig where p.oid is null or md5(p.prosrc) <> r.body
SQL
)"
  # proof_ref was created in base, so rbdb has it too
  [ -z "$DIFF" ] && echo "   every walkthrough_* / overseer* / visit_* body is identical to before the migration" || { echo "   FAIL: bodies differ after rollback: $DIFF"; FAILS=$((FAILS+1)); }
  LEFT="$(wi_psql rbdb -qAt <<'SQL'
select coalesce(string_agg(x, ', '), '') from (
  select 'table walkthrough_visit_interruption' x where to_regclass('public.walkthrough_visit_interruption') is not null
  union all select 'function ' || proname from pg_proc where pronamespace = 'public'::regnamespace and proname in ('visit_interrupt', 'visit_resume', 'walkthrough_visit__time', 'walkthrough_visit__reason_problem', 'walkthrough_visit__sitting_start', 'walkthrough_interruption__blocks', 'task_walkthrough_makeup_guard')
  union all select 'column ' || column_name from information_schema.columns where table_schema = 'public' and table_name = 'walkthrough_visit' and column_name in ('wall_microseconds', 'excused_pause_microseconds', 'stopped_microseconds')
  union all select 'trigger ' || tgname from pg_trigger where tgname in ('trg_task_walkthrough_makeup_guard', 'trg_walkthrough_answer_interruption_guard', 'trg_walkthrough_interruption_on_status') and not tgisinternal
  union all select 'constraint ' || conname from pg_constraint where conname = 'walkthrough_visit_reason_rule_ck') q
SQL
)"
  [ -z "$LEFT" ] && echo "   no new object is left behind" || { echo "   FAIL: left behind: $LEFT"; FAILS=$((FAILS+1)); }
  wi_psql rbdb -q -f "$MIGRATION" >/dev/null && echo "   and the migration applies again cleanly after a rollback" || { echo "   FAIL: re-apply after rollback"; FAILS=$((FAILS+1)); }

  echo "→ static checks on the migration text"
  BILL='accounting_invoice|accounting_payment|billing_profile|payer_alias|invoice_line_item|collection_case|intercompany_transfer|contractor_payment|check_register|payout|bank_account|vendor|llc_bank'
  if grep -Ev '^\s*--' "$MIGRATION" | grep -Eiq "$BILL"; then echo "   FAIL: the migration CODE names a billing / payment object:"; grep -Ev '^\s*--' "$MIGRATION" | grep -Ein "$BILL"; FAILS=$((FAILS+1)); else echo "   code (outside comments) names no billing, payment, payout, vendor or bank object"; fi
  if grep -Ev '^\s*--' "$MIGRATION" | grep -Eiq 'insert into public\.overseer_rule|update public\.overseer_rule|delete from public\.overseer_rule|visit_guide'; then echo "   FAIL: the migration code touches overseer_rule / visit_guide"; FAILS=$((FAILS+1)); else echo "   code (outside comments) never writes overseer_rule or names visit_guide"; fi
  if grep -Ev '^\s*--' "$MIGRATION" | grep -Eiq 'apply_migration|cron\.|drop table|truncate|delete from'; then echo "   FAIL: destructive or scheduler statement in the migration"; grep -Ein 'apply_migration|cron\.|drop table|truncate|delete from' "$MIGRATION"; FAILS=$((FAILS+1)); else echo "   no drop table / truncate / delete / cron in the migration"; fi
fi

echo
echo "$RESULT"
[ "$FAILS" = "0" ] && { echo "ALL CHECKS PASSED"; exit 0; } || { echo "FAILURES: $FAILS"; exit 1; }
