-- QuickBooks legacy import, Villa Natomas Elderly Care (CRM LLC-0011, home #19): seven former residents who are in
-- QuickBooks but not in the CRM. Batch QB-LEGACY-2026-12-LLC0011-P3-B04.
-- Each is a new INACTIVE legacy resident (placeholder initials; real names are filled afterwards by one exact-id update,
-- so they never appear in this public repository; no DOB in QuickBooks, so 1901-01-01 stays), stay history #1 at home #19,
-- ended profiles (one per payer QuickBooks billed), one internal note with the QuickBooks customer notes, and the
-- QuickBooks invoices and payments:
--   P.A.: 10 invoices $40,000.00 (10 lines), 10 payment rows $40,000.00, 1 profile(s), open balance $0.00.
--   R.D.: 19 invoices $45,966.20 (23 lines), 21 payment rows $45,966.20, PNI: 3 rows (purchases $170.00, deposits $170.00), 3 profile(s), open balance $0.00.
--   Wy.Wa.: 6 invoices $10,873.00 (6 lines), 9 payment rows $10,623.00, write-offs $250.00, 2 profile(s), open balance $0.00.
--   Jk.Le.: 1 invoices $6,700.00 (1 lines), 1 payment rows $6,700.00, 1 profile(s), open balance $0.00.
--   St.Fa.: 4 invoices $11,560.00 (4 lines), 4 payment rows $11,252.00, write-offs $308.00, 2 profile(s), open balance $0.00.
--   Kn.Smi.: 3 invoices $15,200.00 (3 lines), 3 payment rows $15,200.00, 1 profile(s), open balance $0.00.
--   Sa.Me.: 13 invoices $65,668.12 (13 lines), 13 payment rows $65,668.12, 1 profile(s), open balance $0.00.
-- Two inactive historical payers are created first (CalPERS Long-Term Care, All About Seniors), each with an inactive
-- customer row; nothing else references them.
-- Write-offs: two partial invoices that QuickBooks cleared with "payments" to Allowance for Bad Debts are paid in part and
-- written off for the rest (status paid, write_offs_applied, balance 0, no payment row for the written-off part).
-- Left out (held for the accountant / leadership): two invoices + the payments on them deposited to the deleted "B2B Trust
-- Transfers" account, one invoice partly cleared by a credit memo with no memo, four P.A. invoices (Jan-Apr 2023) + their
-- four payments that may have been paid by Sutter (payer not confirmed), $0.00 and voided invoices.
-- Due dates are QuickBooks's own due dates. R.D.'s 150.00 transportation and 20.00 co-pay lines are PNI purchases (with a
-- 170.00 PNI deposit from the payment that paid them), not invoice lines.
-- Nothing here bills, schedules or emails. No assignment, bed or occupancy row. Each block is guarded and all-or-nothing:
-- any existing id, name fingerprint, invoice number or QuickBooks payment id, a missing payer, or any post-check mismatch,
-- rolls that block back with a WARNING (never fails the deploy; re-running writes nothing). Proof: local Postgres 16 runs
-- after batches B01-B03 (b04/migration.localproof.txt).

-- CalPERS Long-Term Care: inactive historical payer for this import only (not offered in the activation wizard), with its customer row.
insert into public.payer_alias (id, alias, canonical, category, active, rate_type, notes)
select '4dca21f1-0b08-5bfe-bb39-734b1cdc1794', 'CalPERS Long-Term Care', 'calpers_long_term_care', 'insurance', false, 'monthly',
       'Created 2026-12-17 for the QuickBooks legacy import (Villa Natomas Elderly Care). Inactive: historical payer only, not available in the activation wizard.'
where not exists (select 1 from public.payer_alias where id = '4dca21f1-0b08-5bfe-bb39-734b1cdc1794' or lower(alias) = lower('CalPERS Long-Term Care') or lower(canonical) = 'calpers_long_term_care');
insert into public.accounting_customer (id, llc_id, name, canonical_key, is_active)
select '62115ef6-9247-5635-98b4-28e333ab4825', null, 'CalPERS Long-Term Care', 'calpers_long_term_care', false
where exists (select 1 from public.payer_alias where id = '4dca21f1-0b08-5bfe-bb39-734b1cdc1794')
  and not exists (select 1 from public.accounting_customer where id = '62115ef6-9247-5635-98b4-28e333ab4825' or lower(name) = lower('CalPERS Long-Term Care') or canonical_key = 'calpers_long_term_care');
-- All About Seniors: inactive historical payer for this import only (not offered in the activation wizard), with its customer row.
insert into public.payer_alias (id, alias, canonical, category, active, rate_type, notes)
select '440376c4-f85f-539b-8b89-e09ef0e43603', 'All About Seniors', 'all_about_seniors', 'other', false, 'monthly',
       'Created 2026-12-17 for the QuickBooks legacy import (Villa Natomas Elderly Care). Inactive: historical payer only, not available in the activation wizard.'
where not exists (select 1 from public.payer_alias where id = '440376c4-f85f-539b-8b89-e09ef0e43603' or lower(alias) = lower('All About Seniors') or lower(canonical) = 'all_about_seniors');
insert into public.accounting_customer (id, llc_id, name, canonical_key, is_active)
select '7b4f932b-2ec1-5d09-aed7-1db3c4ca6f16', null, 'All About Seniors', 'all_about_seniors', false
where exists (select 1 from public.payer_alias where id = '440376c4-f85f-539b-8b89-e09ef0e43603')
  and not exists (select 1 from public.accounting_customer where id = '7b4f932b-2ec1-5d09-aed7-1db3c4ca6f16' or lower(name) = lower('All About Seniors') or canonical_key = 'all_about_seniors');

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B04';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'cfb0b969-e717-5aac-b861-4da532956834';
  v_stay uuid := '5e22bec8-8e61-5be7-80b3-aef95255faba';
  v_note uuid := 'a29ea2e5-044a-5c4c-8399-64cec58eb9d6';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 27';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4000, "s": "2023-05-01", "e": "2024-05-31", "id": "5cd05fd0-5542-5a99-96f9-7d3ee8fafd46", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 27). Private Pay (Full); monthly rate 4,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"leg": "498006", "num": "498006-PA", "dt": "2023-04-26", "due": "2023-05-01", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "268", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 498006 (id 268), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (498,006)."}, {"leg": "527014", "num": "527014-PA", "dt": "2023-07-20", "due": "2023-08-10", "ps": "2023-08-01", "pe": "2023-08-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "339", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 527014 (id 339), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (527,014)."}, {"leg": "1151025", "num": "1151025-PA", "dt": "2023-08-20", "due": "2023-09-10", "ps": "2023-09-01", "pe": "2023-09-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "367", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151025 (id 367), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,025)."}, {"leg": "1151032", "num": "1151032-PA", "dt": "2023-09-20", "due": "2023-10-10", "ps": "2023-10-01", "pe": "2023-10-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "380", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151032 (id 380), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,032)."}, {"leg": "1151038", "num": "1151038-PA", "dt": "2023-10-20", "due": "2023-11-10", "ps": "2023-11-01", "pe": "2023-11-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "389", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151038 (id 389), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,038)."}, {"leg": "1151043", "num": "1151043-PA", "dt": "2023-11-20", "due": "2023-12-10", "ps": "2023-12-01", "pe": "2023-12-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "414", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151043 (id 414), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,043)."}, {"leg": "1151054", "num": "1151054-PA", "dt": "2023-12-20", "due": "2024-01-10", "ps": "2024-01-01", "pe": "2024-01-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "452", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151054 (id 452), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,054)."}, {"leg": "1151064", "num": "1151064-PA", "dt": "2024-01-20", "due": "2024-02-10", "ps": "2024-02-01", "pe": "2024-02-29", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "473", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151064 (id 473), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,064)."}, {"leg": "1151072", "num": "1151072-PA", "dt": "2024-02-20", "due": "2024-03-10", "ps": "2024-03-01", "pe": "2024-03-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "495", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151072 (id 495), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,072)."}, {"leg": "1151077", "num": "1151077-PA", "dt": "2024-03-20", "due": "2024-04-10", "ps": "2024-04-01", "pe": "2024-04-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "904", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151077 (id 904), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,077)."}]'::jsonb;
  j_line jsonb := '[{"num": "498006-PA", "d": "Private Room - With Level of Care - May 2023 (QB service date 05/01/2023)", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "527014-PA", "d": "Private Room - With Level of Care - Aug 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-08-01", "pe": "2023-08-31"}, {"num": "1151025-PA", "d": "Private Room - With Level of Care - Sep 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-09-01", "pe": "2023-09-30"}, {"num": "1151032-PA", "d": "Private Room - With Level of Care - Oct 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-10-01", "pe": "2023-10-31"}, {"num": "1151038-PA", "d": "Private Room - With Level of Care - Nov 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-11-01", "pe": "2023-11-30"}, {"num": "1151043-PA", "d": "Private Room - With Level of Care - Dec 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-12-01", "pe": "2023-12-31"}, {"num": "1151054-PA", "d": "Private Room - With Level of Care - Jan 2024", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2024-01-01", "pe": "2024-01-31"}, {"num": "1151064-PA", "d": "Private Room - With Level of Care - Feb 2024", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2024-02-01", "pe": "2024-02-29"}, {"num": "1151072-PA", "d": "Private Room - With Level of Care - Mar 2024", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2024-03-01", "pe": "2024-03-31"}, {"num": "1151077-PA", "d": "Private Room - With Level of Care - Apr 2024", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2024-04-01", "pe": "2024-04-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "269", "num": "498006-PA", "a": 4000, "d": "2023-04-11", "m": "check", "ref": "691", "n": "QB reference \"Check# 691\""}, {"qb": "375", "num": "527014-PA", "a": 4000, "d": "2023-08-29", "m": "check", "ref": "693", "n": "One QuickBooks check payment of $6,000.00: $4,000.00 applied here; the other $2,000.00 was applied to invoice 527,006, which is held for the accountant and not imported"}, {"qb": "391", "num": "1151025-PA", "a": 4000, "d": "2023-09-12", "m": "other", "ref": "694", "n": "QB reference 694; no payment method in QuickBooks"}, {"qb": "390", "num": "1151032-PA", "a": 4000, "d": "2023-10-18", "m": "check", "ref": "695", "n": ""}, {"qb": "420", "num": "1151038-PA", "a": 4000, "d": "2023-11-29", "m": "check", "ref": "697", "n": ""}, {"qb": "423", "num": "1151043-PA", "a": 4000, "d": "2023-12-05", "m": "check", "ref": "666", "n": "QB memo: Check memo: rent"}, {"qb": "468", "num": "1151054-PA", "a": 4000, "d": "2024-01-05", "m": "check", "ref": "667", "n": "QB memo: Check memo: Rent"}, {"qb": "484", "num": "1151064-PA", "a": 4000, "d": "2024-01-30", "m": "check", "ref": "669", "n": ""}, {"qb": "515", "num": "1151072-PA", "a": 4000, "d": "2024-03-05", "m": "check", "ref": "670", "n": "QB memo: Rent; recorded straight to Checking in QuickBooks"}, {"qb": "948", "num": "1151077-PA", "a": 4000, "d": "2024-04-09", "m": "check", "ref": "671", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='p.|a.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('21998c20fbb53ca97e633c3a1f88ada5','8eba7ddaa087cc18292fdc95cfd10f49','02202658d1a2342c7b97f90907dd9ca2')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'P.', 'A.', '1901-01-01', 'p.|a.|1901-01-01', 'discharged', v_llc, '2022-12-13', '2024-05-31',
          'Former resident, created from the QuickBooks legacy import. move-in 12/13/2022 per the QB customer notes (date of admission); first QB invoice 498,001 is January 2023 (January - April 2023 held: possibly paid by Sutter); last billed day 05/31/2024 (QB invoice 1151090, May 2024, held for the accountant) - discharge date inferred from billing.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2022-12-13', '2024-05-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 12/13/2022 per the QB customer notes (date of admission); first QB invoice 498,001 is January 2023 (January - April 2023 held: possibly paid by Sutter); last billed day 05/31/2024 (QB invoice 1151090, May 2024, held for the accountant) - discharge date inferred from billing.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, 'monthly', x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,false,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

QB customer 27: date of admission 12/13/22; rate $5,000 ("Sutter Pay"), lowered to $4,000 from March 2023; Sutter LOA month to month. QB shows a -$60.00 customer balance (overpaid): payment 1052 ($4,060.00, check 672, 05/08/2024) left $60.00 unapplied. Imported from QB as Private Pay (Full), the payer inferred: May 2023 and August 2023 - April 2024, all paid by numbered personal checks (691 and later). Not imported (held until leadership confirms which months Sutter paid): invoices 498,001 (January 2023, $5,000.00), 498,002 (February 1-13 2023, $2,500.00), 498,003 (March 2023, $2,500.00) and 498,007 (April 2023, $4,000.00) and their payments 305, 306, 307 and 309, which have no payment method or check number and were all entered in QuickBooks on 06/04/2023. Also not imported (held for the accountant): invoice 527,006 (July 2023, $4,000.00) partly cleared by credit memo 1151,020 ($2,000.00, 06/09/2023, no memo), and invoice 1151090 (May 2024, $4,000.00) paid by check 672 deposited to the deleted "B2B Trust Transfers" account. June 2023 is a $0.00 QB invoice (498,005, "Paid"), not imported.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni[type,amt,date,desc,src,ref,method]', (select jsonb_agg(jsonb_build_array(txn_type,amount,transaction_date,description,source_name,reference_number,payment_method) order by transaction_date,txn_type,amount) from pni_transaction where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 10 or (v_out->>'inv_total')::numeric <> 40000.0 or (v_out->>'pay_total')::numeric <> 40000.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'line_total')::numeric <> 40000.0 or (v_out->>'line_count')::int <> 10 or (v_out->>'pay_count')::int <> 10
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import P.A. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import P.A. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B04';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '41ac90d9-6e1d-5e93-bd1e-d31b6cddf253';
  v_stay uuid := 'bfdbbf10-62f2-578b-8a3d-4f7a7d67bec8';
  v_note uuid := '6d51cd78-84a0-5e11-911d-b732dfc34551';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 28 and 31';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4800, "s": "2022-12-23", "e": "2023-02-28", "id": "79e78537-a777-538c-a5f2-fb4bf7917ffe", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 28 and 31). Private Pay (Full); monthly rate 4,800.00. Never billed by the CRM."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 750, "s": "2023-03-01", "e": "2023-09-25", "id": "4aefec85-2309-574a-a2a4-023676f64e89", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 28 and 31). Private Pay (Resident''s Portion); monthly rate 750.00. Never billed by the CRM."}, {"pk": "CAL", "pa": "4dca21f1-0b08-5bfe-bb39-734b1cdc1794", "pn": "CalPERS Long-Term Care", "pt": "other", "bt": "other", "rate": 4050, "s": "2023-03-01", "e": "2023-09-25", "id": "646ca6d1-f5d7-5dcf-9dd9-adf8ed223a87", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 28 and 31). CalPERS Long-Term Care; monthly rate 4,050.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"leg": "502000", "num": "502000-RD", "dt": "2022-12-20", "due": "2022-12-20", "ps": "2022-12-23", "pe": "2022-12-31", "tot": 1483.2, "paid": 1483.2, "wo": 0.0, "st": "paid", "qid": "232", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 502000 (id 232), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (502,000)."}, {"leg": "502001", "num": "502001-RD", "dt": "2023-01-02", "due": "2023-02-01", "ps": "2023-01-01", "pe": "2023-01-31", "tot": 4944.0, "paid": 4944.0, "wo": 0.0, "st": "paid", "qid": "239", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 502001 (id 239), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (502,001)."}, {"leg": "502002", "num": "502002-RD", "dt": "2023-01-20", "due": "2023-02-01", "ps": "2023-02-01", "pe": "2023-02-28", "tot": 4944.0, "paid": 4944.0, "wo": 0.0, "st": "paid", "qid": "245", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 502002 (id 245), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (502,002)."}, {"leg": "502003", "num": "502003-RD", "dt": "2023-02-16", "due": "2023-03-01", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 750.0, "paid": 750.0, "wo": 0.0, "st": "paid", "qid": "253", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 502003 (id 253), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks. QuickBooks shows the number with commas (502,003)."}, {"leg": "502007", "num": "502007-RD", "dt": "2023-03-17", "due": "2023-04-01", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 750.0, "paid": 750.0, "wo": 0.0, "st": "paid", "qid": "260", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 502007 (id 260), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks. QuickBooks shows the number with commas (502,007)."}, {"leg": "502009", "num": "502009-RD", "dt": "2023-04-24", "due": "2023-05-01", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 750.0, "paid": 750.0, "wo": 0.0, "st": "paid", "qid": "266", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 502009 (id 266), billed to Private Pay (Resident''s Portion). QuickBooks gives this number to two invoices of this person (ids 266 and 277); the second one gets \"(2)\" in the CRM number. Paid in full in QuickBooks. QuickBooks shows the number with commas (502,009)."}, {"leg": "502009", "num": "502009(2)-RD", "dt": "2023-05-20", "due": "2023-06-01", "ps": "2023-06-01", "pe": "2023-06-30", "tot": 750.0, "paid": 750.0, "wo": 0.0, "st": "paid", "qid": "277", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 502009 (id 277), billed to Private Pay (Resident''s Portion). QuickBooks gives this number to two invoices of this person (ids 266 and 277); the second one gets \"(2)\" in the CRM number. Paid in full in QuickBooks. QuickBooks shows the number with commas (502,009)."}, {"leg": "502011", "num": "502011-RD", "dt": "2023-05-23", "due": "2023-06-10", "ps": "2023-06-01", "pe": "2023-06-30", "tot": 750.0, "paid": 750.0, "wo": 0.0, "st": "paid", "qid": "285", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 502011 (id 285), billed to Private Pay (Resident''s Portion). Period inferred; QuickBooks also bills June 2023 on 502,009 (id 277). QB total 920.00 included a 150.00 \"Transportation\" line (service date 04/17/2023) and a 20.00 \"Medication Co-pay\" line, recorded in the CRM as PNI purchases (brief rule 5, as in Vita Bella batch B07), so this invoice is 750.00. Paid in full in QuickBooks. QuickBooks shows the number with commas (502,011)."}, {"leg": "527007", "num": "527007-RD", "dt": "2023-06-20", "due": "2023-07-01", "ps": "2023-07-01", "pe": "2023-07-31", "tot": 920.0, "paid": 920.0, "wo": 0.0, "st": "paid", "qid": "327", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 527007 (id 327), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks. QuickBooks shows the number with commas (527,007)."}, {"leg": "527013", "num": "527013-RD", "dt": "2023-07-05", "due": "2023-07-10", "ps": "2023-07-01", "pe": "2023-07-31", "tot": 750.0, "paid": 750.0, "wo": 0.0, "st": "paid", "qid": "336", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 527013 (id 336), billed to Private Pay (Resident''s Portion). Period inferred; QuickBooks also bills July 2023 on 527,007. Paid in full in QuickBooks. QuickBooks shows the number with commas (527,013)."}, {"leg": "527015", "num": "527015-RD", "dt": "2023-07-20", "due": "2023-08-10", "ps": "2023-08-01", "pe": "2023-08-31", "tot": 750.0, "paid": 750.0, "wo": 0.0, "st": "paid", "qid": "340", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 527015 (id 340), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks. QuickBooks shows the number with commas (527,015)."}, {"leg": "1151026", "num": "1151026-RD", "dt": "2023-08-20", "due": "2023-09-10", "ps": "2023-09-01", "pe": "2023-09-25", "tot": 750.0, "paid": 750.0, "wo": 0.0, "st": "paid", "qid": "368", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1151026 (id 368), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,026)."}, {"leg": "502004", "num": "502004-RD", "dt": "2023-02-20", "due": "2023-03-10", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 4050.0, "paid": 4050.0, "wo": 0.0, "st": "paid", "qid": "303", "pk": "CAL", "pa": "4dca21f1-0b08-5bfe-bb39-734b1cdc1794", "cu": "62115ef6-9247-5635-98b4-28e333ab4825", "ln": "QB invoice 502004 (id 303), billed to CalPERS Long-Term Care. Paid in full in QuickBooks. QuickBooks shows the number with commas (502,004)."}, {"leg": "502010", "num": "502010-RD", "dt": "2023-04-20", "due": "2023-05-10", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 4050.0, "paid": 4050.0, "wo": 0.0, "st": "paid", "qid": "278", "pk": "CAL", "pa": "4dca21f1-0b08-5bfe-bb39-734b1cdc1794", "cu": "62115ef6-9247-5635-98b4-28e333ab4825", "ln": "QB invoice 502010 (id 278), billed to CalPERS Long-Term Care. Paid in full in QuickBooks. QuickBooks shows the number with commas (502,010)."}, {"leg": "502012", "num": "502012-RD", "dt": "2023-05-31", "due": "2023-06-10", "ps": "2023-06-01", "pe": "2023-06-30", "tot": 4050.0, "paid": 4050.0, "wo": 0.0, "st": "paid", "qid": "287", "pk": "CAL", "pa": "4dca21f1-0b08-5bfe-bb39-734b1cdc1794", "cu": "62115ef6-9247-5635-98b4-28e333ab4825", "ln": "QB invoice 502012 (id 287), billed to CalPERS Long-Term Care. Paid in full in QuickBooks. QuickBooks shows the number with commas (502,012)."}, {"leg": "527009", "num": "527009-RD", "dt": "2023-06-20", "due": "2023-07-01", "ps": "2023-07-01", "pe": "2023-07-31", "tot": 4050.0, "paid": 4050.0, "wo": 0.0, "st": "paid", "qid": "329", "pk": "CAL", "pa": "4dca21f1-0b08-5bfe-bb39-734b1cdc1794", "cu": "62115ef6-9247-5635-98b4-28e333ab4825", "ln": "QB invoice 527009 (id 329), billed to CalPERS Long-Term Care. QuickBooks also bills July 2023 to CalPERS on 557,001 (\"July 1-31st\"). Paid in full in QuickBooks. QuickBooks shows the number with commas (527,009)."}, {"leg": "557001", "num": "557001-RD", "dt": "2023-08-01", "due": "2023-08-01", "ps": "2023-07-01", "pe": "2023-07-31", "tot": 4050.0, "paid": 4050.0, "wo": 0.0, "st": "paid", "qid": "369", "pk": "CAL", "pa": "4dca21f1-0b08-5bfe-bb39-734b1cdc1794", "cu": "62115ef6-9247-5635-98b4-28e333ab4825", "ln": "QB invoice 557001 (id 369), billed to CalPERS Long-Term Care. Paid in full in QuickBooks. QuickBooks shows the number with commas (557,001)."}, {"leg": "557000", "num": "557000-RD", "dt": "2023-09-01", "due": "2023-09-01", "ps": "2023-08-01", "pe": "2023-08-31", "tot": 4050.0, "paid": 4050.0, "wo": 0.0, "st": "paid", "qid": "341", "pk": "CAL", "pa": "4dca21f1-0b08-5bfe-bb39-734b1cdc1794", "cu": "62115ef6-9247-5635-98b4-28e333ab4825", "ln": "QB invoice 557000 (id 341), billed to CalPERS Long-Term Care. Paid in full in QuickBooks. QuickBooks shows the number with commas (557,000)."}, {"leg": "1151034", "num": "1151034-RD", "dt": "2023-09-20", "due": "2023-10-01", "ps": "2023-09-01", "pe": "2023-09-25", "tot": 3375.0, "paid": 3375.0, "wo": 0.0, "st": "paid", "qid": "382", "pk": "CAL", "pa": "4dca21f1-0b08-5bfe-bb39-734b1cdc1794", "cu": "62115ef6-9247-5635-98b4-28e333ab4825", "ln": "QB invoice 1151034 (id 382), billed to CalPERS Long-Term Care. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,034)."}]'::jsonb;
  j_line jsonb := '[{"num": "502000-RD", "d": "Private Room - With Level of Care (QB line, as billed)", "ct": "room_and_board", "q": 1, "u": 500, "a": 500, "ps": "2022-12-23", "pe": "2022-12-31"}, {"num": "502000-RD", "d": "Online payment 3% fee (QB line)", "ct": "other", "q": 1, "u": 15, "a": 15, "ps": "2022-12-23", "pe": "2022-12-31"}, {"num": "502000-RD", "d": "Private Room - With Level of Care - Dec 23-31, 2022 prorated; QB: \"Prorated amount for the month of December. Deposit of $500 was applied\"", "ct": "room_and_board", "q": 1, "u": 940, "a": 940, "ps": "2022-12-23", "pe": "2022-12-31"}, {"num": "502000-RD", "d": "Online payment fee (QB line)", "ct": "other", "q": 1, "u": 28.2, "a": 28.2, "ps": "2022-12-23", "pe": "2022-12-31"}, {"num": "502001-RD", "d": "Private Room - With Level of Care - Jan 2023", "ct": "room_and_board", "q": 1, "u": 4800, "a": 4800, "ps": "2023-01-01", "pe": "2023-01-31"}, {"num": "502001-RD", "d": "Online payment 3% fee (QB line)", "ct": "other", "q": 1, "u": 144, "a": 144, "ps": "2023-01-01", "pe": "2023-01-31"}, {"num": "502002-RD", "d": "Private Room - With Level of Care - Feb 2023 (QB one line of $4,944.00 = $4,800.00 + 3% online fee)", "ct": "room_and_board", "q": 1, "u": 4944, "a": 4944, "ps": "2023-02-01", "pe": "2023-02-28"}, {"num": "502003-RD", "d": "Private Room - With Level of Care - Mar 2023 (family portion)", "ct": "room_and_board", "q": 1, "u": 750, "a": 750, "ps": "2023-03-01", "pe": "2023-03-31"}, {"num": "502007-RD", "d": "Private Room - With Level of Care - Apr 2023 (family portion)", "ct": "room_and_board", "q": 1, "u": 750, "a": 750, "ps": "2023-04-01", "pe": "2023-04-30"}, {"num": "502009-RD", "d": "Private Room - With Level of Care - May 2023 (family portion; QB service date 05/01/2023)", "ct": "room_and_board", "q": 1, "u": 750, "a": 750, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "502009(2)-RD", "d": "Private Room - With Level of Care - Jun 2023 (family portion; period inferred)", "ct": "room_and_board", "q": 1, "u": 750, "a": 750, "ps": "2023-06-01", "pe": "2023-06-30"}, {"num": "502011-RD", "d": "Private Room - With Level of Care - family portion (period inferred as June 2023; QB service date 01/01/2023)", "ct": "room_and_board", "q": 1, "u": 750, "a": 750, "ps": "2023-06-01", "pe": "2023-06-30"}, {"num": "527007-RD", "d": "Private Room - With Level of Care - Jul 2023 (family portion; QB one line of $920.00, service date 07/01/2023)", "ct": "room_and_board", "q": 1, "u": 920, "a": 920, "ps": "2023-07-01", "pe": "2023-07-31"}, {"num": "527013-RD", "d": "Private Room - With Level of Care - family portion (period inferred as July 2023)", "ct": "room_and_board", "q": 1, "u": 750, "a": 750, "ps": "2023-07-01", "pe": "2023-07-31"}, {"num": "527015-RD", "d": "Private Room - With Level of Care - Aug 2023 (family portion)", "ct": "room_and_board", "q": 1, "u": 750, "a": 750, "ps": "2023-08-01", "pe": "2023-08-31"}, {"num": "1151026-RD", "d": "Private Room - With Level of Care - Sep 1-25, 2023 (family portion; QB line quantity 0, amount $750.00)", "ct": "room_and_board", "q": 1, "u": 750, "a": 750, "ps": "2023-09-01", "pe": "2023-09-25"}, {"num": "502004-RD", "d": "Private Room - With Level of Care - Mar 2023 (CalPERS portion; period inferred, QB service date 01/01/2023)", "ct": "room_and_board", "q": 1, "u": 4050, "a": 4050, "ps": "2023-03-01", "pe": "2023-03-31"}, {"num": "502010-RD", "d": "Private Room - With Level of Care - May 2023 (CalPERS portion; period inferred)", "ct": "room_and_board", "q": 1, "u": 4050, "a": 4050, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "502012-RD", "d": "Private Room - With Level of Care - Jun 2023 (CalPERS portion; period inferred, QB service date 01/01/2023)", "ct": "room_and_board", "q": 1, "u": 4050, "a": 4050, "ps": "2023-06-01", "pe": "2023-06-30"}, {"num": "527009-RD", "d": "Private Room - With Level of Care - Jul 2023 (CalPERS portion; period inferred)", "ct": "room_and_board", "q": 1, "u": 4050, "a": 4050, "ps": "2023-07-01", "pe": "2023-07-31"}, {"num": "557001-RD", "d": "Private Room - With Level of Care - Jul 1-31, 2023 (CalPERS portion; QB \"July 1-31st\")", "ct": "room_and_board", "q": 1, "u": 4050, "a": 4050, "ps": "2023-07-01", "pe": "2023-07-31"}, {"num": "557000-RD", "d": "Private Room - With Level of Care - Aug 1-31, 2023 (CalPERS portion; QB \"August 1-31,2023\")", "ct": "room_and_board", "q": 1, "u": 4050, "a": 4050, "ps": "2023-08-01", "pe": "2023-08-31"}, {"num": "1151034-RD", "d": "Private Room - With Level of Care - Sep 1-25, 2023 (CalPERS portion; QB \"September 1-25th, client passed away\", 25 days x $135.00)", "ct": "room_and_board", "q": 1, "u": 3375, "a": 3375, "ps": "2023-09-01", "pe": "2023-09-25"}]'::jsonb;
  j_pay jsonb := '[{"qb": "233", "num": "502000-RD", "a": 515, "d": "2022-12-20", "m": "credit_card", "ref": "022049", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "240", "num": "502000-RD", "a": 968.2, "d": "2023-01-04", "m": "credit_card", "ref": "091231", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "241", "num": "502001-RD", "a": 4944, "d": "2023-01-04", "m": "credit_card", "ref": "093302", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "248", "num": "502002-RD", "a": 4944, "d": "2023-01-31", "m": "credit_card", "ref": "034255", "n": "QuickBooks Payments (credit card) payment, deposited to checking by its QuickBooks Payments system deposit; reference = QuickBooks Payment ID"}, {"qb": "301", "num": "502003-RD", "a": 750, "d": "2023-03-01", "m": "credit_card", "ref": "", "n": "QuickBooks payment method \"QuickBooks Payments-Credit Card\"; no QuickBooks Payment ID recorded on the payment (entered in QuickBooks 06/03/2023, catch-up entry)"}, {"qb": "300", "num": "502007-RD", "a": 750, "d": "2023-03-27", "m": "credit_card", "ref": "", "n": "QuickBooks payment method \"QuickBooks Payments-Credit Card\"; no QuickBooks Payment ID recorded on the payment (entered in QuickBooks 06/03/2023, catch-up entry)"}, {"qb": "274", "num": "502009-RD", "a": 750, "d": "2023-05-02", "m": "credit_card", "ref": "", "n": "QuickBooks payment method \"QuickBooks Payments-Credit Card\"; no QuickBooks Payment ID recorded on the payment (entered in QuickBooks 05/17/2023, catch-up entry)"}, {"qb": "298", "num": "502009(2)-RD", "a": 750, "d": "2023-05-02", "m": "credit_card", "ref": "", "n": "QuickBooks payment method \"QuickBooks Payments-Credit Card\"; no QuickBooks Payment ID recorded on the payment (entered in QuickBooks 06/03/2023, catch-up entry)"}, {"qb": "299", "num": "502011-RD", "a": 750, "d": "2023-05-05", "m": "credit_card", "ref": "", "n": "QuickBooks payment method \"QuickBooks Payments-Credit Card\"; no QuickBooks Payment ID recorded on the payment (entered in QuickBooks 06/03/2023, catch-up entry); QB applied all 920.00 of this payment to invoice 502,011: 750.00 stays on the care invoice and 170.00 is recorded as a PNI deposit for the transportation and co-pay charges"}, {"qb": "338", "num": "527007-RD", "a": 920, "d": "2023-07-05", "m": "check", "ref": "", "n": ""}, {"qb": "337", "num": "527013-RD", "a": 750, "d": "2023-07-05", "m": "check", "ref": "", "n": ""}, {"qb": "354", "num": "527015-RD", "a": 750, "d": "2023-07-28", "m": "check", "ref": "4154", "n": ""}, {"qb": "396", "num": "1151026-RD", "a": 750, "d": "2023-05-05", "m": "check", "ref": "4154", "n": "QuickBooks dates this payment 05/05/2023 (before the invoice) and gives it the same check number 4154 as payment 354; entered in QuickBooks 10/18/2023"}, {"qb": "304", "num": "502004-RD", "a": 4050, "d": "2023-05-17", "m": "other", "ref": "", "n": "no payment method in QuickBooks"}, {"qb": "350", "num": "502010-RD", "a": 4050, "d": "2023-07-19", "m": "other", "ref": "", "n": "no payment method in QuickBooks"}, {"qb": "353", "num": "502012-RD", "a": 4050, "d": "2023-07-28", "m": "check", "ref": "1213270", "n": ""}, {"qb": "405", "num": "527009-RD", "a": 4050, "d": "2023-07-19", "m": "other", "ref": "1212459", "n": "QB check number 1212459; no payment method in QuickBooks"}, {"qb": "404", "num": "557001-RD", "a": 4050, "d": "2023-10-18", "m": "check", "ref": "1220485", "n": ""}, {"qb": "406", "num": "557000-RD", "a": 3919.35, "d": "2023-07-19", "m": "check", "ref": "1220608", "n": "QuickBooks dates this payment 07/19/2023, before the invoice date (entered 10/19/2023)"}, {"qb": "412", "num": "557000-RD", "a": 130.65, "d": "2023-11-13", "m": "check", "ref": "1225440", "n": ""}, {"qb": "393", "num": "1151034-RD", "a": 3375, "d": "2023-09-12", "m": "check", "ref": "3375", "n": ""}]'::jsonb;
  j_pni jsonb := '[{"k": "QB invoice 502011 line \"Transportation\"", "t": "purchase", "a": 150, "d": "2023-05-23", "ds": "Transportation", "src": "QuickBooks legacy", "ref": "502011", "m": null, "n": "Was a 150.00 line on QB invoice 502,011 (id 285, 05/23/2023, service date 04/17/2023); moved to PNI as a purchase (brief rule 5: off-pattern small charge)."}, {"k": "QB invoice 502011 line \"Medication Co-pay\"", "t": "purchase", "a": 20, "d": "2023-05-23", "ds": "Medication co-pay", "src": "QuickBooks legacy", "ref": "502011", "m": null, "n": "Was a 20.00 line on QB invoice 502,011 (id 285, 05/23/2023, item \"Medication Co-pay\"); moved to PNI as a purchase (brief rule 5)."}, {"k": "QB pmt 299 PNI", "t": "deposit", "a": 170, "d": "2023-05-05", "ds": "Transportation and medication co-pay", "src": "Payee", "ref": null, "m": "credit_card", "n": "170.00 of QB payment 299 (920.00, QuickBooks Payments credit card, no Payment ID) that QB applied to invoice 502,011; the transportation and co-pay charges are now PNI purchases, so this part is a PNI deposit."}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='r.|d.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('f4910c062aa510cc6841744a55fc8b61','8d0e07b2d674f3bbc97fe1996d14ff60','5aa46fd7e47fd438e720bd48832f35c2')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629','4dca21f1-0b08-5bfe-bb39-734b1cdc1794','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 3 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','62115ef6-9247-5635-98b4-28e333ab4825','7cab6557-29e6-4925-8565-04dc07ee9558')) <> 3 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'R.', 'D.', '1901-01-01', 'r.|d.|1901-01-01', 'deceased', v_llc, '2022-12-23', '2023-09-25',
          'Former resident, created from the QuickBooks legacy import. move-in 12/23/2022 per the QB customer notes and QB invoice 502,000 (prorated December); passed away 09/25/2023 per the QB customer notes and QB invoice 1151034 ("September 1-25th, client passed away").', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2022-12-23', '2023-09-25', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 12/23/2022 per the QB customer notes and QB invoice 502,000 (prorated December); passed away 09/25/2023 per the QB customer notes and QB invoice 1151034 ("September 1-25th, client passed away").');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, 'monthly', x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,false,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

