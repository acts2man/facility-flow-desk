-- applied-2026-11-19-nina-johnson-service-commitment-exempt.sql
--
-- ⚠ ALREADY APPLIED. This is a RECORD, not a pending change. Do not re-run it
--   to "make sure" — see HOW A RE-RUN BEHAVES below.
--
-- ⚠ NOT A MIGRATION. This changes one row of DATA, not schema. It must never be
--   moved into supabase/migrations/: it would then be applied on every merge to
--   main (§0A of CLAUDE.md), and a data fix has no business in the deploy path.
--   It lives in scripts/ with the other hand-run SQL.
--
-- WHAT IT DID
-- Set public.admin_personnel.service_commitment_exempt = true for Nina Johnson
-- (Executive Director), bringing her into line with the two seats already
-- exempt (Javier Castro, Mark LaBella).
--
-- WHEN / WHERE / BY WHAT PATH
--   Project : ntkmjjfjlipdqxkykrtw  ("Sacramento Sc2" — the live CRM)
--   Applied : 2026-11-19 05:19:04.554013-08 PT  (13:19:04 UTC)
--   Path    : Supabase MCP execute_sql, authorised in-session by the owner.
--             NOT apply_migration, and no DDL — so no ledger row was written
--             and no deploy is affected.
--   Target  : id = 1d9b57ad-2c2c-4605-a90b-50c411d4db2d
--             full_legal_name = 'Nina Johnson'
--
-- PROVEN BEFORE AND AFTER (both directions read from live)
--   before : service_commitment_exempt = false, updated_at 2026-10-31 13:58:53.542971-07
--   after  : service_commitment_exempt = true,  updated_at 2026-11-19 05:19:04.554013-08
--   rows written                  : exactly 1
--   admin_personnel row count     : 5 before, 5 after
--   Javier Castro / Mark LaBella  : true before, true after (their updated_at is
--                                   still 2026-08-07 15:32:13.591752-07 for both,
--                                   identical to the microsecond, so their values
--                                   predate this change and were not rewritten)
--   Alyssa Kerswell / Desiree Morales : false before, false after
--   every other column of the target row : IDENTICAL. Proved by md5 of the row's
--     jsonb minus service_commitment_exempt and updated_at — 831ae6ed7e53 before
--     and after. A hash is used deliberately: this table carries ssn_encrypted,
--     bank_*_encrypted, pay_amount and contact columns, and none of them were
--     ever selected or printed.
--   A second agent with its own database access confirmed all of the above
--   read-only and independently.
--
-- WHAT FIRED
--   trg_adminpers_updated — BEFORE UPDATE FOR EACH ROW → set_updated_at(),
--   whose whole body is `new.updated_at = now()`. That is the ONLY non-internal
--   trigger on admin_personnel, and there are no rules on it.
--
--   There is NO audit trigger on admin_personnel, so this change wrote ZERO
--   audit_log rows. updated_at is the only trace it left in the database. That
--   is why this file exists.
--
-- DOWNSTREAM EFFECT
--   public.service_commitment_status(p_year) joins
--     admin_personnel.full_legal_name = service_day_shortfall.person_name.
--   The shortfall table spells her exactly 'Nina Johnson' (19 rows on
--   2026-11-19), so the join binds and the exemption really takes effect:
--     case when coalesce(ap.service_commitment_exempt,false) then 0
--          else a.adjustable end
--   now returns 0 for her, i.e. no service-day fee adjustment is proposed.
--   Her logged days and beyond_commitment figures are untouched; only the
--   adjustment is suppressed.
--
-- ONE CAVEAT WORTH KEEPING ON THE RECORD
--   admin_personnel has RLS enabled with four policies (including
--   adminpers_exec_update). The MCP connection is the role `postgres`, which
--   OWNS the table, and relforcerowsecurity is false — so RLS was BYPASSED.
--   This write did not pass the app's is_exec() gate. Any future one-off fix on
--   this table through the MCP has the same property.
--
-- HOW A RE-RUN BEHAVES
--   Safely, and it does not silently do nothing: guard G2 raises
--     'G2 FAILED: target exempt is already t, expected false'
--   and the whole block rolls back. The UPDATE itself also carries
--   `and service_commitment_exempt = false`, so it could not write a second time
--   even without the guard.
--
-- TO REVERSE IT
--   Flip k_exempt_to below to false and invert G2's expectation. Do not hand-edit
--   the row without guards.
--
-- MODE
--   k_dry_run := true   → the block ends in RAISE EXCEPTION, so everything rolls
--                         back and the report comes out as the error message.
--                         This is how the change was shown to the owner first.
--   k_dry_run := false  → the block ends in RAISE NOTICE and commits. This is
--                         what was run at the timestamp above.
--   The file is committed in the SAFE position (true). A DO block is a single
--   implicit transaction, so any guard failure rolls back the entire thing.
-- ─────────────────────────────────────────────────────────────────────────────
do $$
declare
  k_id            uuid    := '1d9b57ad-2c2c-4605-a90b-50c411d4db2d';
  k_name          text    := 'Nina Johnson';
  k_exempt_to     boolean := true;
  k_dry_run       boolean := true;   -- MODE: left SAFE. false = commit.

  v_match         int;
  v_rows          int;
  v_count_after   int;

  b_exempt        boolean;     a_exempt     boolean;
  b_updated       timestamptz; a_updated    timestamptz;
  b_hash          text;        a_hash       text;
  b_others        text;        a_others     text;
  v_report        text;
