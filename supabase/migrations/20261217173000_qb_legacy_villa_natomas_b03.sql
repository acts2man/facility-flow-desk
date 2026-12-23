-- QuickBooks legacy import, Villa Natomas Elderly Care (CRM LLC-0011, home #19): five former residents who are in
-- QuickBooks but not in the CRM. Batch QB-LEGACY-2026-12-LLC0011-P3-B03.
-- Each is a new INACTIVE legacy resident (placeholder initials; real names are filled afterwards by one exact-id update,
-- so they never appear in this public repository; no DOB in QuickBooks, so 1901-01-01 stays), stay history #1 at home #19,
-- one ended private-pay profile, and the QuickBooks invoices and payments:
--   S.P.: 8 invoices $37,740.00 (9 lines), 8 payment rows $37,740.00, open balance $0.00.
--   S.M.: 1 invoices $5,000.00 (1 lines), 1 payment rows $5,000.00, open balance $0.00.
--   M.P.: 3 invoices $11,917.00 (3 lines), 3 payment rows $11,917.00, open balance $0.00.
--   N.H.: 2 invoices $10,000.00 (2 lines), 2 payment rows $10,000.00, open balance $0.00.
--   L.S.: 3 invoices $6,514.00 (6 lines), 3 payment rows $6,514.00, open balance $0.00.
-- Left out: ten $0.00 invoices; one former resident whose only charged invoice QuickBooks cleared with an "adjust balance
-- for deletion" credit memo, and one whose identity is not yet confirmed (both held for the accountant). No write-offs.
-- Nothing here bills, schedules or emails. No assignment, bed or occupancy row. Each block is guarded and all-or-nothing:
-- any existing id, name fingerprint, invoice number or QuickBooks payment id, or any post-check mismatch, rolls that block
-- back with a WARNING (never fails the deploy; re-running writes nothing). Proof: local Postgres 16 runs (b03/migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B03';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '1f82c593-58aa-5472-b2bf-abb019d0c2c4';
  v_stay uuid := '8e126327-de58-561e-a3a1-6377e7744436';
  v_bp uuid := '9b79b961-e4e2-5701-8527-781546b03f4c';
  v_pa uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';
  v_cu uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 20';
  j_inv jsonb := '[{"leg": "273001", "num": "273001-SP", "dt": "2022-01-20", "due": "2022-02-01", "ps": "2022-02-01", "pe": "2022-02-28", "tot": 4700, "paid": 4700, "wo": 0, "st": "paid", "qid": "134", "lf": false, "ln": "QB invoice 273001 (id 134). Paid in full in QuickBooks. QuickBooks shows the number with commas (273,001)."}, {"leg": "273002", "num": "273002-SP", "dt": "2022-02-22", "due": "2022-03-01", "ps": "2022-03-01", "pe": "2022-03-31", "tot": 4700, "paid": 4700, "wo": 0, "st": "paid", "qid": "148", "lf": false, "ln": "QB invoice 273002 (id 148). Paid in full in QuickBooks. QuickBooks shows the number with commas (273,002)."}, {"leg": "273003", "num": "273003-SP", "dt": "2022-03-22", "due": "2022-04-01", "ps": "2022-04-01", "pe": "2022-04-30", "tot": 4700, "paid": 4700, "wo": 0, "st": "paid", "qid": "164", "lf": false, "ln": "QB invoice 273003 (id 164). Paid in full in QuickBooks. QuickBooks shows the number with commas (273,003)."}, {"leg": "273004", "num": "273004-SP", "dt": "2022-04-22", "due": "2022-05-01", "ps": "2022-05-01", "pe": "2022-05-31", "tot": 4700, "paid": 4700, "wo": 0, "st": "paid", "qid": "176", "lf": false, "ln": "QB invoice 273004 (id 176). Paid in full in QuickBooks. QuickBooks also has a $0.00 invoice with the same number 273,004 (id 166, December 2-31 2021, paid outside QuickBooks); that one is not imported. QuickBooks shows the number with commas (273,004)."}, {"leg": "273005", "num": "273005-SP", "dt": "2022-05-26", "due": "2022-06-01", "ps": "2022-06-01", "pe": "2022-06-30", "tot": 4840, "paid": 4840, "wo": 0, "st": "paid", "qid": "186", "lf": false, "ln": "QB invoice 273005 (id 186). Paid in full in QuickBooks. QuickBooks shows the number with commas (273,005)."}, {"leg": "273006", "num": "273006-SP", "dt": "2022-06-26", "due": "2022-07-01", "ps": "2022-07-01", "pe": "2022-07-31", "tot": 4700, "paid": 4700, "wo": 0, "st": "paid", "qid": "196", "lf": false, "ln": "QB invoice 273006 (id 196). Paid in full in QuickBooks. QuickBooks shows the number with commas (273,006)."}, {"leg": "273007", "num": "273007-SP", "dt": "2022-07-26", "due": "2022-08-01", "ps": "2022-08-01", "pe": "2022-08-31", "tot": 4700, "paid": 4700, "wo": 0, "st": "paid", "qid": "202", "lf": false, "ln": "QB invoice 273007 (id 202). Paid in full in QuickBooks. QuickBooks shows the number with commas (273,007)."}, {"leg": "273008", "num": "273008-SP", "dt": "2022-08-24", "due": "2022-09-01", "ps": "2022-09-01", "pe": "2022-09-30", "tot": 4700, "paid": 4700, "wo": 0, "st": "paid", "qid": "206", "lf": false, "ln": "QB invoice 273008 (id 206). Paid in full in QuickBooks. QuickBooks shows the number with commas (273,008)."}]'::jsonb;
  j_line jsonb := '[{"leg": "273001", "d": "Assisted Living - full time care and supervision according to care plan - Feb 1-28, 2022", "ct": "room_and_board", "q": 1, "u": 4700, "a": 4700, "ps": "2022-02-01", "pe": "2022-02-28"}, {"leg": "273002", "d": "Assisted Living - full time care and supervision according to care plan - Mar 1-31, 2022", "ct": "room_and_board", "q": 1, "u": 4700, "a": 4700, "ps": "2022-03-01", "pe": "2022-03-31"}, {"leg": "273003", "d": "Assisted Living - full time care and supervision according to care plan - Apr 1-30, 2022", "ct": "room_and_board", "q": 1, "u": 4700, "a": 4700, "ps": "2022-04-01", "pe": "2022-04-30"}, {"leg": "273004", "d": "Assisted Living - full time care and supervision according to care plan - May 1-31, 2022", "ct": "room_and_board", "q": 1, "u": 4700, "a": 4700, "ps": "2022-05-01", "pe": "2022-05-31"}, {"leg": "273005", "d": "Assisted Living - full time care and supervision according to care plan - Jun 1-30, 2022", "ct": "room_and_board", "q": 1, "u": 4700, "a": 4700, "ps": "2022-06-01", "pe": "2022-06-30"}, {"leg": "273005", "d": "Facility toilet repair (QB line, as billed)", "ct": "other", "q": 1, "u": 140, "a": 140, "ps": "2022-06-01", "pe": "2022-06-30"}, {"leg": "273006", "d": "Assisted Living - full time care and supervision according to care plan - Jul 1-31, 2022", "ct": "room_and_board", "q": 1, "u": 4700, "a": 4700, "ps": "2022-07-01", "pe": "2022-07-31"}, {"leg": "273007", "d": "Assisted Living - full time care and supervision according to care plan - Aug 1-31, 2022 (QB: \"August 1-30, 2022\")", "ct": "room_and_board", "q": 1, "u": 4700, "a": 4700, "ps": "2022-08-01", "pe": "2022-08-31"}, {"leg": "273008", "d": "Assisted Living - full time care and supervision according to care plan - Sep 1-30, 2022", "ct": "room_and_board", "q": 1, "u": 4700, "a": 4700, "ps": "2022-09-01", "pe": "2022-09-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "136", "leg": "273001", "a": 4700, "d": "2022-02-03", "m": "credit_card", "ref": "124976", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "152", "leg": "273002", "a": 4700, "d": "2022-03-01", "m": "ach", "ref": "106-501", "n": "QuickBooks Payments (bank) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "167", "leg": "273003", "a": 4700, "d": "2022-04-02", "m": "credit_card", "ref": "03412C", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "177", "leg": "273004", "a": 4700, "d": "2022-05-03", "m": "credit_card", "ref": "06640C", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "187", "leg": "273005", "a": 4840, "d": "2022-06-01", "m": "credit_card", "ref": "08450C", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "197", "leg": "273006", "a": 4700, "d": "2022-07-01", "m": "credit_card", "ref": "06025C", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "443", "leg": "273007", "a": 4700, "d": "2022-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $9,400.00 dated 12/31/2022 to Undeposited Funds (QB memo: already paid according to sheets 2022), applied to 2 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "443", "leg": "273008", "a": 4700, "d": "2022-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $9,400.00 dated 12/31/2022 to Undeposited Funds (QB memo: already paid according to sheets 2022), applied to 2 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='s.|p.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('025c068f86b048f77fadaf10530fea82','b7c8bbbef1374e5859e541e2ba7797ab','8a09f9ee58f3dc035b64a1c4b7fac893','463b20bb947e0588f171bc045f744c3f')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'S.', 'P.', '1901-01-01', 's.|p.|1901-01-01', 'discharged', v_llc, '2021-12-02', '2022-09-30',
          'Former resident, created from the QuickBooks legacy import. move-in 12/02/2021 per QB $0.00 invoice 273,004 (December 2-31 2021, "Paid Portion"; December 2021 and January 2022 are $0.00 QB invoices paid outside QuickBooks, left out); last billed day 09/30/2022 (QB invoice 273,008, September 2022) - discharge date inferred from billing.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2021-12-02', '2022-09-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 12/02/2021 per QB $0.00 invoice 273,004 (December 2-31 2021, "Paid Portion"; December 2021 and January 2022 are $0.00 QB invoices paid outside QuickBooks, left out); last billed day 09/30/2022 (QB invoice 273,008, September 2022) - discharge date inferred from billing.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Full Private Pay)', 'private_pay_full_private_pay', 'private_pay', 'monthly', 4700, 'net_15', '2021-12-02', '2022-09-30', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 20). Private Pay (Full); monthly rate 4,700.00. Never billed by the CRM.');

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,v_cu,v_res,v_bp,v_pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,x.lf,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,lf boolean,ln text) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.leg)::uuid,v_cu,v_res,v_pa,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||' | '||x.n,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date,m text,ref text,n text);

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and b.payer_alias_id<>i.payer_alias_id),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.payer_alias_id<>i.payer_alias_id),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 8 or (v_out->>'inv_total')::numeric <> 37740 or (v_out->>'pay_total')::numeric <> 37740
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'line_total')::numeric <> 37740 or (v_out->>'line_count')::int <> 9 or (v_out->>'pay_count')::int <> 8
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import S.P. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import S.P. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B03';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '341ff2d9-df1b-5ad0-8b38-9b95928c0d22';
  v_stay uuid := '10777edd-9716-596b-80f0-f295042bd757';
  v_bp uuid := '591733b5-ca22-5f57-8105-4318faa6e0b7';
  v_pa uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';
  v_cu uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 21';
  j_inv jsonb := '[{"leg": "316002", "num": "316002-SM", "dt": "2022-07-26", "due": "2022-08-01", "ps": "2022-08-01", "pe": "2022-08-31", "tot": 5000, "paid": 5000, "wo": 0, "st": "paid", "qid": "203", "lf": false, "ln": "QB invoice 316002 (id 203). Paid in full in QuickBooks. QuickBooks shows the number with commas (316,002)."}]'::jsonb;
  j_line jsonb := '[{"leg": "316002", "d": "Private Room - With Level of Care - Aug 1-31, 2022 (QB: \"August 1-30, 2022\")", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2022-08-01", "pe": "2022-08-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "445", "leg": "316002", "a": 5000, "d": "2022-12-31", "m": "other", "ref": "", "n": "QuickBooks payment of $5,000.00 dated 12/31/2022 to Undeposited Funds (QB memo: already paid according to sheets 2022); no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='sh.|mo.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('e4bea995e68cbfdb148700f1ba2cb3a7','4772f8fbaaeec8dbf301f8e90a13f7a4')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Sh.', 'Mo.', '1901-01-01', 'sh.|mo.|1901-01-01', 'discharged', v_llc, '2022-08-01', '2022-08-31',
          'Former resident, created from the QuickBooks legacy import. stay dates INFERRED from the only QB invoice, 316,002 (August 2022; QB message "August 1-30, 2022").', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2022-08-01', '2022-08-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). stay dates INFERRED from the only QB invoice, 316,002 (August 2022; QB message "August 1-30, 2022").');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Full Private Pay)', 'private_pay_full_private_pay', 'private_pay', 'monthly', 5000, 'net_15', '2022-08-01', '2022-08-31', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 21). Private Pay (Full); monthly rate 5,000.00. Never billed by the CRM.');

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,v_cu,v_res,v_bp,v_pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,x.lf,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,lf boolean,ln text) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.leg)::uuid,v_cu,v_res,v_pa,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||' | '||x.n,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date,m text,ref text,n text);

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and b.payer_alias_id<>i.payer_alias_id),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.payer_alias_id<>i.payer_alias_id),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 5000 or (v_out->>'pay_total')::numeric <> 5000
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'line_total')::numeric <> 5000 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import S.M. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import S.M. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B03';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'a2a21628-1330-5f00-8994-2434ad94af7b';
  v_stay uuid := 'fa014382-2e6c-5255-9000-04fc370cee60';
  v_bp uuid := '560e18a7-bccf-5772-9ddd-b6632626cc19';
  v_pa uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';
  v_cu uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 22';
  j_inv jsonb := '[{"leg": "427000", "num": "427000-MP", "dt": "2022-08-27", "due": "2022-09-01", "ps": "2022-08-27", "pe": "2022-08-31", "tot": 917, "paid": 917, "wo": 0, "st": "paid", "qid": "208", "lf": false, "ln": "QB invoice 427000 (id 208). Paid in full in QuickBooks. QuickBooks shows the number with commas (427,000)."}, {"leg": "427003", "num": "427003-MP", "dt": "2022-10-23", "due": "2022-11-01", "ps": "2022-11-01", "pe": "2022-11-30", "tot": 5500, "paid": 5500, "wo": 0, "st": "paid", "qid": "213", "lf": false, "ln": "QB invoice 427003 (id 213). Paid in full in QuickBooks. QuickBooks shows the number with commas (427,003)."}, {"leg": "427004", "num": "427004-MP", "dt": "2022-11-17", "due": "2022-12-17", "ps": "2022-12-01", "pe": "2022-12-31", "tot": 5500, "paid": 5500, "wo": 0, "st": "paid", "qid": "217", "lf": false, "ln": "QB invoice 427004 (id 217). Paid in full in QuickBooks. QuickBooks shows the number with commas (427,004)."}]'::jsonb;
  j_line jsonb := '[{"leg": "427000", "d": "Private Room - With Level of Care - Aug 27-31, 2022 (prorated)", "ct": "room_and_board", "q": 1, "u": 917, "a": 917, "ps": "2022-08-27", "pe": "2022-08-31"}, {"leg": "427003", "d": "Private Room - With Level of Care - Nov 1-30, 2022", "ct": "room_and_board", "q": 1, "u": 5500, "a": 5500, "ps": "2022-11-01", "pe": "2022-11-30"}, {"leg": "427004", "d": "Private Room - With Level of Care - Dec 1-31, 2022", "ct": "room_and_board", "q": 1, "u": 5500, "a": 5500, "ps": "2022-12-01", "pe": "2022-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "441", "leg": "427000", "a": 917, "d": "2022-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $11,917.00 dated 12/31/2022 to Undeposited Funds (QB memo: already paid according to sheets), applied to 3 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "441", "leg": "427003", "a": 5500, "d": "2022-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $11,917.00 dated 12/31/2022 to Undeposited Funds (QB memo: already paid according to sheets), applied to 3 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "441", "leg": "427004", "a": 5500, "d": "2022-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $11,917.00 dated 12/31/2022 to Undeposited Funds (QB memo: already paid according to sheets), applied to 3 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='mi.|pe.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('ddc0eff83ffc2c07b57cb218b1f251d3','20c4e8af9540a9db3510a78b4d453a81','9a31ed61565bcb0a8394d332a4b0ba39','68f77c7078029b752e0fa1df613f3e89')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Mi.', 'Pe.', '1901-01-01', 'mi.|pe.|1901-01-01', 'discharged', v_llc, '2022-08-27', '2022-12-31',
          'Former resident, created from the QuickBooks legacy import. move-in 08/27/2022 per QB invoice 427,000 (prorated August 27-31 2022); last billed day 12/31/2022 (QB invoice 427,004, December 2022) - discharge date inferred from billing. September 2022 is a $0.00 QB invoice (427,001, "Paid Portion"), left out; QuickBooks has no invoice for October 2022.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2022-08-27', '2022-12-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 08/27/2022 per QB invoice 427,000 (prorated August 27-31 2022); last billed day 12/31/2022 (QB invoice 427,004, December 2022) - discharge date inferred from billing. September 2022 is a $0.00 QB invoice (427,001, "Paid Portion"), left out; QuickBooks has no invoice for October 2022.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Full Private Pay)', 'private_pay_full_private_pay', 'private_pay', 'monthly', 5500, 'net_15', '2022-08-27', '2022-12-31', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 22). Private Pay (Full); monthly rate 5,500.00. Never billed by the CRM.');

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,v_cu,v_res,v_bp,v_pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,x.lf,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,lf boolean,ln text) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.leg)::uuid,v_cu,v_res,v_pa,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||' | '||x.n,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date,m text,ref text,n text);

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and b.payer_alias_id<>i.payer_alias_id),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.payer_alias_id<>i.payer_alias_id),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 11917 or (v_out->>'pay_total')::numeric <> 11917
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'line_total')::numeric <> 11917 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import M.P. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import M.P. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B03';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'f99e0f63-42e1-5396-a23c-3c9f1ef5b9b7';
  v_stay uuid := '9de4a723-4004-57cb-a952-4e8eb21a312f';
  v_bp uuid := 'c232a0d1-2c3c-5e12-8ffb-178ddbe49c95';
  v_pa uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';
  v_cu uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 23';
  j_inv jsonb := '[{"leg": "462006", "num": "462006-NH", "dt": "2023-03-17", "due": "2023-04-01", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 5000, "paid": 5000, "wo": 0, "st": "paid", "qid": "261", "lf": false, "ln": "QB invoice 462006 (id 261). Paid in full in QuickBooks. QuickBooks shows the number with commas (462,006)."}, {"leg": "462007", "num": "462007-NH", "dt": "2023-04-24", "due": "2023-05-01", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 5000, "paid": 5000, "wo": 0, "st": "paid", "qid": "267", "lf": false, "ln": "QB invoice 462007 (id 267). Paid in full in QuickBooks. QuickBooks shows the number with commas (462,007)."}]'::jsonb;
  j_line jsonb := '[{"leg": "462006", "d": "Private Room - With Level of Care - Apr 1-30, 2023", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2023-04-01", "pe": "2023-04-30"}, {"leg": "462007", "d": "Private Room - With Level of Care - May 2023 (QB service date 05/01/2023)", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2023-05-01", "pe": "2023-05-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "442", "leg": "462006", "a": 5000, "d": "2023-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $10,000.00 dated 12/31/2023 to Undeposited Funds (QB memo: already paid according to sheets 2022), applied to 2 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "442", "leg": "462007", "a": 5000, "d": "2023-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $10,000.00 dated 12/31/2023 to Undeposited Funds (QB memo: already paid according to sheets 2022), applied to 2 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='n.|h.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('6749ba12d695dc7476b1b0e9ea1c1c3a')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'N.', 'H.', '1901-01-01', 'n.|h.|1901-01-01', 'discharged', v_llc, '2022-10-02', '2023-05-31',
          'Former resident, created from the QuickBooks legacy import. move-in 10/02/2022 per QB $0.00 invoice 462,000 (dated 10/02/2022, message "October 2-31"); October 2022 - March 2023 are $0.00 QB invoices ("Paid Portion", paid outside QuickBooks), left out; last billed day 05/31/2023 (QB invoice 462,007, May 2023) - discharge date inferred from billing.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2022-10-02', '2023-05-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 10/02/2022 per QB $0.00 invoice 462,000 (dated 10/02/2022, message "October 2-31"); October 2022 - March 2023 are $0.00 QB invoices ("Paid Portion", paid outside QuickBooks), left out; last billed day 05/31/2023 (QB invoice 462,007, May 2023) - discharge date inferred from billing.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Full Private Pay)', 'private_pay_full_private_pay', 'private_pay', 'monthly', 5000, 'net_15', '2022-10-02', '2023-05-31', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 23). Private Pay (Full); monthly rate 5,000.00. Never billed by the CRM.');

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,v_cu,v_res,v_bp,v_pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,x.lf,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,lf boolean,ln text) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.leg)::uuid,v_cu,v_res,v_pa,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||' | '||x.n,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date,m text,ref text,n text);

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and b.payer_alias_id<>i.payer_alias_id),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.payer_alias_id<>i.payer_alias_id),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 10000 or (v_out->>'pay_total')::numeric <> 10000
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'line_total')::numeric <> 10000 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import N.H. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import N.H. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B03';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'b7c6b353-073c-583c-b98a-7774886b8d3a';
  v_stay uuid := 'eb587faa-8245-5936-bfc3-b5db9b9d6468';
  v_bp uuid := 'bebfc5ab-6491-5bbc-8192-edba2f29aa7d';
  v_pa uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';
  v_cu uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 25';
  j_inv jsonb := '[{"leg": "485000", "num": "485000-LS", "dt": "2022-11-30", "due": "2022-11-30", "ps": "2022-11-29", "pe": "2022-11-30", "tot": 300, "paid": 300, "wo": 0, "st": "paid", "qid": "219", "lf": false, "ln": "QB invoice 485000 (id 219). Paid in full in QuickBooks. QuickBooks shows the number with commas (485,000)."}, {"leg": "485001", "num": "485001-LS", "dt": "2022-11-30", "due": "2022-12-01", "ps": "2022-12-01", "pe": "2022-12-31", "tot": 4129, "paid": 4129, "wo": 0, "st": "paid", "qid": "220", "lf": false, "ln": "QB invoice 485001 (id 220). Paid in full in QuickBooks. QuickBooks shows the number with commas (485,001)."}, {"leg": "485002", "num": "485002-LS", "dt": "2022-12-13", "due": "2023-01-01", "ps": "2023-01-01", "pe": "2023-01-13", "tot": 2085, "paid": 2085, "wo": 0, "st": "paid", "qid": "227", "lf": false, "ln": "QB invoice 485002 (id 227). Paid in full in QuickBooks. QuickBooks shows the number with commas (485,002)."}]'::jsonb;
  j_line jsonb := '[{"leg": "485000", "d": "Private Room - With Level of Care - Nov 29-30, 2022 (prorated)", "ct": "room_and_board", "q": 1, "u": 300, "a": 300, "ps": "2022-11-29", "pe": "2022-11-30"}, {"leg": "485001", "d": "Private Room - With Level of Care - Dec 1-31, 2022", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2022-12-01", "pe": "2022-12-31"}, {"leg": "485001", "d": "Bed hold deposit (QB \"Paid Portion\" line, as billed)", "ct": "credit", "q": 1, "u": -500, "a": -500, "ps": "2022-12-01", "pe": "2022-12-31"}, {"leg": "485001", "d": "Online payment 3% fee (QB line: 3% of $4,300)", "ct": "other", "q": 1, "u": 129, "a": 129, "ps": "2022-12-01", "pe": "2022-12-31"}, {"leg": "485002", "d": "Private Room - With Level of Care - Jan 1-13, 2023 (prorated; QB message says \"January 1-13, 2022\")", "ct": "room_and_board", "q": 1, "u": 1950, "a": 1950, "ps": "2023-01-01", "pe": "2023-01-13"}, {"leg": "485002", "d": "Online payment 3% fee for December (QB line)", "ct": "other", "q": 1, "u": 135, "a": 135, "ps": "2023-01-01", "pe": "2023-01-13"}]'::jsonb;
  j_pay jsonb := '[{"qb": "221", "leg": "485000", "a": 300, "d": "2022-12-01", "m": "credit_card", "ref": "01430D", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "222", "leg": "485001", "a": 4129, "d": "2022-12-02", "m": "credit_card", "ref": "04287D", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "236", "leg": "485002", "a": 2085, "d": "2022-12-26", "m": "credit_card", "ref": "06245D", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='ld.|sm.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('e0b6c6ed70a9ef84905cb38fb8dda9ba')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Ld.', 'Sm.', '1901-01-01', 'ld.|sm.|1901-01-01', 'discharged', v_llc, '2022-11-29', '2023-01-13',
          'Former resident, created from the QuickBooks legacy import. move-in 11/29/2022 per QB invoice 485,000 (prorated November 29-30 2022); last billed day 01/13/2023 (QB invoice 485,002, "January 1-13" - the QB message says 2022, the invoice is dated 12/13/2022, so January 2023) - discharge date inferred from billing.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2022-11-29', '2023-01-13', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 11/29/2022 per QB invoice 485,000 (prorated November 29-30 2022); last billed day 01/13/2023 (QB invoice 485,002, "January 1-13" - the QB message says 2022, the invoice is dated 12/13/2022, so January 2023) - discharge date inferred from billing.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Full Private Pay)', 'private_pay_full_private_pay', 'private_pay', 'monthly', 4500, 'net_15', '2022-11-29', '2023-01-13', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 25). Private Pay (Full); monthly rate 4,500.00. Never billed by the CRM.');

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,v_cu,v_res,v_bp,v_pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,x.lf,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,lf boolean,ln text) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.leg)::uuid,v_cu,v_res,v_pa,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||' | '||x.n,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date,m text,ref text,n text);

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and b.payer_alias_id<>i.payer_alias_id),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.payer_alias_id<>i.payer_alias_id),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 6514 or (v_out->>'pay_total')::numeric <> 6514
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'line_total')::numeric <> 6514 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import L.S. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import L.S. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
