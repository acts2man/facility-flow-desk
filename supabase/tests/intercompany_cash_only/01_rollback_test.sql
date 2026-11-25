-- ─────────────────────────────────────────────────────────────────────────────
-- Proof for 20261125015500_intercompany_transfer_cash_only.sql. ALWAYS ROLLED BACK.
--
-- HOW TO RUN ON LIVE: paste the migration file's full text TWICE (the second copy
-- proves it is idempotent), then THIS file, into ONE Supabase MCP execute_sql call
-- (one implicit transaction). The final DO block ends in RAISE EXCEPTION, so the
-- column, both constraints and every test row are rolled back, and the report (one
-- line per check, expected beside actual) comes back as the error text. There is
-- no DROP anywhere (a DROP prompts for confirmation over the MCP).
--
-- Afterwards confirm nothing persisted:
--   select count(*) from information_schema.columns
--    where table_schema='public' and table_name='intercompany_transfer'
--      and column_name='settlement_type';                              -- 0
--   select count(*) from public.intercompany_transfer
--    where reference like 'ZZ-CASHONLY-TEST%';                         -- 0
--
-- Live facts (read 2026-11-25): 101 rows, 24 columns, RLS off, no triggers.
-- ─────────────────────────────────────────────────────────────────────────────
do $t$
declare
  r text := '';
  pass int := 0;
  fail int := 0;
  rows_before int;
  bank_a uuid;
  bank_b uuid;
  v_id uuid;
  v_text text;
  v_n int;