begin
  -- G1 ── exactly one row matches the id AND the exact legal name. This is what
  --       keeps the change off Adi Lina "Nina" Tuiloma, a different person who
  --       has no admin_personnel row at all.
  select count(*) into v_match
  from public.admin_personnel
  where id = k_id and full_legal_name = k_name;

  if v_match <> 1 then
    raise exception 'G1 FAILED: % rows match id+name, expected exactly 1', v_match;
  end if;

  -- BEFORE snapshot. The md5 covers every column EXCEPT the two that are meant
  -- to move, so G6 can prove nothing else did without reading any sensitive value.
  select t.service_commitment_exempt,
         t.updated_at,
         md5((to_jsonb(t) - 'service_commitment_exempt' - 'updated_at')::text)
    into b_exempt, b_updated, b_hash
  from public.admin_personnel t
  where t.id = k_id;

  -- G2 ── this must be a real change, not a no-op or a second application.
  if b_exempt is not distinct from k_exempt_to then
    raise exception 'G2 FAILED: target exempt is already %, expected %',
                    b_exempt, not k_exempt_to;
  end if;

  select string_agg(full_legal_name || '=' || service_commitment_exempt::text, '|'
                    order by full_legal_name)
    into b_others
  from public.admin_personnel where id <> k_id;

  -- THE UPDATE ───────────────────────────────────────────────────────────────
  update public.admin_personnel
     set service_commitment_exempt = k_exempt_to
   where id = k_id
     and full_legal_name = k_name
     and service_commitment_exempt is distinct from k_exempt_to;

  get diagnostics v_rows = row_count;

  -- G3 ── exactly one row written, or the whole block rolls back.
  if v_rows <> 1 then
    raise exception 'G3 FAILED: UPDATE touched % rows, expected exactly 1', v_rows;
  end if;

  -- AFTER snapshot ───────────────────────────────────────────────────────────
  select t.service_commitment_exempt,
         t.updated_at,
         md5((to_jsonb(t) - 'service_commitment_exempt' - 'updated_at')::text)
    into a_exempt, a_updated, a_hash
  from public.admin_personnel t
  where t.id = k_id;

  select string_agg(full_legal_name || '=' || service_commitment_exempt::text, '|'
                    order by full_legal_name)
    into a_others
  from public.admin_personnel where id <> k_id;

  select count(*) into v_count_after from public.admin_personnel;

  -- G4 ── no other row's flag moved.
  if a_others is distinct from b_others then
    raise exception 'G4 FAILED: other rows changed. before=[%] after=[%]', b_others, a_others;
  end if;

  -- G5 ── the table still holds all five rows.
  if v_count_after <> 5 then
    raise exception 'G5 FAILED: admin_personnel holds % rows, expected 5', v_count_after;
  end if;

  -- G6 ── no column other than exempt and updated_at moved.
  if a_hash is distinct from b_hash then
    raise exception 'G6 FAILED: a column other than exempt/updated_at changed';
  end if;

  if a_exempt is not distinct from b_exempt then
    raise exception 'POST FAILED: target exempt did not move off %', b_exempt;
  end if;

  v_report := format(
      E'\n=============== %s ===============\n'
    || 'target            : %s  (id %s)\n'
    || 'exempt   before   : %s\n'
    || 'exempt   after    : %s\n'
    || 'updated_at before : %s\n'
    || 'updated_at after  : %s   (moved: %s)\n'
    || 'rows updated      : %s\n'
    || 'G4 other 4 rows   : UNCHANGED  [%s]\n'
    || 'G5 row count after: %s\n'
    || 'G6 other columns  : IDENTICAL  (md5 %s)\n'
    || 'triggers fired    : trg_adminpers_updated -> set_updated_at()\n'
    || 'audit rows written: none (no audit trigger on admin_personnel)\n'
    || '==========================================\n',
    case when k_dry_run then 'DRY RUN - ROLLING BACK' else 'COMMITTED' end,
    k_name, k_id, b_exempt, a_exempt, b_updated, a_updated,
    (a_updated is distinct from b_updated), v_rows, a_others, v_count_after,
    left(a_hash, 12));

  if k_dry_run then
    raise exception '%', v_report;   -- rolls everything back
  else
    raise notice '%', v_report;      -- commits
  end if;
end $$;
