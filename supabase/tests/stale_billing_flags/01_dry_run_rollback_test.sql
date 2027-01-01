-- ============================================================================
-- STALE BILLING FLAGS: ROLLED-BACK DRY RUN         *** DO NOT RUN UNTIL THE OWNER SAYS YES ***
-- Project ntkmjjfjlipdqxkykrtw.  Prepared 2026-11-26.  Nothing in this file has been run.
--
-- WHAT IT ANSWERS (in plain words)
--   Since 2026-11-18 the "refresh flags" function failed on every call made through the API (fixed by #1205,
--   migration 20261126021500: one line). Flags that went out of date in that window stay out of date until the next
--   refresh for that resident. This script runs the REAL, now-fixed refresh for every resident INSIDE a transaction,
--   counts what it WOULD add and remove, and then forces an error so everything is rolled back.
--   Expected result of running it: one error that starts "DRY RUN REPORT (rolled back)". That error is the report.
--
-- WHAT IT TOUCHES
--   Reads: resident, billing_profile, resident_hold_event, resident_autopay, billing_flag, resident_billing_flag.
--   Writes (all undone by the final RAISE EXCEPTION): resident_billing_flag rows (add/remove) and the audit_log row
--   that the existing audit trigger writes for each. Two temporary tables that vanish with the transaction.
--   It contains NO delete or update statement of its own (the database login used by the API refuses those without
--   a WHERE clause; the function it calls was fixed for that).
--
-- SAFETY CHECKS BUILT IN (the script stops, changing nothing, if any fails)
--   1. the only non-internal trigger on resident_billing_flag is the audit trigger (so no email / task / webhook can
--      fire from a flag row change; read from live 2026-11-26);
--   2. the function body contains "DELETE FROM _want WHERE true" (the #1205 fix is live);
--   3. exactly one active flag definition exists for each rule the function computes.
--
-- AFTER IT RUNS: run the read-only "nothing persisted" check at the bottom of this file and compare to the numbers there.
-- ============================================================================
begin;

do $$
declare v_other text; v_src text; v_bad text;
begin
  select string_agg(t.tgname, ', ') into v_other
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.relname = 'resident_billing_flag' and not t.tgisinternal and t.tgname <> 'trg_audit_resident_billing_flag';
  if v_other is not null then
    raise exception 'STOPPED, nothing changed: unexpected trigger(s) on resident_billing_flag: %', v_other;
  end if;

  select prosrc into v_src from pg_proc where oid = 'public.sync_resident_billing_flags(uuid)'::regprocedure;
  if v_src not ilike '%DELETE FROM _want WHERE true%' then
    raise exception 'STOPPED, nothing changed: the #1205 fix is not in the live function';
  end if;

  select string_agg(k, ', ') into v_bad
    from unnest(array['ceps','charity','out_of_facility','rate_exception','autopay_ach','autopay_cc',
                      'income_established','income_ceps_pending','income_in_process','income_none']) k
   where (select count(*) from billing_flag where derived_rule_key = k and is_active) <> 1;
  if v_bad is not null then
    raise exception 'STOPPED, nothing changed: rule(s) without exactly one active flag definition: %', v_bad;
  end if;
end $$;

-- Snapshot BEFORE
create temp table _before on commit drop as
  select rbf.id, rbf.resident_id, rbf.billing_flag_id, bf.derived_rule_key as rule_key, rbf.source,
         rbf.dismissed_at is not null as dismissed
    from resident_billing_flag rbf join billing_flag bf on bf.id = rbf.billing_flag_id;
create temp table _audit_before on commit drop as select count(*)::bigint as n from audit_log;

-- Residents whose hold records changed since the outage began (the people the owner heard about). Used only to LABEL
-- the report; the refresh below is not limited to them.
create temp table _hold_touched on commit drop as
  select distinct resident_id from resident_hold_event
   where created_at >= '2026-11-18' or updated_at >= '2026-11-18';

-- THE REAL FUNCTION, every resident. Returns the number of flag rows it inserted.
create temp table _run on commit drop as
  select public.sync_resident_billing_flags(null) as inserted;

do $$
declare
  v_report text;
  v_inserted int;
begin
  select inserted into v_inserted from _run;

  with after_ as (
    select rbf.id, rbf.resident_id, bf.derived_rule_key as rule_key, rbf.source, rbf.dismissed_at is not null as dismissed
      from resident_billing_flag rbf join billing_flag bf on bf.id = rbf.billing_flag_id),
  added as (select a.* from after_ a where not exists (select 1 from _before b where b.id = a.id)),
  removed as (select b.* from _before b where not exists (select 1 from after_ a where a.id = b.id))
  select string_agg(line, E'\n' order by ord) into v_report from (
    select 1 as ord, format('function returned (rows inserted): %s', v_inserted) as line
    union all select 2, format('flag rows before: %s, after: %s', (select count(*) from _before), (select count(*) from after_))
    union all select 3, format('WOULD ADD %s row(s) for %s resident(s); of those residents %s had a hold record touched since 2026-11-18',
                               (select count(*) from added), (select count(distinct resident_id) from added),
                               (select count(distinct resident_id) from added where resident_id in (select resident_id from _hold_touched)))
    union all select 4, format('WOULD REMOVE %s row(s) for %s resident(s); of those residents %s had a hold record touched since 2026-11-18',
                               (select count(*) from removed), (select count(distinct resident_id) from removed),
                               (select count(distinct resident_id) from removed where resident_id in (select resident_id from _hold_touched)))
    union all select 10 + row_number() over (order by rule_key), format('  ADD    %-22s rows=%s residents=%s', rule_key, count(*), count(distinct resident_id))
      from added group by rule_key
    union all select 40 + row_number() over (order by rule_key), format('  REMOVE %-22s rows=%s residents=%s', rule_key, count(*), count(distinct resident_id))
      from removed group by rule_key
    -- invariants that must hold: nothing dismissed, nothing manual, nothing other than the ten rules is touched
    union all select 70, format('CHECK dismissed rows unchanged: %s (before %s, after %s)',
        case when (select count(*) from _before where dismissed) = (select count(*) from after_ where dismissed)
              and not exists (select 1 from removed where dismissed) then 'PASS' else 'FAIL' end,
        (select count(*) from _before where dismissed), (select count(*) from after_ where dismissed))
    union all select 71, format('CHECK manual (non-derived) rows unchanged: %s',
        case when not exists (select 1 from added where source <> 'derived') and not exists (select 1 from removed where source <> 'derived') then 'PASS' else 'FAIL' end)
    union all select 72, format('CHECK payment_plan rows untouched: %s',
        case when not exists (select 1 from added where rule_key = 'payment_plan') and not exists (select 1 from removed where rule_key = 'payment_plan') then 'PASS' else 'FAIL' end)
    union all select 73, format('CHECK only the ten computed rules changed: %s',
        case when not exists (select 1 from added where rule_key not in ('ceps','charity','out_of_facility','rate_exception','autopay_ach','autopay_cc','income_established','income_ceps_pending','income_in_process','income_none'))
              and not exists (select 1 from removed where rule_key not in ('ceps','charity','out_of_facility','rate_exception','autopay_ach','autopay_cc','income_established','income_ceps_pending','income_in_process','income_none'))
             then 'PASS' else 'FAIL' end)
    union all select 74, format('CHECK out_of_facility after = residents with an active hold: %s (active holds %s, active flags %s)',
        case when (select count(distinct resident_id) from resident_hold_event where status = 'active')
                = (select count(*) from after_ where rule_key = 'out_of_facility' and not dismissed) then 'PASS' else 'DIFFERS (check dismissed rows)' end,
        (select count(distinct resident_id) from resident_hold_event where status = 'active'),
        (select count(*) from after_ where rule_key = 'out_of_facility' and not dismissed))
    union all select 75, format('audit_log rows the run would have written (rolled back): %s', (select count(*) from audit_log) - (select n from _audit_before))
  ) q;

  -- Always ends here, so NOTHING above is kept.
  raise exception E'DRY RUN REPORT (rolled back, nothing was saved)\n%', v_report;
end $$;

rollback;  -- never reached (the exception above aborts the transaction); here as a second safety

-- ============================================================================
-- READ-ONLY "NOTHING PERSISTED" CHECK (run separately, after the dry run). Numbers read from live on 2026-11-26:
--   resident_billing_flag active derived rows by rule: ceps 31, charity 53, income_ceps_pending 1, income_established 2,
--   income_in_process 0, income_none 50, out_of_facility 4, payment_plan 9, rate_exception 10, autopay 0 / 0.
--   dismissed rows: ceps 1, charity 3, income_none 3, out_of_facility 1.   Ledger max was 20261126043716 when written (it can only be higher now).
-- select bf.derived_rule_key,
--        count(rbf.id) filter (where rbf.dismissed_at is null and rbf.source = 'derived') as active_derived_rows,
--        count(rbf.id) filter (where rbf.dismissed_at is not null) as dismissed_rows
--   from billing_flag bf left join resident_billing_flag rbf on rbf.billing_flag_id = bf.id
--  where bf.derived_rule_key is not null group by 1 order by 1;
-- select max(version) from supabase_migrations.schema_migrations;
-- ============================================================================