QB customers 28 (Family Portion) and 31 (Calpers Portion): date of admission 12/23/22; rate $4,800 (CalPERS portion $4,050; family portion $750 from March 2023); passed away 09/25/2023; CalPERS long-term care billing contact calpersltc@illumifin.com. December 2022 - February 2023 were billed to the family in full; from March 2023 the family paid $750 and CalPERS $4,050. QB has two family invoices numbered 502,009 and family invoices for June and July 2023 twice (all paid); a CalPERS invoice for April 2023 is $0.00 (502,008, not imported). 3% online-payment fee lines are on the invoices as billed. The $150.00 transportation charge and the $20.00 medication co-pay on invoice 502,011 are recorded as PNI purchases, and $170.00 of QB payment 299 as the matching PNI deposit.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni[type,amt,date,desc,src,ref,method]', (select jsonb_agg(jsonb_build_array(txn_type,amount,transaction_date,description,source_name,reference_number,payment_method) order by transaction_date,txn_type,amount) from pni_transaction where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 19 or (v_out->>'inv_total')::numeric <> 45966.2 or (v_out->>'pay_total')::numeric <> 45966.2
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'line_total')::numeric <> 45966.2 or (v_out->>'line_count')::int <> 23 or (v_out->>'pay_count')::int <> 21
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 3 or (v_out->>'pni_deposits')::numeric <> 170.0 or (v_out->>'pni_purchases')::numeric <> 170.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 3
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import R.D. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import R.D. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B04';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '42edfbc0-2a0b-55fa-baec-b441006f97b9';
  v_stay uuid := 'e735c747-ad7c-5d9a-b902-3d5468ae76ea';
  v_note uuid := '8730a9ab-a9a1-5517-8a01-c65d3efb50a4';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 30 and 33';
  j_prof jsonb := '[{"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 2500, "s": "2023-04-25", "e": "2023-06-30", "id": "d07cc17e-5c29-5c0a-837c-e26f36913339", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 30 and 33). Private Pay (Resident''s Portion); monthly rate 2,500.00. Never billed by the CRM."}, {"pk": "AAS", "pa": "440376c4-f85f-539b-8b89-e09ef0e43603", "pn": "All About Seniors", "pt": "other", "bt": "other", "rate": 2300, "s": "2023-04-25", "e": "2023-06-30", "id": "8f885647-d665-50fd-84d8-e82be22b5c71", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 30 and 33). All About Seniors; monthly rate 2,300.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"leg": "543000", "num": "543000-WW", "dt": "2023-04-25", "due": "2023-04-25", "ps": "2023-04-25", "pe": "2023-04-30", "tot": 583.0, "paid": 583.0, "wo": 0.0, "st": "paid", "qid": "290", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 543000 (id 290), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks. QuickBooks shows the number with commas (543,000)."}, {"leg": "543003", "num": "543003-WW", "dt": "2023-04-25", "due": "2023-05-01", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 2500.0, "paid": 2500.0, "wo": 0.0, "st": "paid", "qid": "291", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 543003 (id 291), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks. QuickBooks shows the number with commas (543,003)."}, {"leg": "543004", "num": "543004-WW", "dt": "2023-05-20", "due": "2023-06-10", "ps": "2023-06-01", "pe": "2023-06-30", "tot": 2500.0, "paid": 2250.0, "wo": 250.0, "st": "paid", "qid": "292", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 543004 (id 292), billed to Private Pay (Resident''s Portion). Paid $2,250.00 in QuickBooks; the remaining $250.00 was written off by QB payment 1070 (05/15/2024) to Allowance for Bad Debts, recorded here as a write-off, not cash. QuickBooks shows the number with commas (543,004)."}, {"leg": "543001", "num": "543001-WW", "dt": "2023-04-25", "due": "2023-04-25", "ps": "2023-04-25", "pe": "2023-05-23", "tot": 2300.0, "paid": 2300.0, "wo": 0.0, "st": "paid", "qid": "294", "pk": "AAS", "pa": "440376c4-f85f-539b-8b89-e09ef0e43603", "cu": "7b4f932b-2ec1-5d09-aed7-1db3c4ca6f16", "ln": "QB invoice 543001 (id 294), billed to All About Seniors. Paid in full in QuickBooks. QuickBooks shows the number with commas (543,001)."}, {"leg": "543002", "num": "543002-WW", "dt": "2023-04-25", "due": "2023-05-10", "ps": "2023-05-24", "pe": "2023-06-22", "tot": 2300.0, "paid": 2300.0, "wo": 0.0, "st": "paid", "qid": "295", "pk": "AAS", "pa": "440376c4-f85f-539b-8b89-e09ef0e43603", "cu": "7b4f932b-2ec1-5d09-aed7-1db3c4ca6f16", "ln": "QB invoice 543002 (id 295), billed to All About Seniors. Paid in full in QuickBooks. QuickBooks shows the number with commas (543,002)."}, {"leg": "543005", "num": "543005-WW", "dt": "2023-05-20", "due": "2023-06-01", "ps": "2023-06-23", "pe": "2023-06-30", "tot": 690.0, "paid": 690.0, "wo": 0.0, "st": "paid", "qid": "296", "pk": "AAS", "pa": "440376c4-f85f-539b-8b89-e09ef0e43603", "cu": "7b4f932b-2ec1-5d09-aed7-1db3c4ca6f16", "ln": "QB invoice 543005 (id 296), billed to All About Seniors. Paid in full in QuickBooks. QuickBooks shows the number with commas (543,005)."}]'::jsonb;
  j_line jsonb := '[{"num": "543000-WW", "d": "Private Room - With Level of Care - Apr 25-30, 2023 prorated (family portion)", "ct": "room_and_board", "q": 1, "u": 583, "a": 583, "ps": "2023-04-25", "pe": "2023-04-30"}, {"num": "543003-WW", "d": "Private Room - With Level of Care - May 2023 (family portion; period inferred)", "ct": "room_and_board", "q": 1, "u": 2500, "a": 2500, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "543004-WW", "d": "Private Room - With Level of Care - Jun 2023 (family portion; period inferred)", "ct": "room_and_board", "q": 1, "u": 2500, "a": 2500, "ps": "2023-06-01", "pe": "2023-06-30"}, {"num": "543001-WW", "d": "Private Room - With Level of Care - Apr 25 - May 23, 2023 (All About Seniors portion; QB \"Prorated 4/25-5/23\")", "ct": "room_and_board", "q": 1, "u": 2300, "a": 2300, "ps": "2023-04-25", "pe": "2023-05-23"}, {"num": "543002-WW", "d": "Private Room - With Level of Care - May 24 - Jun 22, 2023 (All About Seniors portion; QB \"5/24-6/22\")", "ct": "room_and_board", "q": 1, "u": 2300, "a": 2300, "ps": "2023-05-24", "pe": "2023-06-22"}, {"num": "543005-WW", "d": "Private Room - With Level of Care - Jun 23-30, 2023 (All About Seniors portion; QB \"6/23-/6/30\")", "ct": "room_and_board", "q": 1, "u": 690, "a": 690, "ps": "2023-06-23", "pe": "2023-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "359", "num": "543000-WW", "a": 583, "d": "2023-08-07", "m": "check", "ref": "1725", "n": ""}, {"qb": "335", "num": "543003-WW", "a": 2500, "d": "2023-06-30", "m": "other", "ref": "", "n": "no payment method in QuickBooks"}, {"qb": "351", "num": "543004-WW", "a": 1000, "d": "2023-07-24", "m": "other", "ref": "", "n": "no payment method in QuickBooks"}, {"qb": "377", "num": "543004-WW", "a": 500, "d": "2023-08-31", "m": "check", "ref": "1726", "n": ""}, {"qb": "387", "num": "543004-WW", "a": 500, "d": "2023-09-29", "m": "check", "ref": "1754", "n": ""}, {"qb": "411", "num": "543004-WW", "a": 250, "d": "2023-11-09", "m": "check", "ref": "1756", "n": ""}, {"qb": "360", "num": "543001-WW", "a": 2300, "d": "2023-08-04", "m": "check", "ref": "12217", "n": ""}, {"qb": "358", "num": "543002-WW", "a": 2300, "d": "2023-07-31", "m": "check", "ref": "12205", "n": ""}, {"qb": "376", "num": "543005-WW", "a": 690, "d": "2023-08-31", "m": "check", "ref": "12220", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='wy.|wa.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('ddc9e25dff4b8fe2cba023f7b7f87b52','cb6b99cddb959131772b877fc64f125b','d866e97b7e202e23e008a90253b0d605','466b1c8317275b512be683dd26fbd6a4')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('440376c4-f85f-539b-8b89-e09ef0e43603','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','7b4f932b-2ec1-5d09-aed7-1db3c4ca6f16')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Wy.', 'Wa.', '1901-01-01', 'wy.|wa.|1901-01-01', 'deceased', v_llc, '2023-04-25', '2023-06-28',
          'Former resident, created from the QuickBooks legacy import. move-in 04/25/2023 and passed away 06/28/2023 per the QB customer notes; QB billed through 06/30/2023.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2023-04-25', '2023-06-28', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 04/25/2023 and passed away 06/28/2023 per the QB customer notes; QB billed through 06/30/2023.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, 'monthly', x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,false,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