begin
  select count(*) into rows_before from public.intercompany_transfer;
  select id into bank_a from public.bank_account order by id limit 1;
  select id into bank_b from public.bank_account where id <> bank_a order by id limit 1;
  if bank_a is null or bank_b is null then
    raise exception 'need two bank_account rows for the fixture';
  end if;

  -- 1. the column exists, is nullable, and defaults to apply_to_invoice
  select data_type || '/' || is_nullable || '/' || coalesce(column_default, '')
    into v_text
    from information_schema.columns
   where table_schema = 'public' and table_name = 'intercompany_transfer' and column_name = 'settlement_type';
  r := r || E'\n' || format('%s | column type/nullable/default | expected text/YES/''apply_to_invoice''::text | %s',
    case when v_text = 'text/YES/''apply_to_invoice''::text' then 'PASS' else 'FAIL' end, coalesce(v_text, 'missing'));

  -- 2. exactly the two constraints exist (migration applied twice => still two)
  select count(*) into v_n from pg_constraint
   where conrelid = 'public.intercompany_transfer'::regclass
     and conname in ('intercompany_transfer_settlement_type_check', 'intercompany_transfer_cash_only_shape_check');
  r := r || E'\n' || format('%s | constraints present after TWO applications | expected 2 | %s',
    case when v_n = 2 then 'PASS' else 'FAIL' end, v_n);

  -- 3. no existing row changed shape: every one of the live rows reads apply_to_invoice
  select count(*) into v_n from public.intercompany_transfer where settlement_type is distinct from 'apply_to_invoice';
  r := r || E'\n' || format('%s | existing rows not apply_to_invoice | expected 0 (of %s) | %s',
    case when v_n = 0 then 'PASS' else 'FAIL' end, rows_before, v_n);

  -- 4. a valid cash-only row inserts
  begin
    insert into public.intercompany_transfer
      (from_llc_id, to_llc_id, amount, status, reference, reason, from_bank_account_id, to_bank_account_id, settlement_type)
    values ('LLC-0001', 'LLC-0002', 250, 'pending', 'ZZ-CASHONLY-TEST-valid', 'Invoices already paid', bank_a, bank_b, 'cash_only')
    returning id into v_id;
    r := r || E'\n' || 'PASS | valid cash_only row inserts | expected inserted | inserted';
  exception when others then
    r := r || E'\n' || format('FAIL | valid cash_only row inserts | expected inserted | %s', sqlerrm);
  end;

  -- 5. cash-only with an invoice_id is refused
  begin
    insert into public.intercompany_transfer
      (from_llc_id, to_llc_id, amount, status, reference, reason, invoice_id, from_bank_account_id, to_bank_account_id, settlement_type)
    values ('LLC-0001', 'LLC-0002', 250, 'pending', 'ZZ-CASHONLY-TEST-inv', 'x', gen_random_uuid(), bank_a, bank_b, 'cash_only');
    r := r || E'\n' || 'FAIL | cash_only + invoice_id | expected check_violation | inserted';
  exception when check_violation then
    r := r || E'\n' || 'PASS | cash_only + invoice_id | expected check_violation | check_violation';
  end;

  -- 6. cash-only with a linked payment is refused
  begin
    insert into public.intercompany_transfer
      (from_llc_id, to_llc_id, amount, status, reference, reason, confirmed_payment_id, from_bank_account_id, to_bank_account_id, settlement_type)
    values ('LLC-0001', 'LLC-0002', 250, 'confirmed', 'ZZ-CASHONLY-TEST-pay', 'x', gen_random_uuid(), bank_a, bank_b, 'cash_only');
    r := r || E'\n' || 'FAIL | cash_only + confirmed_payment_id | expected check_violation | inserted';
  exception when check_violation then
    r := r || E'\n' || 'PASS | cash_only + confirmed_payment_id | expected check_violation | check_violation';
  end;

  -- 7. cash-only with a blank / whitespace / NULL note is refused
  begin
    insert into public.intercompany_transfer
      (from_llc_id, to_llc_id, amount, status, reference, reason, from_bank_account_id, to_bank_account_id, settlement_type)
    values ('LLC-0001', 'LLC-0002', 250, 'pending', 'ZZ-CASHONLY-TEST-blank', '   ', bank_a, bank_b, 'cash_only');
    r := r || E'\n' || 'FAIL | cash_only + whitespace note | expected check_violation | inserted';
  exception when check_violation then
    r := r || E'\n' || 'PASS | cash_only + whitespace note | expected check_violation | check_violation';
  end;
  begin
    insert into public.intercompany_transfer
      (from_llc_id, to_llc_id, amount, status, reference, reason, from_bank_account_id, to_bank_account_id, settlement_type)
    values ('LLC-0001', 'LLC-0002', 250, 'pending', 'ZZ-CASHONLY-TEST-nullnote', null, bank_a, bank_b, 'cash_only');
    r := r || E'\n' || 'FAIL | cash_only + NULL note | expected check_violation | inserted';
  exception when check_violation then
    r := r || E'\n' || 'PASS | cash_only + NULL note | expected check_violation | check_violation';
  end;

  -- 8. cash-only without either bank account is refused
  begin
    insert into public.intercompany_transfer
      (from_llc_id, to_llc_id, amount, status, reference, reason, from_bank_account_id, to_bank_account_id, settlement_type)
    values ('LLC-0001', 'LLC-0002', 250, 'pending', 'ZZ-CASHONLY-TEST-nofrom', 'x', null, bank_b, 'cash_only');
    r := r || E'\n' || 'FAIL | cash_only + no from bank | expected check_violation | inserted';
  exception when check_violation then
    r := r || E'\n' || 'PASS | cash_only + no from bank | expected check_violation | check_violation';
  end;
  begin
    insert into public.intercompany_transfer
      (from_llc_id, to_llc_id, amount, status, reference, reason, from_bank_account_id, to_bank_account_id, settlement_type)
    values ('LLC-0001', 'LLC-0002', 250, 'pending', 'ZZ-CASHONLY-TEST-noto', 'x', bank_a, null, 'cash_only');
    r := r || E'\n' || 'FAIL | cash_only + no to bank | expected check_violation | inserted';
  exception when check_violation then
    r := r || E'\n' || 'PASS | cash_only + no to bank | expected check_violation | check_violation';
  end;

  -- 9. an unknown settlement_type is refused
  begin
    insert into public.intercompany_transfer
      (from_llc_id, to_llc_id, amount, status, reference, settlement_type)
    values ('LLC-0001', 'LLC-0002', 250, 'pending', 'ZZ-CASHONLY-TEST-bad', 'wire_only');
    r := r || E'\n' || 'FAIL | unknown settlement_type | expected check_violation | inserted';
  exception when check_violation then
    r := r || E'\n' || 'PASS | unknown settlement_type | expected check_violation | check_violation';
  end;

  -- 10. an insert that names no settlement_type (a pre-migration client) gets the default
  insert into public.intercompany_transfer (from_llc_id, to_llc_id, amount, status, reference)
  values ('LLC-0001', 'LLC-0002', 100, 'pending', 'ZZ-CASHONLY-TEST-default')
  returning settlement_type into v_text;
  r := r || E'\n' || format('%s | insert without settlement_type | expected apply_to_invoice | %s',
    case when v_text = 'apply_to_invoice' then 'PASS' else 'FAIL' end, coalesce(v_text, 'NULL'));

  -- 11. a legacy-shaped row (no invoice, apply_to_invoice) still inserts (the 10 live rows look like this)
  begin
    insert into public.intercompany_transfer (from_llc_id, to_llc_id, amount, status, reference, settlement_type)
    values ('LLC-0001', 'LLC-0002', 100, 'in_transit', 'ZZ-CASHONLY-TEST-legacy', 'apply_to_invoice');
    r := r || E'\n' || 'PASS | legacy null-invoice apply row | expected inserted | inserted';
  exception when others then
    r := r || E'\n' || format('FAIL | legacy null-invoice apply row | expected inserted | %s', sqlerrm);
  end;

  -- 12. converting that legacy row: refused without banks+note, allowed with them
  begin
    update public.intercompany_transfer set settlement_type = 'cash_only' where reference = 'ZZ-CASHONLY-TEST-legacy';
    r := r || E'\n' || 'FAIL | convert legacy row without banks+note | expected check_violation | updated';
  exception when check_violation then
    r := r || E'\n' || 'PASS | convert legacy row without banks+note | expected check_violation | check_violation';
  end;
  begin
    update public.intercompany_transfer
       set settlement_type = 'cash_only', reason = 'Invoices already paid', from_bank_account_id = bank_a, to_bank_account_id = bank_b
     where reference = 'ZZ-CASHONLY-TEST-legacy';
    r := r || E'\n' || 'PASS | convert legacy row with banks+note | expected updated | updated';
  exception when others then
    r := r || E'\n' || format('FAIL | convert legacy row with banks+note | expected updated | %s', sqlerrm);
  end;

  -- 13. a cash-only row can be confirmed in the database shape (status confirmed, no payment)
  begin
    update public.intercompany_transfer set status = 'confirmed', confirmed_at = now(), confirmed_by = 'ZZ test', matched_by = 'manual'
     where id = v_id;
    r := r || E'\n' || 'PASS | confirm cash_only row (no payment link) | expected updated | updated';
  exception when others then
    r := r || E'\n' || format('FAIL | confirm cash_only row (no payment link) | expected updated | %s', sqlerrm);
  end;
  -- ...and then linking a payment to it is refused
  begin
    update public.intercompany_transfer set confirmed_payment_id = gen_random_uuid() where id = v_id;
    r := r || E'\n' || 'FAIL | link a payment to a cash_only row | expected check_violation | updated';
  exception when check_violation then
    r := r || E'\n' || 'PASS | link a payment to a cash_only row | expected check_violation | check_violation';
  end;

  -- 14. nothing else on the table moved: 25 columns (24 live + settlement_type), row count = live + our test rows
  select count(*) into v_n from information_schema.columns
   where table_schema = 'public' and table_name = 'intercompany_transfer';
  r := r || E'\n' || format('%s | column count | expected 25 | %s', case when v_n = 25 then 'PASS' else 'FAIL' end, v_n);
  select count(*) into v_n from public.intercompany_transfer;
  r := r || E'\n' || format('%s | row count (live %s + 3 test rows: valid, default, legacy) | expected %s | %s',
    case when v_n = rows_before + 3 then 'PASS' else 'FAIL' end, rows_before, rows_before + 3, v_n);

  pass := (length(r) - length(replace(r, E'\nPASS |', ''))) / length(E'\nPASS |');
  fail := (length(r) - length(replace(r, E'\nFAIL |', ''))) / length(E'\nFAIL |');
  raise exception E'ROLLBACK: dry run complete. PASS=% FAIL=%\n%', pass, fail, r;
end
$t$;
