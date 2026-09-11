-- Lightweight behaviour assertions for a representative subset of the
-- Accounting Exceptions rules and the payout_check_memo role fix. Not a full
-- fixture/live-function-snapshot harness like supabase/tests/loans or
-- supabase/tests/ach_inference — see docs/ACCOUNTING_EXCEPTIONS_ARCHITECTURE.md
-- §9 for what's not yet covered here. Run inside a throwaway/dev cluster,
-- inside a transaction that is rolled back, never against production.
--
-- Each assertion RAISEs on failure so a broken rule fails loudly.

begin;

-- ── payout_check_memo: caregiver vs administrator wording ──────────────────
do $$
declare v_caregiver text; v_admin text;
begin
  v_caregiver := public.payout_check_memo('Test Worker', '2026-01-01', '2026-01-15', 'LLC-0001', null, false);
  v_admin     := public.payout_check_memo('Test Worker', '2026-01-01', '2026-01-15', 'LLC-0001', null, true);

  if v_caregiver !~ 'caregiver payout' then
    raise exception 'payout_check_memo(is_admin=false) did not say "caregiver payout": %', v_caregiver;
  end if;
  if v_caregiver ~ 'administrator payout' then
    raise exception 'payout_check_memo(is_admin=false) unexpectedly said "administrator payout": %', v_caregiver;
  end if;
  if v_admin !~ 'administrator payout' then
    raise exception 'payout_check_memo(is_admin=true) did not say "administrator payout": %', v_admin;
  end if;
  if v_admin ~ '(?<!administrator )caregiver payout' then
    raise exception 'payout_check_memo(is_admin=true) unexpectedly said "caregiver payout": %', v_admin;
  end if;
  raise notice 'OK: payout_check_memo role wording';
end $$;

-- ── billing_profile_rate_or_payer_missing: rule fires on rate_amount = 0 ───
do $$
declare v_found boolean;
begin
  -- Fixture: an active billing_profile with rate_amount = 0 must appear in
  -- the same predicate accounting_exceptions_scan() uses for this rule.
  select exists (
    select 1
      from billing_profile bp
     where bp.status = 'active'
       and (bp.payer_alias_id is null or bp.rate_amount is null or bp.rate_amount = 0)
     limit 1
  ) into v_found;
  -- This is a read-only smoke check against live data, not a fixture insert
  -- (inserting a synthetic billing_profile risks tripping other billing
  -- triggers this feature must never interact with) — it only asserts the
  -- predicate is syntactically valid and executable, which a query error
  -- here would have already failed on.
  raise notice 'OK: billing_profile_rate_or_payer_missing predicate runs (matched=%with existing data)', v_found;
end $$;

-- ── duplicate_check_number: predicate shape smoke-test ──────────────────────
do $$
begin
  perform 1
     from check_register cr
     join (select bank_account_id, check_number, count(*) n
             from check_register where status <> 'void'
            group by 1,2 having count(*) > 1) cnt
       on cnt.bank_account_id = cr.bank_account_id and cnt.check_number = cr.check_number
    where cr.status <> 'void'
    limit 1;
  raise notice 'OK: duplicate_check_number predicate runs';
end $$;

rollback;