QB customers 30 (PT, family portion) and 33 (AAS, All About Seniors): date of admission 4/25/23; passed away 6/28/23; rate $4,800 = $2,500 family + $2,300 All About Seniors (billed in 30-day periods). QB wrote off $250.00 of the June 2023 family invoice 543,004 to Allowance for Bad Debts on 05/15/2024.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni[type,amt,date,desc,src,ref,method]', (select jsonb_agg(jsonb_build_array(txn_type,amount,transaction_date,description,source_name,reference_number,payment_method) order by transaction_date,txn_type,amount) from pni_transaction where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 10873.0 or (v_out->>'pay_total')::numeric <> 10623.0
     or (v_out->>'inv_wo')::numeric <> 250.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'line_total')::numeric <> 10873.0 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 9
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Wy.Wa. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Wy.Wa. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B04';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '94c5c647-319c-520b-bace-b53696fce88a';
  v_stay uuid := 'f49e1938-48fa-5df5-848d-c480fc9e9ebd';
  v_note uuid := '41e656b3-d40c-5941-b916-71f55b69f25c';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 32';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 6700, "s": "2023-05-19", "e": "2023-05-24", "id": "fd5b7693-ed98-5330-bc42-5ea9c6f82a07", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 32). Private Pay (Full); monthly rate 6,700.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"leg": "552001", "num": "552001-JL", "dt": "2023-05-23", "due": "2023-06-10", "ps": "2023-05-19", "pe": "2023-05-31", "tot": 6700.0, "paid": 6700.0, "wo": 0.0, "st": "paid", "qid": "281", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 552001 (id 281), billed to Private Pay (Full). Period end 05/31/2023 is inferred; QuickBooks gives only the service date 05/19/2023. Paid in full in QuickBooks. QuickBooks shows the number with commas (552,001)."}]'::jsonb;
  j_line jsonb := '[{"num": "552001-JL", "d": "Private Room - With Level of Care - from May 19, 2023 (QB service date 05/19/2023; billed the $6,700.00 monthly rate)", "ct": "room_and_board", "q": 1, "u": 6700, "a": 6700, "ps": "2023-05-19", "pe": "2023-05-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "282", "num": "552001-JL", "a": 6700, "d": "2023-05-23", "m": "check", "ref": "", "n": "QB method Check, no check number"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='jk.|le.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('f827a18475d6e253e31824d73eda46a3','436effc24198ac08fa347acc9f60ae6b')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Jk.', 'Le.', '1901-01-01', 'jk.|le.|1901-01-01', 'deceased', v_llc, '2023-05-19', '2023-05-24',
          'Former resident, created from the QuickBooks legacy import. move-in 05/19/2023 and passed away 05/24/2023 per the QB customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2023-05-19', '2023-05-24', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 05/19/2023 and passed away 05/24/2023 per the QB customer notes.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, 'monthly', x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,false,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

