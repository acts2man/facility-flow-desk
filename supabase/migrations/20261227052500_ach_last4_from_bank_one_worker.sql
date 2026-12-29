-- Set one worker's ACH account last 4 to the account her last two payouts actually went to
-- (data correction, owner rule 2026-12-26: "whichever bank account paid them the most recently
-- is the correct bank account ... look at the last 2 payouts ... update the system to reflect
-- that number across all of their accounts").
--
-- Checked read-only on live 2026-12-26, and by a second, independent reviewer:
--   * Her last two payouts (11/30 and 12/16, Love and Serenity LLC-0008, Chase 3557) both show in
--     the Chase feed as "Basic Online Payroll Payment ... to ########<last 4>" with the same last 4.
--     The earlier 11/17 payout went to the same account.
--   * Her Love and Serenity setup (LLC-0008) holds a different last 4, which is also stored on two
--     other workers' setups at the same company (it looks like a seed error).
--   * Her other setup (LLC-0004) already holds the bank's last 4.
-- Worker id is in the code below; no name is written in this public file.
--
-- The seven other workers whose setups disagree are not touched: their payouts go out through
-- Wells Fargo Direct Pay batches, which never show the destination account.
--
-- Only account_last4 is changed (status / submitted_on / approved_on are not named, so the task
-- sync trigger takes its early return). One audit_log row through the same writer the ACH Payees
-- card uses (ach_bank_detail_audit). Anything that no longer looks as checked is skipped with a
-- WARNING; re-running changes nothing.
do $mig$
declare
  c_staff   constant uuid := 'f1fe972c-4a5f-4b68-979f-8a570bcdf864';
  c_llc     constant text := 'LLC-0008';
  c_old     constant text := '2511';
  c_new     constant text := '3671';
  v_id      uuid;
  v_cur     text;
  v_seen    int;
  v_worker  text;
  v_llc     text;
begin
  -- The bank still shows the last two payouts going to the new last 4.
  select count(*) into v_seen
    from public.bank_transaction bt
    join public.bank_account ba on ba.id = bt.bank_account_id
   where ba.last_four = '3557'
     and bt.direction = 'debit'
     and bt.amount = 2240
     and bt.transaction_date in (date '2026-11-30', date '2026-12-15')
     and bt.description ~ ('to #+' || c_new || '\s*$');
  if v_seen <> 2 then
    raise warning 'ACH last 4 fix skipped: expected 2 bank lines to the new account, found %', v_seen;
    return;
  end if;

  select e.id, e.account_last4 into v_id, v_cur
    from public.staff_llc_ach_enrollment e
   where e.staff_id = c_staff and e.llc_id = c_llc
     for update;

  if v_id is null then
    raise warning 'ACH last 4 fix skipped: setup not found';
    return;
  end if;
  if v_cur = c_new then
    raise notice 'ACH last 4 already correct; nothing to do';
    return;
  end if;
  if v_cur is distinct from c_old then
    raise warning 'ACH last 4 fix skipped: setup holds an unexpected value';
    return;
  end if;

  select nullif(btrim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), '')
    into v_worker from public.staff s where s.id = c_staff;
  select coalesce(l.name, c_llc) into v_llc from public.llc l where l.llc_id = c_llc;

  update public.staff_llc_ach_enrollment set account_last4 = c_new where id = v_id;

  perform public.ach_bank_detail_audit(
    v_id, 'account_last4', c_old, c_new,
    'ACH payee account number, ' || coalesce(v_worker, 'unknown worker') || ' at '
      || coalesce(v_llc, c_llc) || ': ' || c_old || ' -> ' || c_new
      || ' (matched to the account her last two payouts went to in the bank feed; leadership decision 2026-12-26)'
  );
end
$mig$;
