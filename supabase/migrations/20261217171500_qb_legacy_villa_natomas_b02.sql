-- QuickBooks legacy import, Villa Natomas Elderly Care (CRM LLC-0011, home #19): seven former residents who are in
-- QuickBooks but not in the CRM. Batch QB-LEGACY-2026-12-LLC0011-P3-B02.
-- Each is a new INACTIVE legacy resident (placeholder initials; real names are filled afterwards by one exact-id update,
-- so they never appear in this public repository; no DOB in QuickBooks, so 1901-01-01 stays), stay history #1 at home #19,
-- one ended private-pay profile, and the QuickBooks invoices and payments:
--   C.K.: 3 invoices $6,100.00 (3 lines), 3 payment rows $6,100.00, open balance $0.00.
--   M.K.: 13 invoices $34,511.37 (15 lines), 13 payment rows $34,511.37, open balance $0.00.
--   D.T.: 1 invoices $665.00 (1 lines), 1 payment rows $665.00, open balance $0.00.
--   A.L.M.: 3 invoices $12,045.00 (3 lines), 3 payment rows $12,045.00, open balance $0.00.
--   E.V.: 4 invoices $13,455.00 (4 lines), 4 payment rows $13,455.00, open balance $0.00.
--   E.M.: 5 invoices $7,000.00 (5 lines), 5 payment rows $7,000.00, open balance $0.00.
--   B.M.: 1 invoices $940.00 (1 lines), 1 payment rows $940.00, open balance $0.00.
-- Left out: five $0.00 invoices; eight invoices of E.M. ($23,768.00, another payer) that QuickBooks cleared with an
-- "adjust balance for deletion" credit memo (held for the accountant). No write-offs in this batch.
-- Nothing here bills, schedules or emails. No assignment, bed or occupancy row. Each block is guarded and all-or-nothing:
-- any existing id, name fingerprint, invoice number or QuickBooks payment id, or any post-check mismatch, rolls that block
-- back with a WARNING (never fails the deploy; re-running writes nothing). Proof: local Postgres 16 runs (b02/migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B02';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '9fb8542c-1217-593a-96a7-5f7de180c0f3';
  v_stay uuid := '77ed69b3-4f79-58a9-b84e-23ec5579cf4b';
  v_bp uuid := '2b04f301-20f9-5cda-8ba8-eb014225df4b';
  v_pa uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';
  v_cu uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 8';
  j_inv jsonb := '[{"leg": "60019", "num": "60019-CK", "dt": "2021-05-20", "due": "2021-06-01", "ps": "2021-04-30", "pe": "2021-04-30", "tot": 100, "paid": 100, "wo": 0, "st": "paid", "qid": "20", "lf": false, "ln": "QB invoice 60019 (id 20). Paid in full in QuickBooks."}, {"leg": "60021", "num": "60021-CK", "dt": "2021-05-20", "due": "2021-06-01", "ps": "2021-06-01", "pe": "2021-06-30", "tot": 3000, "paid": 3000, "wo": 0, "st": "paid", "qid": "22", "lf": false, "ln": "QB invoice 60021 (id 22). Paid in full in QuickBooks."}, {"leg": "60031", "num": "60031-CK", "dt": "2021-06-20", "due": "2021-07-01", "ps": "2021-07-01", "pe": "2021-07-31", "tot": 3000, "paid": 3000, "wo": 0, "st": "paid", "qid": "32", "lf": false, "ln": "QB invoice 60031 (id 32). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"leg": "60019", "d": "Private Room - With Level of Care - Apr 30, 2021 (prorated, 1 day)", "ct": "room_and_board", "q": 1, "u": 100, "a": 100, "ps": "2021-04-30", "pe": "2021-04-30"}, {"leg": "60021", "d": "Private Room - With Level of Care - Jun 1-30, 2021", "ct": "room_and_board", "q": 1, "u": 3000, "a": 3000, "ps": "2021-06-01", "pe": "2021-06-30"}, {"leg": "60031", "d": "Private Room - With Level of Care - Jul 1-31, 2021", "ct": "room_and_board", "q": 1, "u": 3000, "a": 3000, "ps": "2021-07-01", "pe": "2021-07-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "399", "leg": "60019", "a": 100, "d": "2021-05-01", "m": "other", "ref": "", "n": "One QuickBooks payment of $6,100.00 dated 05/01/2021 to Undeposited Funds, applied to 3 invoices; no payment method; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "399", "leg": "60021", "a": 3000, "d": "2021-05-01", "m": "other", "ref": "", "n": "One QuickBooks payment of $6,100.00 dated 05/01/2021 to Undeposited Funds, applied to 3 invoices; no payment method; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "399", "leg": "60031", "a": 3000, "d": "2021-05-01", "m": "other", "ref": "", "n": "One QuickBooks payment of $6,100.00 dated 05/01/2021 to Undeposited Funds, applied to 3 invoices; no payment method; entered in QuickBooks 10/18/2023 (catch-up entry)"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='c.|k.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('4ea5a8100bf051f3fbab514c35a010b7')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'C.', 'K.', '1901-01-01', 'c.|k.|1901-01-01', 'discharged', v_llc, '2021-04-30', '2021-07-31',
          'Former resident, created from the QuickBooks legacy import. move-in 04/30/2021 per QB invoice 60019 (prorated for April 30, 2021); last billed day 07/31/2021 (QB invoice 60031, July 2021) - discharge date inferred from billing. May 2021 is a $0.00 QB invoice (60020, "had been paid"), left out.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2021-04-30', '2021-07-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 04/30/2021 per QB invoice 60019 (prorated for April 30, 2021); last billed day 07/31/2021 (QB invoice 60031, July 2021) - discharge date inferred from billing. May 2021 is a $0.00 QB invoice (60020, "had been paid"), left out.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Full Private Pay)', 'private_pay_full_private_pay', 'private_pay', 'monthly', 3000, 'net_15', '2021-04-30', '2021-07-31', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 8). Private Pay (Full); monthly rate 3,000.00. Never billed by the CRM.');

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
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 6100 or (v_out->>'pay_total')::numeric <> 6100
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'line_total')::numeric <> 6100 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import C.K. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import C.K. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B02';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '3dd9fb09-539a-5b1f-aa6e-451563bf1498';
  v_stay uuid := 'ff26e040-c38d-5126-bd2b-70326e32ceb8';
  v_bp uuid := 'df5263a5-17d1-58af-9996-b36c97ba7413';
  v_pa uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';
  v_cu uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 9';
  j_inv jsonb := '[{"leg": "60022", "num": "60022-MK", "dt": "2021-05-20", "due": "2021-06-01", "ps": "2021-04-14", "pe": "2021-04-30", "tot": 2720, "paid": 2720, "wo": 0, "st": "paid", "qid": "23", "lf": false, "ln": "QB invoice 60022 (id 23). Paid in full in QuickBooks."}, {"leg": "60023", "num": "60023-MK", "dt": "2021-05-20", "due": "2021-06-01", "ps": "2021-05-01", "pe": "2021-05-31", "tot": 4800, "paid": 4800, "wo": 0, "st": "paid", "qid": "24", "lf": false, "ln": "QB invoice 60023 (id 24). Paid in full in QuickBooks."}, {"leg": "60024", "num": "60024-MK", "dt": "2021-05-20", "due": "2021-06-01", "ps": "2021-06-01", "pe": "2021-06-30", "tot": 4800, "paid": 4800, "wo": 0, "st": "paid", "qid": "25", "lf": false, "ln": "QB invoice 60024 (id 25). Paid in full in QuickBooks."}, {"leg": "60026", "num": "60026-MK", "dt": "2021-06-20", "due": "2021-07-01", "ps": "2021-07-01", "pe": "2021-07-31", "tot": 4800, "paid": 4800, "wo": 0, "st": "paid", "qid": "27", "lf": false, "ln": "QB invoice 60026 (id 27). Paid in full in QuickBooks."}, {"leg": "60032", "num": "60032-MK", "dt": "2021-07-20", "due": "2021-08-01", "ps": "2021-08-01", "pe": "2021-08-31", "tot": 755.89, "paid": 755.89, "wo": 0, "st": "paid", "qid": "33", "lf": false, "ln": "QB invoice 60032 (id 33). Paid in full in QuickBooks."}, {"leg": "60039", "num": "60039-MK", "dt": "2021-08-13", "due": "2021-08-13", "ps": "2021-07-01", "pe": "2021-07-31", "tot": 1117.37, "paid": 1117.37, "wo": 0, "st": "paid", "qid": "41", "lf": false, "ln": "QB invoice 60039 (id 41). Paid in full in QuickBooks."}, {"leg": "60040", "num": "60040-MK", "dt": "2021-08-13", "due": "2021-08-13", "ps": "2021-08-01", "pe": "2021-08-31", "tot": 1117.37, "paid": 1117.37, "wo": 0, "st": "paid", "qid": "42", "lf": false, "ln": "QB invoice 60040 (id 42). Paid in full in QuickBooks."}, {"leg": "1200000", "num": "1200000-MK", "dt": "2021-08-20", "due": "2021-09-01", "ps": "2021-09-01", "pe": "2021-09-30", "tot": 3683, "paid": 3683, "wo": 0, "st": "paid", "qid": "51", "lf": false, "ln": "QB invoice 1200000 (id 51). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,200,000)."}, {"leg": "1200001", "num": "1200001-MK", "dt": "2021-08-20", "due": "2021-09-01", "ps": "2021-09-01", "pe": "2021-09-30", "tot": 1117.37, "paid": 1117.37, "wo": 0, "st": "paid", "qid": "52", "lf": false, "ln": "QB invoice 1200001 (id 52). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,200,001)."}, {"leg": "1200002", "num": "1200002-MK", "dt": "2021-09-22", "due": "2021-10-01", "ps": "2021-10-01", "pe": "2021-10-31", "tot": 3683, "paid": 3683, "wo": 0, "st": "paid", "qid": "67", "lf": false, "ln": "QB invoice 1200002 (id 67). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,200,002)."}, {"leg": "1200003", "num": "1200003-MK", "dt": "2021-09-22", "due": "2021-10-01", "ps": "2021-10-01", "pe": "2021-10-31", "tot": 1117.37, "paid": 1117.37, "wo": 0, "st": "paid", "qid": "68", "lf": false, "ln": "QB invoice 1200003 (id 68). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,200,003)."}, {"leg": "1200004", "num": "1200004-MK", "dt": "2021-10-22", "due": "2021-11-01", "ps": "2021-11-01", "pe": "2021-11-30", "tot": 3683, "paid": 3683, "wo": 0, "st": "paid", "qid": "80", "lf": false, "ln": "QB invoice 1200004 (id 80). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,200,004)."}, {"leg": "1200005", "num": "1200005-MK", "dt": "2021-10-22", "due": "2021-11-01", "ps": "2021-11-01", "pe": "2021-11-30", "tot": 1117, "paid": 1117, "wo": 0, "st": "paid", "qid": "81", "lf": false, "ln": "QB invoice 1200005 (id 81). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,200,005)."}]'::jsonb;
  j_line jsonb := '[{"leg": "60022", "d": "Private Room - With Level of Care - Apr 14-30, 2021 (prorated)", "ct": "room_and_board", "q": 1, "u": 2720, "a": 2720, "ps": "2021-04-14", "pe": "2021-04-30"}, {"leg": "60023", "d": "Private Room - With Level of Care - May 1-31, 2021", "ct": "room_and_board", "q": 1, "u": 4800, "a": 4800, "ps": "2021-05-01", "pe": "2021-05-31"}, {"leg": "60024", "d": "Private Room - With Level of Care - Jun 1-30, 2021", "ct": "room_and_board", "q": 1, "u": 4800, "a": 4800, "ps": "2021-06-01", "pe": "2021-06-30"}, {"leg": "60026", "d": "Private Room - With Level of Care - Jul 1-31, 2021", "ct": "room_and_board", "q": 1, "u": 4800, "a": 4800, "ps": "2021-07-01", "pe": "2021-07-31"}, {"leg": "60032", "d": "Private Room - With Level of Care - Aug 1-31, 2021", "ct": "room_and_board", "q": 1, "u": 4800, "a": 4800, "ps": "2021-08-01", "pe": "2021-08-31"}, {"leg": "60032", "d": "Paid portion by sister (QB line, as billed)", "ct": "credit", "q": 1, "u": -2926.74, "a": -2926.74, "ps": "2021-08-01", "pe": "2021-08-31"}, {"leg": "60032", "d": "Paid portion by sister (QB line, as billed)", "ct": "credit", "q": 1, "u": -1117.37, "a": -1117.37, "ps": "2021-08-01", "pe": "2021-08-31"}, {"leg": "60039", "d": "Private Room - With Level of Care - Jul 1-31, 2021 (portion billed separately; QB invoice 60039)", "ct": "room_and_board", "q": 1, "u": 1117.37, "a": 1117.37, "ps": "2021-07-01", "pe": "2021-07-31"}, {"leg": "60040", "d": "Private Room - With Level of Care - Aug 1-31, 2021 (portion billed separately; QB invoice 60040)", "ct": "room_and_board", "q": 1, "u": 1117.37, "a": 1117.37, "ps": "2021-08-01", "pe": "2021-08-31"}, {"leg": "1200000", "d": "Private Room - With Level of Care - Sep 1-30, 2021 (portion)", "ct": "room_and_board", "q": 1, "u": 3683, "a": 3683, "ps": "2021-09-01", "pe": "2021-09-30"}, {"leg": "1200001", "d": "Private Room - With Level of Care - Sep 1-30, 2021 (portion)", "ct": "room_and_board", "q": 1, "u": 1117.37, "a": 1117.37, "ps": "2021-09-01", "pe": "2021-09-30"}, {"leg": "1200002", "d": "Private Room - With Level of Care - Oct 1-31, 2021 (portion)", "ct": "room_and_board", "q": 1, "u": 3683, "a": 3683, "ps": "2021-10-01", "pe": "2021-10-31"}, {"leg": "1200003", "d": "Private Room - With Level of Care - Oct 1-31, 2021 (portion)", "ct": "room_and_board", "q": 1, "u": 1117.37, "a": 1117.37, "ps": "2021-10-01", "pe": "2021-10-31"}, {"leg": "1200004", "d": "Private Room - With Level of Care - Nov 1-30, 2021 (portion)", "ct": "room_and_board", "q": 1, "u": 3683, "a": 3683, "ps": "2021-11-01", "pe": "2021-11-30"}, {"leg": "1200005", "d": "Private Room - With Level of Care - Nov 1-30, 2021 (portion)", "ct": "room_and_board", "q": 1, "u": 1117, "a": 1117, "ps": "2021-11-01", "pe": "2021-11-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "43", "leg": "60040", "a": 1117.37, "d": "2021-08-13", "m": "credit_card", "ref": "MU0023381527", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "46", "leg": "60039", "a": 1117.37, "d": "2021-08-17", "m": "credit_card", "ref": "MQ0033242734", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "54", "leg": "1200001", "a": 1117.37, "d": "2021-09-01", "m": "credit_card", "ref": "MQ0036664814", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "73", "leg": "1200003", "a": 1117.37, "d": "2021-10-07", "m": "credit_card", "ref": "MS0043704979", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "439", "leg": "60022", "a": 2720, "d": "2021-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $30,041.89 dated 12/31/2021 to Undeposited Funds (QB memo: up to date on payments according to 2021 sheets), applied to 9 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "439", "leg": "60023", "a": 4800, "d": "2021-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $30,041.89 dated 12/31/2021 to Undeposited Funds (QB memo: up to date on payments according to 2021 sheets), applied to 9 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "439", "leg": "60024", "a": 4800, "d": "2021-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $30,041.89 dated 12/31/2021 to Undeposited Funds (QB memo: up to date on payments according to 2021 sheets), applied to 9 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "439", "leg": "60026", "a": 4800, "d": "2021-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $30,041.89 dated 12/31/2021 to Undeposited Funds (QB memo: up to date on payments according to 2021 sheets), applied to 9 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "439", "leg": "60032", "a": 755.89, "d": "2021-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $30,041.89 dated 12/31/2021 to Undeposited Funds (QB memo: up to date on payments according to 2021 sheets), applied to 9 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "439", "leg": "1200000", "a": 3683, "d": "2021-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $30,041.89 dated 12/31/2021 to Undeposited Funds (QB memo: up to date on payments according to 2021 sheets), applied to 9 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "439", "leg": "1200002", "a": 3683, "d": "2021-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $30,041.89 dated 12/31/2021 to Undeposited Funds (QB memo: up to date on payments according to 2021 sheets), applied to 9 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "439", "leg": "1200004", "a": 3683, "d": "2021-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $30,041.89 dated 12/31/2021 to Undeposited Funds (QB memo: up to date on payments according to 2021 sheets), applied to 9 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "439", "leg": "1200005", "a": 1117, "d": "2021-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $30,041.89 dated 12/31/2021 to Undeposited Funds (QB memo: up to date on payments according to 2021 sheets), applied to 9 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='m.|k.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('cd1076c0f84afc77fa8e03ba56a7fefa','ceffe34e6873bc00faf5481aee377ee8')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'M.', 'K.', '1901-01-01', 'm.|k.|1901-01-01', 'discharged', v_llc, '2021-04-14', '2021-11-30',
          'Former resident, created from the QuickBooks legacy import. move-in 04/14/2021 per QB invoice 60022 (prorated April 14-30 2021); last billed day 11/30/2021 (QB invoices 1,200,004 and 1,200,005) - discharge date inferred from billing. From July 2021 the month was billed on two invoices (a family member paid one portion by QuickBooks Payments). June 2021 also has a $0.00 QB invoice (60038), left out.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2021-04-14', '2021-11-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 04/14/2021 per QB invoice 60022 (prorated April 14-30 2021); last billed day 11/30/2021 (QB invoices 1,200,004 and 1,200,005) - discharge date inferred from billing. From July 2021 the month was billed on two invoices (a family member paid one portion by QuickBooks Payments). June 2021 also has a $0.00 QB invoice (60038), left out.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Full Private Pay)', 'private_pay_full_private_pay', 'private_pay', 'monthly', 4800, 'net_15', '2021-04-14', '2021-11-30', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 9). Private Pay (Full); monthly rate 4,800.00. Never billed by the CRM.');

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
  if (v_out->>'inv_count')::int <> 13 or (v_out->>'inv_total')::numeric <> 34511.37 or (v_out->>'pay_total')::numeric <> 34511.37
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'line_total')::numeric <> 34511.37 or (v_out->>'line_count')::int <> 15 or (v_out->>'pay_count')::int <> 13
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import M.K. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import M.K. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B02';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'c978ab4d-314b-5bb4-9d71-602a2a9be041';
  v_stay uuid := '6c8d9736-ce6c-57b0-b368-e8c3af7e70b3';
  v_bp uuid := 'f1d5db25-e0b3-53d8-8a2a-55c29664f395';
  v_pa uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';
  v_cu uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 11';
  j_inv jsonb := '[{"leg": "60028", "num": "60028-DT", "dt": "2021-06-20", "due": "2021-08-01", "ps": "2021-06-26", "pe": "2021-06-30", "tot": 665, "paid": 665, "wo": 0, "st": "paid", "qid": "29", "lf": false, "ln": "QB invoice 60028 (id 29). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"leg": "60028", "d": "Private Room - With Level of Care ($133 per day) - Jun 26-30, 2021", "ct": "room_and_board", "q": 1, "u": 665, "a": 665, "ps": "2021-06-26", "pe": "2021-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "400", "leg": "60028", "a": 665, "d": "2023-10-18", "m": "other", "ref": "", "n": "QuickBooks payment dated 10/18/2023 to Undeposited Funds; no payment method; catch-up entry for a June 2021 invoice"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='d.|t.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('b2fb13f161b9bd0db04bb94c174c6889')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'D.', 'T.', '1901-01-01', 'd.|t.|1901-01-01', 'discharged', v_llc, '2021-06-26', '2021-06-30',
          'Former resident, created from the QuickBooks legacy import. stay 06/26/2021 - 06/30/2021 per QB invoice 60028 (June 26-30 2021, $133 per day) - discharge date inferred from billing.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2021-06-26', '2021-06-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). stay 06/26/2021 - 06/30/2021 per QB invoice 60028 (June 26-30 2021, $133 per day) - discharge date inferred from billing.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Full Private Pay)', 'private_pay_full_private_pay', 'private_pay', 'daily', 133, 'net_15', '2021-06-26', '2021-06-30', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 11). Private Pay (Full); daily rate 133.00. Never billed by the CRM.');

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
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 665 or (v_out->>'pay_total')::numeric <> 665
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'line_total')::numeric <> 665 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import D.T. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import D.T. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B02';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'da0a38f8-7f4b-536a-abc3-19be65e598ab';
  v_stay uuid := 'a5f38863-cf3e-5795-8e54-45828aaba13f';
  v_bp uuid := '3779366e-bb50-516b-ab39-89df7800b550';
  v_pa uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';
  v_cu uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 13';
  j_inv jsonb := '[{"leg": "60037", "num": "60037-ALM", "dt": "2021-08-13", "due": "2021-09-01", "ps": "2021-08-11", "pe": "2021-08-31", "tot": 3045, "paid": 3045, "wo": 0, "st": "paid", "qid": "38", "lf": false, "ln": "QB invoice 60037 (id 38). Paid in full in QuickBooks."}, {"leg": "1400001", "num": "1400001-ALM", "dt": "2021-09-20", "due": "2021-10-01", "ps": "2021-10-01", "pe": "2021-10-31", "tot": 4500, "paid": 4500, "wo": 0, "st": "paid", "qid": "85", "lf": false, "ln": "QB invoice 1400001 (id 85). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,400,001)."}, {"leg": "1400002", "num": "1400002-ALM", "dt": "2021-10-03", "due": "2021-11-01", "ps": "2021-11-01", "pe": "2021-11-30", "tot": 4500, "paid": 4500, "wo": 0, "st": "paid", "qid": "84", "lf": false, "ln": "QB invoice 1400002 (id 84). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,400,002)."}]'::jsonb;
  j_line jsonb := '[{"leg": "60037", "d": "Private Room - With Level of Care - Aug 11-31, 2021 (prorated)", "ct": "room_and_board", "q": 1, "u": 3045, "a": 3045, "ps": "2021-08-11", "pe": "2021-08-31"}, {"leg": "1400001", "d": "Private Room - With Level of Care - Oct 1-31, 2021", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2021-10-01", "pe": "2021-10-31"}, {"leg": "1400002", "d": "Private Room - With Level of Care - Nov 1-30, 2021", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2021-11-01", "pe": "2021-11-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "96", "leg": "60037", "a": 3045, "d": "2021-09-15", "m": "other", "ref": "9/15", "n": "QuickBooks payment dated 09/15/2021 to Undeposited Funds, reference \"9/15\", no payment method; no bank deposit found in QuickBooks"}, {"qb": "95", "leg": "1400001", "a": 4500, "d": "2021-09-10", "m": "check", "ref": "1108", "n": "QuickBooks check payment no. 1108 dated 09/10/2021 to Undeposited Funds; no bank deposit found in QuickBooks"}, {"qb": "97", "leg": "1400002", "a": 4500, "d": "2021-10-15", "m": "check", "ref": "", "n": "QuickBooks check payment dated 10/15/2021 to Undeposited Funds, no check number; no bank deposit found in QuickBooks"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='a.l.|m. jr.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('937f474497b975a21d946efea23673e9','9cf560c6ee9a5d702c4f0870668235e6','b3b123a702e731365494e19d7d9ddb6f','d29ed463c7b088923335334356d58f37','5fc2dda90f3246710981d557e6f3dbd0','c12cb7ac63b9f679ec36cac39ad29414','a50cbb3caa51d7d002aa3beacc0a85d8','01982c5f8fb8ac8467f147bdcab0ee89')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'A.L.', 'M. Jr.', '1901-01-01', 'a.l.|m. jr.|1901-01-01', 'discharged', v_llc, '2021-08-11', '2022-02-28',
          'Former resident, created from the QuickBooks legacy import. move-in 08/11/2021 per QB invoice 60037 (prorated August 11-31 2021; September 2021 "paid upon admission on 8/11/21", $0.00 QB invoice 904,000). Discharge 02/28/2022 INFERRED from the last QB record, $0.00 invoice 272,001 for February 2022 ("Paid Portion"); QuickBooks has no invoice for December 2021 or January 2022.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2021-08-11', '2022-02-28', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 08/11/2021 per QB invoice 60037 (prorated August 11-31 2021; September 2021 "paid upon admission on 8/11/21", $0.00 QB invoice 904,000). Discharge 02/28/2022 INFERRED from the last QB record, $0.00 invoice 272,001 for February 2022 ("Paid Portion"); QuickBooks has no invoice for December 2021 or January 2022.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Full Private Pay)', 'private_pay_full_private_pay', 'private_pay', 'monthly', 4500, 'net_15', '2021-08-11', '2022-02-28', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 13). Private Pay (Full); monthly rate 4,500.00. Never billed by the CRM.');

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
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 12045 or (v_out->>'pay_total')::numeric <> 12045
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'line_total')::numeric <> 12045 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import A.L.M. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import A.L.M. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B02';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '8a2a24bd-9b8f-5dd6-aea3-6e37a9e032c6';
  v_stay uuid := '8fc516c6-e129-5908-a9e8-233f3863bc15';
  v_bp uuid := 'b1dfe02f-e34b-5ef1-bea8-1fadfcf8d04d';
  v_pa uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';
  v_cu uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 15';
  j_inv jsonb := '[{"leg": "1500000", "num": "1500000-EV", "dt": "2021-09-10", "due": "2021-10-01", "ps": "2021-09-10", "pe": "2021-09-30", "tot": 3150, "paid": 3150, "wo": 0, "st": "paid", "qid": "59", "lf": false, "ln": "QB invoice 1500000 (id 59). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,500,000)."}, {"leg": "1500001", "num": "1500001-EV", "dt": "2021-09-10", "due": "2021-09-10", "ps": "2021-10-01", "pe": "2021-10-31", "tot": 4500, "paid": 4500, "wo": 0, "st": "paid", "qid": "58", "lf": false, "ln": "QB invoice 1500001 (id 58). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,500,001)."}, {"leg": "1500002", "num": "1500002-EV", "dt": "2021-10-22", "due": "2021-11-01", "ps": "2021-11-01", "pe": "2021-11-30", "tot": 4500, "paid": 4500, "wo": 0, "st": "paid", "qid": "86", "lf": false, "ln": "QB invoice 1500002 (id 86). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,500,002)."}, {"leg": "1500003", "num": "1500003-EV", "dt": "2021-11-24", "due": "2021-12-24", "ps": "2021-12-01", "pe": "2021-12-31", "tot": 1305, "paid": 1305, "wo": 0, "st": "paid", "qid": "105", "lf": false, "ln": "QB invoice 1500003 (id 105). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,500,003)."}]'::jsonb;
  j_line jsonb := '[{"leg": "1500000", "d": "Private Room - With Level of Care - Sep 10-30, 2021 (prorated)", "ct": "room_and_board", "q": 1, "u": 3150, "a": 3150, "ps": "2021-09-10", "pe": "2021-09-30"}, {"leg": "1500001", "d": "Private Room - With Level of Care - Oct 1-31, 2021", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2021-10-01", "pe": "2021-10-31"}, {"leg": "1500002", "d": "Private Room - With Level of Care - Nov 1-30, 2021", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2021-11-01", "pe": "2021-11-30"}, {"leg": "1500003", "d": "Private Room - With Level of Care - December 2021 (QB: \"for the month of December 2021\"; amount as billed, days not stated)", "ct": "room_and_board", "q": 1, "u": 1305, "a": 1305, "ps": "2021-12-01", "pe": "2021-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "60", "leg": "1500001", "a": 4500, "d": "2021-09-10", "m": "credit_card", "ref": "MU0029520007", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "69", "leg": "1500000", "a": 3150, "d": "2021-10-01", "m": "credit_card", "ref": "MS0042415026", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "87", "leg": "1500002", "a": 4500, "d": "2021-11-01", "m": "credit_card", "ref": "MQ0050229079", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "107", "leg": "1500003", "a": 1305, "d": "2021-12-02", "m": "credit_card", "ref": "407616", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='e.|v.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('8e2ec13398e444d965f6b35851894765')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'E.', 'V.', '1901-01-01', 'e.|v.|1901-01-01', 'discharged', v_llc, '2021-09-10', '2021-12-31',
          'Former resident, created from the QuickBooks legacy import. move-in 09/10/2021 per QB invoice 1,500,000 (prorated September 10-30 2021); last billed period December 2021 (QB invoice 1,500,003, $1,305.00, "for the month of December 2021" - the amount suggests a partial month, days not stated) - discharge date inferred from billing.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2021-09-10', '2021-12-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 09/10/2021 per QB invoice 1,500,000 (prorated September 10-30 2021); last billed period December 2021 (QB invoice 1,500,003, $1,305.00, "for the month of December 2021" - the amount suggests a partial month, days not stated) - discharge date inferred from billing.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Full Private Pay)', 'private_pay_full_private_pay', 'private_pay', 'monthly', 4500, 'net_15', '2021-09-10', '2021-12-31', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 15). Private Pay (Full); monthly rate 4,500.00. Never billed by the CRM.');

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
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 13455 or (v_out->>'pay_total')::numeric <> 13455
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'line_total')::numeric <> 13455 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import E.V. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import E.V. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B02';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'd72cd3be-b25b-588a-b6b0-917b66a53a34';
  v_stay uuid := '4ef32f99-114f-5bcd-8c25-f1a6682dc9d2';
  v_bp uuid := 'b3a3c673-e551-576b-b944-1903c98c460c';
  v_pa uuid := '8b9b9573-03e5-488f-80c8-a750ce08d6f2';
  v_cu uuid := '381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 16';
  j_inv jsonb := '[{"leg": "1300006", "num": "1300006-EM", "dt": "2021-11-24", "due": "2021-12-24", "ps": "2021-12-01", "pe": "2021-12-31", "tot": 1400, "paid": 1400, "wo": 0, "st": "paid", "qid": "103", "lf": false, "ln": "QB invoice 1300006 (id 103). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,300,006)."}, {"leg": "270001", "num": "270001-EM", "dt": "2021-12-26", "due": "2022-01-01", "ps": "2022-01-01", "pe": "2022-01-31", "tot": 1400, "paid": 1400, "wo": 0, "st": "paid", "qid": "118", "lf": false, "ln": "QB invoice 270001 (id 118). Paid in full in QuickBooks. QuickBooks shows the number with commas (270,001)."}, {"leg": "271001", "num": "271001-EM", "dt": "2022-01-20", "due": "2022-02-01", "ps": "2022-02-01", "pe": "2022-02-28", "tot": 1400, "paid": 1400, "wo": 0, "st": "paid", "qid": "131", "lf": false, "ln": "QB invoice 271001 (id 131). Paid in full in QuickBooks. QuickBooks shows the number with commas (271,001)."}, {"leg": "271002", "num": "271002-EM", "dt": "2022-02-22", "due": "2022-03-01", "ps": "2022-03-01", "pe": "2022-03-31", "tot": 1400, "paid": 1400, "wo": 0, "st": "paid", "qid": "146", "lf": false, "ln": "QB invoice 271002 (id 146). Paid in full in QuickBooks. QuickBooks shows the number with commas (271,002)."}, {"leg": "271003", "num": "271003-EM", "dt": "2022-03-22", "due": "2022-04-01", "ps": "2022-04-01", "pe": "2022-04-30", "tot": 1400, "paid": 1400, "wo": 0, "st": "paid", "qid": "162", "lf": false, "ln": "QB invoice 271003 (id 162). Paid in full in QuickBooks. QuickBooks shows the number with commas (271,003)."}]'::jsonb;
  j_line jsonb := '[{"leg": "1300006", "d": "Private Room - With Level of Care - Dec 1-31, 2021 (resident portion)", "ct": "room_and_board", "q": 1, "u": 1400, "a": 1400, "ps": "2021-12-01", "pe": "2021-12-31"}, {"leg": "270001", "d": "Private Room - With Level of Care - Jan 1-31, 2022 (resident portion)", "ct": "room_and_board", "q": 1, "u": 1400, "a": 1400, "ps": "2022-01-01", "pe": "2022-01-31"}, {"leg": "271001", "d": "Private Room - With Level of Care - Feb 1-28, 2022 (resident portion)", "ct": "room_and_board", "q": 1, "u": 1400, "a": 1400, "ps": "2022-02-01", "pe": "2022-02-28"}, {"leg": "271002", "d": "Private Room - With Level of Care - Mar 1-31, 2022 (resident portion)", "ct": "room_and_board", "q": 1, "u": 1400, "a": 1400, "ps": "2022-03-01", "pe": "2022-03-31"}, {"leg": "271003", "d": "Private Room - With Level of Care - Apr 1-30, 2022 (resident portion)", "ct": "room_and_board", "q": 1, "u": 1400, "a": 1400, "ps": "2022-04-01", "pe": "2022-04-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "106", "leg": "1300006", "a": 1400, "d": "2021-12-01", "m": "ach", "ref": "apzj1d9n", "n": "QuickBooks Payments (bank) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "120", "leg": "270001", "a": 1400, "d": "2022-01-01", "m": "ach", "ref": "aq3bfmqr", "n": "QuickBooks Payments (bank) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "135", "leg": "271001", "a": 1400, "d": "2022-02-03", "m": "ach", "ref": "165-841", "n": "QuickBooks Payments (bank) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "151", "leg": "271002", "a": 1400, "d": "2022-02-25", "m": "ach", "ref": "699-051", "n": "QuickBooks Payments (bank) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "165", "leg": "271003", "a": 1400, "d": "2022-04-01", "m": "ach", "ref": "719-791", "n": "QuickBooks Payments (bank) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='e.|m.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('92a8273cb0e4eb2c94ef2bae422f64f2','e8f1c3d3c88cd29d3edc083510d9023f','2fc9309fbcdf70e71141fcde844f1d56','a475a1a099f780ecf35630bf710338c4')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num)))) and not (a.number='270001-HG' and a.resident_id='e186d3ac-8e23-5a82-a1f4-94d04f8555a4')) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'E.', 'M.', '1901-01-01', 'e.|m.|1901-01-01', 'discharged', v_llc, '2021-10-03', '2022-04-30',
          'Former resident, created from the QuickBooks legacy import. move-in 10/03/2021 per QB invoices for October 3-31 2021; last billed day 04/30/2022 (QB invoice 271,003, April 2022) - discharge date inferred from billing. QuickBooks also has $23,768.00 of invoices to another payer (Supplier ID 100206658) cleared on 12/07/2023 by an "adjust balance for deletion" credit memo; those are HELD for the accountant and not imported.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2021-10-03', '2022-04-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 10/03/2021 per QB invoices for October 3-31 2021; last billed day 04/30/2022 (QB invoice 271,003, April 2022) - discharge date inferred from billing. QuickBooks also has $23,768.00 of invoices to another payer (Supplier ID 100206658) cleared on 12/07/2023 by an "adjust balance for deletion" credit memo; those are HELD for the accountant and not imported.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Resident''s Portion)', 'PrivatePay', 'private_pay', 'monthly', 1400, 'net_15', '2021-10-03', '2022-04-30', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 16). Private Pay (Resident''s Portion); monthly rate 1,400.00. Never billed by the CRM.');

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
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 7000 or (v_out->>'pay_total')::numeric <> 7000
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'line_total')::numeric <> 7000 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import E.M. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import E.M. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B02';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '39af1289-01c4-5409-bd01-8a7976d87c2b';
  v_stay uuid := '092d7b18-1ec6-5c01-b68f-c9676220ccb6';
  v_bp uuid := '2eb8cf79-91cd-55eb-ba29-bf3b8a7fc879';
  v_pa uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';
  v_cu uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 19';
  j_inv jsonb := '[{"leg": "601005", "num": "601005-BM", "dt": "2021-11-22", "due": "2021-12-22", "ps": "2021-12-01", "pe": "2021-12-31", "tot": 940, "paid": 940, "wo": 0, "st": "paid", "qid": "100", "lf": false, "ln": "QB invoice 601005 (id 100). Paid in full in QuickBooks. QuickBooks shows the number with commas (601,005)."}]'::jsonb;
  j_line jsonb := '[{"leg": "601005", "d": "Private Room - With Level of Care - Dec 1-31, 2021 (QB: \"December 1st-31st, 2021\"; amount as billed)", "ct": "room_and_board", "q": 1, "u": 940, "a": 940, "ps": "2021-12-01", "pe": "2021-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "111", "leg": "601005", "a": 940, "d": "2021-12-07", "m": "credit_card", "ref": "988184", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='bt.|my.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('92a39cede21b37b3742fb7a0c3a1a43e','2e18afdf2e9df7849cf5a34f20167edb')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Bt.', 'My.', '1901-01-01', 'bt.|my.|1901-01-01', 'discharged', v_llc, '2021-12-01', '2021-12-31',
          'Former resident, created from the QuickBooks legacy import. stay dates INFERRED from the only QB invoice, 601,005 ($940.00, "for December 1st-31st, 2021"); the amount is below a full month, days not stated.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2021-12-01', '2021-12-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). stay dates INFERRED from the only QB invoice, 601,005 ($940.00, "for December 1st-31st, 2021"); the amount is below a full month, days not stated.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Full Private Pay)', 'private_pay_full_private_pay', 'private_pay', 'monthly', null, 'net_15', '2021-12-01', '2021-12-31', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 19). Private Pay (Full); no fixed rate in QuickBooks (one invoice, amount as billed). Never billed by the CRM.');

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
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 940 or (v_out->>'pay_total')::numeric <> 940
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'line_total')::numeric <> 940 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import B.M. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import B.M. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