QB customer 32 (Retired Accounts sub-customer): date of admission 5/19/23; passed away 5/24/23; rate $6,700 (hospice). One QB invoice, paid in full.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni[type,amt,date,desc,src,ref,method]', (select jsonb_agg(jsonb_build_array(txn_type,amount,transaction_date,description,source_name,reference_number,payment_method) order by transaction_date,txn_type,amount) from pni_transaction where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 6700.0 or (v_out->>'pay_total')::numeric <> 6700.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'line_total')::numeric <> 6700.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Jk.Le. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Jk.Le. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B04';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '508bf5ef-7416-5c93-96db-3212f994bb38';
  v_stay uuid := '7e11119d-a121-5177-bdd9-a4f46383b4ec';
  v_note uuid := '689c5a3d-a780-5717-a804-39c396eb58e5';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 35 and 36';
  j_prof jsonb := '[{"pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 5774, "s": "2023-07-11", "e": "2023-08-31", "id": "7e4977da-9e7c-51dd-9069-c97c976ac03a", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 35 and 36). MasterCare Long-Term; monthly rate 5,774.00. Never billed by the CRM."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1026, "s": "2023-07-11", "e": "2023-08-31", "id": "e0bdd7a7-6363-593b-8eb2-9b7e5f1d7b29", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 35 and 36). Private Pay (Resident''s Portion); monthly rate 1,026.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"leg": "527017", "num": "527017-SF", "dt": "2023-07-17", "due": "2023-07-17", "ps": "2023-07-11", "pe": "2023-07-31", "tot": 4041.8, "paid": 4041.8, "wo": 0.0, "st": "paid", "qid": "342", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 527017 (id 342), billed to MasterCare Long-Term. Paid in full in QuickBooks. QuickBooks shows the number with commas (527,017)."}, {"leg": "527020", "num": "527020-SF", "dt": "2023-07-20", "due": "2023-08-10", "ps": "2023-08-01", "pe": "2023-08-31", "tot": 5774.0, "paid": 5774.0, "wo": 0.0, "st": "paid", "qid": "347", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 527020 (id 347), billed to MasterCare Long-Term. Paid in full in QuickBooks. QuickBooks shows the number with commas (527,020)."}, {"leg": "527018", "num": "527018-SF", "dt": "2023-07-17", "due": "2023-08-16", "ps": "2023-07-11", "pe": "2023-07-31", "tot": 718.2, "paid": 718.2, "wo": 0.0, "st": "paid", "qid": "344", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 527018 (id 344), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks. QuickBooks shows the number with commas (527,018)."}, {"leg": "527019", "num": "527019-SF", "dt": "2023-07-20", "due": "2023-08-01", "ps": "2023-08-01", "pe": "2023-08-31", "tot": 1026.0, "paid": 718.0, "wo": 308.0, "st": "paid", "qid": "346", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 527019 (id 346), billed to Private Pay (Resident''s Portion). Paid $718.00 in QuickBooks; the remaining $308.00 was written off by QB payment 450 (12/12/2023) to Allowance for Bad Debts, recorded here as a write-off, not cash. QuickBooks shows the number with commas (527,019)."}]'::jsonb;
  j_line jsonb := '[{"num": "527017-SF", "d": "Private Room - With Level of Care - Jul 11-31, 2023 prorated (MasterCare portion)", "ct": "room_and_board", "q": 1, "u": 4041.8, "a": 4041.8, "ps": "2023-07-11", "pe": "2023-07-31"}, {"num": "527020-SF", "d": "Private Room - With Level of Care - Aug 2023 (MasterCare portion)", "ct": "room_and_board", "q": 1, "u": 5774, "a": 5774, "ps": "2023-08-01", "pe": "2023-08-31"}, {"num": "527018-SF", "d": "Private Room - With Level of Care - Jul 11-31, 2023 prorated (resident portion)", "ct": "room_and_board", "q": 1, "u": 718.2, "a": 718.2, "ps": "2023-07-11", "pe": "2023-07-31"}, {"num": "527019-SF", "d": "Private Room - With Level of Care - Aug 2023 (resident portion)", "ct": "room_and_board", "q": 1, "u": 1026, "a": 1026, "ps": "2023-08-01", "pe": "2023-08-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "372", "num": "527017-SF", "a": 4041.8, "d": "2023-08-23", "m": "check", "ref": "6670783", "n": ""}, {"qb": "385", "num": "527020-SF", "a": 5774, "d": "2023-09-22", "m": "check", "ref": "6830918", "n": ""}, {"qb": "349", "num": "527018-SF", "a": 718.2, "d": "2023-07-18", "m": "other", "ref": "", "n": "no payment method in QuickBooks"}, {"qb": "363", "num": "527019-SF", "a": 718, "d": "2023-08-09", "m": "check", "ref": "5106", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='st.|fa.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('c09e434ae5ffe00d63672e3e10ff941e','59db198bbf04d1dcac97038e55f4bbff','135bb6693a5d8dcb5dc6711f6ff3fe58')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'St.', 'Fa.', '1901-01-01', 'st.|fa.|1901-01-01', 'discharged', v_llc, '2023-07-11', '2023-08-31',
          'Former resident, created from the QuickBooks legacy import. move-in 07/11/2023 per the QB customer notes (QB prorated July = 21 days); last billed day 08/31/2023 (September 2023 invoices are voided in QB) - discharge date inferred from billing.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2023-07-11', '2023-08-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 07/11/2023 per the QB customer notes (QB prorated July = 21 days); last billed day 08/31/2023 (September 2023 invoices are voided in QB) - discharge date inferred from billing.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, 'monthly', x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,false,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

QB customers 35 (Mastercare) and 36 (PT Portion): move-in 7/11/2023; rate $6,800 = MasterCare $5,774 + resident $1,026. MasterCare invoices recorded as MasterCare Long-Term (inferred: monthly rate with a resident share; QB does not say long-term or recuperative). QB wrote off $308.00 of the August 2023 resident invoice 527,019 to Allowance for Bad Debts on 12/12/2023. September 2023 invoices 1151028 and 1151023 are voided in QB.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni[type,amt,date,desc,src,ref,method]', (select jsonb_agg(jsonb_build_array(txn_type,amount,transaction_date,description,source_name,reference_number,payment_method) order by transaction_date,txn_type,amount) from pni_transaction where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 11560.0 or (v_out->>'pay_total')::numeric <> 11252.0
     or (v_out->>'inv_wo')::numeric <> 308.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'line_total')::numeric <> 11560.0 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import St.Fa. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import St.Fa. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B04';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '5efbadcd-d2d7-5a42-867e-5c5baefeda80';
  v_stay uuid := 'f9bda0b3-818a-53f4-a4d1-9eb8384ddffe';
  v_note uuid := 'a6dcc5d0-4334-5718-b5a5-b81d999cdec9';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 37';
  j_prof jsonb := '[{"pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "pn": "ASC", "pt": "asc", "bt": "long_term", "rate": 5700, "s": "2023-07-12", "e": "2023-09-30", "id": "9c519f13-f518-57d9-83ba-33a4cf2ba990", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 37). ASC; monthly rate 5,700.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"leg": "1151021", "num": "1151021-KS", "dt": "2023-08-08", "due": "2023-08-08", "ps": "2023-07-12", "pe": "2023-07-31", "tot": 3800.0, "paid": 3800.0, "wo": 0.0, "st": "paid", "qid": "361", "pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "cu": "f8361d76-7253-4dfc-a4b0-f8079f1c21df", "ln": "QB invoice 1151021 (id 361), billed to ASC. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,021)."}, {"leg": "1151022", "num": "1151022-KS", "dt": "2023-08-08", "due": "2023-08-22", "ps": "2023-08-01", "pe": "2023-08-31", "tot": 5700.0, "paid": 5700.0, "wo": 0.0, "st": "paid", "qid": "362", "pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "cu": "f8361d76-7253-4dfc-a4b0-f8079f1c21df", "ln": "QB invoice 1151022 (id 362), billed to ASC. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,022)."}, {"leg": "1151024", "num": "1151024-KS", "dt": "2023-08-20", "due": "2023-09-10", "ps": "2023-09-01", "pe": "2023-09-30", "tot": 5700.0, "paid": 5700.0, "wo": 0.0, "st": "paid", "qid": "366", "pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "cu": "f8361d76-7253-4dfc-a4b0-f8079f1c21df", "ln": "QB invoice 1151024 (id 366), billed to ASC. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,024)."}]'::jsonb;
  j_line jsonb := '[{"num": "1151021-KS", "d": "Private Room - With Level of Care - Jul 12-31, 2023 prorated (QB \"Prorated for July\")", "ct": "room_and_board", "q": 1, "u": 3800, "a": 3800, "ps": "2023-07-12", "pe": "2023-07-31"}, {"num": "1151022-KS", "d": "Private Room - With Level of Care - Aug 2023 (QB service date 08/01/2023)", "ct": "room_and_board", "q": 1, "u": 5700, "a": 5700, "ps": "2023-08-01", "pe": "2023-08-31"}, {"num": "1151024-KS", "d": "Private Room - With Level of Care - Sep 2023", "ct": "room_and_board", "q": 1, "u": 5700, "a": 5700, "ps": "2023-09-01", "pe": "2023-09-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "371", "num": "1151021-KS", "a": 3800, "d": "2023-08-15", "m": "check", "ref": "3971", "n": "One QuickBooks check payment of $9,500.00 applied to 2 invoices"}, {"qb": "371", "num": "1151022-KS", "a": 5700, "d": "2023-08-15", "m": "check", "ref": "3971", "n": "One QuickBooks check payment of $9,500.00 applied to 2 invoices"}, {"qb": "374", "num": "1151024-KS", "a": 5700, "d": "2023-08-28", "m": "check", "ref": "3997", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='kn.|smi.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('570b7abb9485cbb9301f026546bea56f','938184891b235954aac08745a936d425','06247d5c1a362788cb8d9ef362f0b4f5')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('56c79940-9718-4031-9f38-6e6f1ab00283')) <> 1 or (select count(*) from accounting_customer where id in ('f8361d76-7253-4dfc-a4b0-f8079f1c21df')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Kn.', 'Smi.', '1901-01-01', 'kn.|smi.|1901-01-01', 'discharged', v_llc, '2023-07-12', '2023-09-30',
          'Former resident, created from the QuickBooks legacy import. move-in 07/12/2023 per the QB customer notes (QB prorated July = 20 days); last billed day 09/30/2023 (QB invoice 1151024; the next invoice 1151031 is voided in QB) - discharge date inferred from billing.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2023-07-12', '2023-09-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 07/12/2023 per the QB customer notes (QB prorated July = 20 days); last billed day 09/30/2023 (QB invoice 1151024; the next invoice 1151031 is voided in QB) - discharge date inferred from billing.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, 'monthly', x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,false,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

QB customer 37 (name tagged "(ASC)"): date of admission 7/12/2023; rate $5,700; billing code TCP. Billed to ASC (from the QB customer name). Invoice 1151031 (October 2023) is voided in QB.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni[type,amt,date,desc,src,ref,method]', (select jsonb_agg(jsonb_build_array(txn_type,amount,transaction_date,description,source_name,reference_number,payment_method) order by transaction_date,txn_type,amount) from pni_transaction where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 15200.0 or (v_out->>'pay_total')::numeric <> 15200.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'line_total')::numeric <> 15200.0 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Kn.Smi. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Kn.Smi. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B04';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '2def7312-c507-5f3c-9f80-131daa633116';
  v_stay uuid := 'f06309cd-3ec6-5c2b-ad32-b2aaed2afdd7';
  v_note uuid := '4f7c6921-2265-564a-91c5-cbd857d6f544';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 34';
  j_prof jsonb := '[{"pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "pn": "Dignity Health", "pt": "other", "bt": "other", "rate": 5000, "s": "2023-01-01", "e": "2024-04-08", "id": "cbe24089-3081-5b26-b9e3-9b4b092beee8", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 34). Dignity Health; monthly rate 5,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"leg": "1151015", "num": "1151015-SAM", "dt": "2023-01-31", "due": "2023-02-10", "ps": "2023-01-01", "pe": "2023-01-31", "tot": 5166.77, "paid": 5166.77, "wo": 0.0, "st": "paid", "qid": "311", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1151015 (id 311), billed to Dignity Health. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,015)."}, {"leg": "1151016", "num": "1151016-SAM", "dt": "2023-02-28", "due": "2023-03-10", "ps": "2023-02-01", "pe": "2023-02-28", "tot": 4667.0, "paid": 4667.0, "wo": 0.0, "st": "paid", "qid": "313", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1151016 (id 313), billed to Dignity Health. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,016)."}, {"leg": "1151017", "num": "1151017-SAM", "dt": "2023-03-31", "due": "2023-04-10", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 5166.77, "paid": 5166.77, "wo": 0.0, "st": "paid", "qid": "315", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1151017 (id 315), billed to Dignity Health. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,017)."}, {"leg": "1151018", "num": "1151018-SAM", "dt": "2023-04-30", "due": "2023-05-10", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 5000.1, "paid": 5000.1, "wo": 0.0, "st": "paid", "qid": "317", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1151018 (id 317), billed to Dignity Health. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,018)."}, {"leg": "1151019", "num": "1151019-SAM", "dt": "2023-05-31", "due": "2023-06-10", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 5166.77, "paid": 5166.77, "wo": 0.0, "st": "paid", "qid": "318", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1151019 (id 318), billed to Dignity Health. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,019)."}, {"leg": "1151020", "num": "1151020-SAM", "dt": "2023-06-01", "due": "2023-06-30", "ps": "2023-06-01", "pe": "2023-06-30", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "356", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1151020 (id 356), billed to Dignity Health. The number 1151,020 is also used in QuickBooks by a credit memo of another customer; that credit memo is not imported. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,020)."}, {"leg": "1151021R5", "num": "1151021R5-SAM", "dt": "2023-08-01", "due": "2023-08-16", "ps": "2023-07-01", "pe": "2023-07-31", "tot": 5166.77, "paid": 5166.77, "wo": 0.0, "st": "paid", "qid": "352", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1151021R5 (id 352), billed to Dignity Health. QuickBooks shows the number as 1,151,021R5. Paid in full in QuickBooks."}, {"leg": "1151022R2", "num": "1151022R2-SAM", "dt": "2023-09-01", "due": "2023-09-16", "ps": "2023-08-01", "pe": "2023-08-31", "tot": 5166.77, "paid": 5166.77, "wo": 0.0, "st": "paid", "qid": "373", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1151022R2 (id 373), billed to Dignity Health. Paid in full in QuickBooks."}, {"leg": "1151023R", "num": "1151023R-SAM", "dt": "2023-09-30", "due": "2023-10-15", "ps": "2023-09-01", "pe": "2023-09-30", "tot": 5000.1, "paid": 5000.1, "wo": 0.0, "st": "paid", "qid": "386", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1151023R (id 386), billed to Dignity Health. Paid in full in QuickBooks."}, {"leg": "1151025(2)", "num": "1151025(2)-SAM", "dt": "2023-11-30", "due": "2023-12-30", "ps": "2023-11-01", "pe": "2023-11-30", "tot": 5000.1, "paid": 5000.1, "wo": 0.0, "st": "paid", "qid": "416", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1151025(2) (id 416), billed to Dignity Health. Paid in full in QuickBooks."}, {"leg": "1151026(2)", "num": "1151026(2)-SAM", "dt": "2023-12-31", "due": "2024-01-30", "ps": "2023-12-01", "pe": "2023-12-31", "tot": 5166.77, "paid": 5166.77, "wo": 0.0, "st": "paid", "qid": "464", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1151026(2) (id 464), billed to Dignity Health. Paid in full in QuickBooks."}, {"leg": "1151069", "num": "1151069-SAM", "dt": "2024-01-31", "due": "2024-03-01", "ps": "2024-01-01", "pe": "2024-01-31", "tot": 5166.77, "paid": 5166.77, "wo": 0.0, "st": "paid", "qid": "478", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1151069 (id 478), billed to Dignity Health. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,069)."}, {"leg": "1151028(2)", "num": "1151028(2)-SAM", "dt": "2024-02-29", "due": "2024-03-30", "ps": "2024-02-01", "pe": "2024-02-29", "tot": 4833.43, "paid": 4833.43, "wo": 0.0, "st": "paid", "qid": "498", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1151028(2) (id 498), billed to Dignity Health. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1151015-SAM", "d": "Private Room - With Level of Care - Jan 2023 (31 days)", "ct": "room_and_board", "q": 1, "u": 5166.77, "a": 5166.77, "ps": "2023-01-01", "pe": "2023-01-31"}, {"num": "1151016-SAM", "d": "Private Room - With Level of Care - Feb 2023 (28 days)", "ct": "room_and_board", "q": 1, "u": 4667, "a": 4667, "ps": "2023-02-01", "pe": "2023-02-28"}, {"num": "1151017-SAM", "d": "Private Room - With Level of Care - Mar 2023 (31 days)", "ct": "room_and_board", "q": 1, "u": 5166.77, "a": 5166.77, "ps": "2023-03-01", "pe": "2023-03-31"}, {"num": "1151018-SAM", "d": "Private Room - With Level of Care - Apr 2023 (30 days)", "ct": "room_and_board", "q": 1, "u": 5000.1, "a": 5000.1, "ps": "2023-04-01", "pe": "2023-04-30"}, {"num": "1151019-SAM", "d": "Private Room - With Level of Care - May 2023 (31 days)", "ct": "room_and_board", "q": 1, "u": 5166.77, "a": 5166.77, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "1151020-SAM", "d": "Private Room - With Level of Care - Jun 2023 (period inferred)", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2023-06-01", "pe": "2023-06-30"}, {"num": "1151021R5-SAM", "d": "Private Room - With Level of Care - Jul 2023 (QB \"With Level of Care July\")", "ct": "room_and_board", "q": 1, "u": 5166.77, "a": 5166.77, "ps": "2023-07-01", "pe": "2023-07-31"}, {"num": "1151022R2-SAM", "d": "Private Room - With Level of Care - Aug 2023 (period inferred)", "ct": "room_and_board", "q": 1, "u": 5166.77, "a": 5166.77, "ps": "2023-08-01", "pe": "2023-08-31"}, {"num": "1151023R-SAM", "d": "Private Room - With Level of Care - Sep 2023", "ct": "room_and_board", "q": 1, "u": 5000.1, "a": 5000.1, "ps": "2023-09-01", "pe": "2023-09-30"}, {"num": "1151025(2)-SAM", "d": "Private Room - With Level of Care - Nov 2023 (QB \"With level of care - Nov\")", "ct": "room_and_board", "q": 1, "u": 5000.1, "a": 5000.1, "ps": "2023-11-01", "pe": "2023-11-30"}, {"num": "1151026(2)-SAM", "d": "Private Room - With Level of Care - Dec 2023", "ct": "room_and_board", "q": 1, "u": 5166.77, "a": 5166.77, "ps": "2023-12-01", "pe": "2023-12-31"}, {"num": "1151069-SAM", "d": "Private Room - With Level of Care - Jan 2024 (payment memo \"For 1151027 January\")", "ct": "room_and_board", "q": 1, "u": 5166.77, "a": 5166.77, "ps": "2024-01-01", "pe": "2024-01-31"}, {"num": "1151028(2)-SAM", "d": "Private Room - With Level of Care - Feb 2024 (29 days; QB memo \"Feb\")", "ct": "room_and_board", "q": 1, "u": 4833.43, "a": 4833.43, "ps": "2024-02-01", "pe": "2024-02-29"}]'::jsonb;
  j_pay jsonb := '[{"qb": "312", "num": "1151015-SAM", "a": 5166.77, "d": "2023-02-25", "m": "other", "ref": "", "n": "no payment method in QuickBooks"}, {"qb": "314", "num": "1151016-SAM", "a": 4667, "d": "2023-03-21", "m": "other", "ref": "", "n": "no payment method in QuickBooks"}, {"qb": "316", "num": "1151017-SAM", "a": 5166.77, "d": "2023-04-11", "m": "other", "ref": "", "n": "no payment method in QuickBooks"}, {"qb": "348", "num": "1151018-SAM", "a": 5000.1, "d": "2023-07-18", "m": "other", "ref": "", "n": "no payment method in QuickBooks"}, {"qb": "355", "num": "1151019-SAM", "a": 5166.77, "d": "2023-07-28", "m": "check", "ref": "3816689", "n": "One Dignity check 3816689 recorded in QuickBooks as two payments (355 and 357)"}, {"qb": "357", "num": "1151020-SAM", "a": 5000, "d": "2023-07-28", "m": "check", "ref": "3816689", "n": "One Dignity check 3816689 recorded in QuickBooks as two payments (355 and 357)"}, {"qb": "413", "num": "1151021R5-SAM", "a": 5166.77, "d": "2023-11-13", "m": "check", "ref": "3857605", "n": "One QuickBooks check payment of $10,333.54 applied to 2 invoices"}, {"qb": "413", "num": "1151022R2-SAM", "a": 5166.77, "d": "2023-11-13", "m": "check", "ref": "3857605", "n": "One QuickBooks check payment of $10,333.54 applied to 2 invoices"}, {"qb": "415", "num": "1151023R-SAM", "a": 5000.1, "d": "2023-11-16", "m": "check", "ref": "3861009", "n": ""}, {"qb": "889", "num": "1151025(2)-SAM", "a": 5000.1, "d": "2024-03-12", "m": "check", "ref": "3904810", "n": "QB memo: Nov"}, {"qb": "925", "num": "1151026(2)-SAM", "a": 5166.77, "d": "2024-03-27", "m": "check", "ref": "3910532", "n": ""}, {"qb": "516", "num": "1151069-SAM", "a": 5166.77, "d": "2024-03-05", "m": "check", "ref": "3900760", "n": "QB memo: For 1151027 January; recorded straight to Checking in QuickBooks"}, {"qb": "922", "num": "1151028(2)-SAM", "a": 4833.43, "d": "2024-03-26", "m": "check", "ref": "3907423", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='sa.|me.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('b09b7d8d249f17d738683c8f0db0ebaa','9a7fc07b3e82a55ce518e38db4a67dce')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('66666666-7777-4888-8999-aaaaaaaaaaaa')) <> 1 or (select count(*) from accounting_customer where id in ('11111111-2222-4333-8444-555555555555')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Sa.', 'Me.', '1901-01-01', 'sa.|me.|1901-01-01', 'deceased', v_llc, '2021-12-23', '2024-04-08',
          'Former resident, created from the QuickBooks legacy import. move-in 12/23/2021 and passed away 04/08/2024 per the QB customer notes; QB invoices run January 2023 - March 2024 (March 2024 held for the accountant).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2021-12-23', '2024-04-08', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 12/23/2021 and passed away 04/08/2024 per the QB customer notes; QB invoices run January 2023 - March 2024 (March 2024 held for the accountant).');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, 'monthly', x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,false,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

QB customer 34 (name tagged "(Dignity)"): date of admission 12/23/21; LOA 12/30/23; passed away 04/08/24; rate $5,000 (daily $166.67), private room, paid by Dignity. QB has no invoices before January 2023. October 2023 is a $0.00 QB invoice (1151042), not imported. Not imported (held for the accountant): invoice 1151081 (March 2024, $5,166.77) and its payment (check 3925977, 05/07/2024) deposited to the deleted "B2B Trust Transfers" account.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni[type,amt,date,desc,src,ref,method]', (select jsonb_agg(jsonb_build_array(txn_type,amount,transaction_date,description,source_name,reference_number,payment_method) order by transaction_date,txn_type,amount) from pni_transaction where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase'),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 13 or (v_out->>'inv_total')::numeric <> 65668.12 or (v_out->>'pay_total')::numeric <> 65668.12
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'line_total')::numeric <> 65668.12 or (v_out->>'line_count')::int <> 13 or (v_out->>'pay_count')::int <> 13
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Sa.Me. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Sa.Me. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
