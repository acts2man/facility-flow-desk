-- QuickBooks legacy import, Villa Natomas Elderly Care (CRM LLC-0011, home #19): eight former residents who are in
-- QuickBooks but not in the CRM. Batch QB-LEGACY-2026-12-LLC0011-P3-B06.
-- Each is a new INACTIVE legacy resident (placeholder initials; real names are filled afterwards by one exact-id update,
-- so they never appear in this public repository; 1901-01-01 stands in for the date of birth), stay history #1 at home #19,
-- ended profiles (one per payer QuickBooks billed), one internal note with the QuickBooks customer notes, and the
-- QuickBooks invoices and payments:
--   Aa.Rn.: 3 invoices $14,843.00 (4 lines), 4 payment rows $14,843.00, 1 profile(s), open balance $0.00.
--   Ag.Mz.: 7 invoices $39,000.00 (8 lines), 9 payment rows $39,000.00, 1 profile(s), open balance $0.00.
--   Ay.Tg.: 5 invoices $12,107.41 (5 lines), 7 payment rows $12,107.41, 2 profile(s), open balance $0.00.
--   Sl.Mk.: 2 invoices $8,709.67 (2 lines), 2 payment rows $8,709.67, 1 profile(s), open balance $0.00.
--   Cs.Pt.: 4 invoices $13,790.32 (4 lines), 5 payment rows $13,790.32, 1 profile(s), open balance $0.00.
--   Pr.Mi.: 6 invoices $17,400.00 (6 lines), 6 payment rows $17,400.00, 2 profile(s), open balance $0.00.
--   Jd.Cd.: 9 invoices $31,459.46 (10 lines), 13 payment rows $31,459.46, 2 profile(s), open balance $0.00.
--   Cl.Gv.: 3 invoices $15,861.46 (4 lines), 3 payment rows $15,861.46, 1 profile(s), open balance $0.00.
-- Payers: existing ones only (Private Pay Full, Resident's Portion, MasterCare Long-Term, MasterCare Recuperative, ILS); no payer is created.
-- Left out (held for the accountant): one credit-balance clearing invoice and the part of a QuickBooks Payments payment applied
-- to it, and one ILS invoice whose QuickBooks payment no bank deposit backs; voided invoices.
-- Due dates are QuickBooks's own due dates. Two MasterCare Recuperative invoices keep QuickBooks's $100.00 late-fee line and are flagged late_fee_applied.
-- No transportation, co-pay, $75 or $150 line in this batch, so no PNI row.
-- Nothing here bills, schedules or emails. No assignment, bed or occupancy row. Each block is guarded and all-or-nothing:
-- any existing id, name fingerprint, invoice number or QuickBooks payment id, a missing payer, or any post-check mismatch,
-- rolls that block back with a WARNING (never fails the deploy; re-running writes nothing). Proof: local Postgres 16 runs
-- after batches B01-B05 (b06/migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B06';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '7640bcff-d01e-5a19-89e4-9433d74ab42c';
  v_stay uuid := '638b50fe-e28c-54a6-95d4-b1d6f4b9a8a6';
  v_note uuid := '6dd00201-6a15-5adc-a61f-e17473c43820';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 201';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 5000, "s": "2024-09-02", "e": "2024-11-30", "rt": "monthly", "id": "1cc04abd-c2d5-5924-b145-d4a3c742d419", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 201). Private Pay (Full); monthly rate 5,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1151124", "num": "1151124-AA", "dt": "2024-09-03", "due": "2024-09-10", "ps": "2024-09-02", "pe": "2024-10-02", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "1354", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151124 (id 1354), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,124)."}, {"lf": false, "leg": "1151128", "num": "1151128-AA", "dt": "2024-09-20", "due": "2024-10-03", "ps": "2024-10-03", "pe": "2024-10-31", "tot": 4843.0, "paid": 4843.0, "wo": 0.0, "st": "paid", "qid": "1385", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151128 (id 1385), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,128)."}, {"lf": false, "leg": "1151130", "num": "1151130-AA", "dt": "2024-10-14", "due": "2024-11-10", "ps": "2024-11-01", "pe": "2024-11-30", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "1482", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151130 (id 1482), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,130)."}]'::jsonb;
  j_line jsonb := '[{"num": "1151124-AA", "d": "Private Room - With Level of Care - Sep 2 - Oct 2, 2024 (QB \"With Level of Care\")", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2024-09-02", "pe": "2024-10-02"}, {"num": "1151124-AA", "d": "Deposit (QB line)", "ct": "other", "q": 1, "u": 500, "a": 500, "ps": "2024-09-02", "pe": "2024-10-02"}, {"num": "1151128-AA", "d": "Private Room - With Level of Care - Oct 3-31, 2024 prorated (QB \"October prorated\", service date 10/03)", "ct": "room_and_board", "q": 1, "u": 4843, "a": 4843, "ps": "2024-10-03", "pe": "2024-10-31"}, {"num": "1151130-AA", "d": "Private Room - With Level of Care - Nov 2024", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2024-11-01", "pe": "2024-11-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1384", "num": "1151124-AA", "a": 500, "d": "2024-09-04", "m": "check", "ref": "6953", "n": ""}, {"qb": "1355", "num": "1151124-AA", "a": 4500, "d": "2024-09-04", "m": "check", "ref": "1122", "n": ""}, {"qb": "1452", "num": "1151128-AA", "a": 4843, "d": "2024-10-04", "m": "check", "ref": "1125", "n": ""}, {"qb": "1505", "num": "1151130-AA", "a": 5000, "d": "2024-10-25", "m": "check", "ref": "1126", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='aa.|rn.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('583c886ff519529590fb08b731346ead','875f8a46701bb0f0e40cc71e569ddc62','c8db1c4b69d606f6e63fdfb6ba555b83')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Aa.', 'Rn.', '1901-01-01', 'aa.|rn.|1901-01-01', 'discharged', v_llc, '2024-09-02', '2024-11-30',
          'Former resident, created from the QuickBooks legacy import. move-in 09/02/2024 and moved out 11/30/2024 per the QB customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-09-02', '2024-11-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 09/02/2024 and moved out 11/30/2024 per the QB customer notes.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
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

QB customer 201 (deleted): date of admission 9/2/2024; moved out 11/30/24; rate $5,000, private room. QB invoice 1151124 has a $4,500.00 care line and a $500.00 "Deposit" line, paid by two checks. All payments are checks. Voided $0.00 invoice 1151139 is not imported.',v_llc,false,'app_manager');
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
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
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
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 14843.0 or (v_out->>'pay_total')::numeric <> 14843.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 14843.0 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Aa.Rn. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Aa.Rn. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B06';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '143f7cec-6bc8-5cd5-883c-9743953df0cf';
  v_stay uuid := 'cd7ae005-93fb-5a42-9ca1-f8290e55b839';
  v_note uuid := '69641731-0308-57f5-9441-a011df725a68';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 202';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 5500, "s": "2024-10-25", "e": "2025-05-31", "rt": "monthly", "id": "43cc8c13-71de-516d-966a-0a80e3bcb30d", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 202). Private Pay (Full); monthly rate 5,500.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1151135", "num": "1151135-AM", "dt": "2024-10-31", "due": "2024-11-30", "ps": "2024-10-25", "pe": "2024-11-30", "tot": 6000.0, "paid": 6000.0, "wo": 0.0, "st": "paid", "qid": "1534", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151135 (id 1534), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,135)."}, {"lf": false, "leg": "1151140", "num": "1151140-AM", "dt": "2024-11-20", "due": "2024-12-10", "ps": "2024-12-01", "pe": "2024-12-31", "tot": 5500.0, "paid": 5500.0, "wo": 0.0, "st": "paid", "qid": "1572", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151140 (id 1572), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,140)."}, {"lf": false, "leg": "1151148", "num": "1151148-AM", "dt": "2024-12-18", "due": "2025-01-01", "ps": "2025-01-01", "pe": "2025-01-31", "tot": 5500.0, "paid": 5500.0, "wo": 0.0, "st": "paid", "qid": "1679", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151148 (id 1679), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,148)."}, {"lf": false, "leg": "1151158", "num": "1151158-AM", "dt": "2025-01-20", "due": "2025-02-10", "ps": "2025-02-01", "pe": "2025-02-28", "tot": 5500.0, "paid": 5500.0, "wo": 0.0, "st": "paid", "qid": "1739", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151158 (id 1739), billed to Private Pay (Full). Period February 2025 is inferred. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,158)."}, {"lf": false, "leg": "1151170", "num": "1151170-AM", "dt": "2025-02-20", "due": "2025-03-10", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 5500.0, "paid": 5500.0, "wo": 0.0, "st": "paid", "qid": "1867", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151170 (id 1867), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,170)."}, {"lf": false, "leg": "1151177", "num": "1151177-AM", "dt": "2025-03-20", "due": "2025-04-10", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 5500.0, "paid": 5500.0, "wo": 0.0, "st": "paid", "qid": "1924", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151177 (id 1924), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,177)."}, {"lf": false, "leg": "1151187", "num": "1151187-AM", "dt": "2025-04-20", "due": "2025-05-10", "ps": "2025-05-01", "pe": "2025-05-31", "tot": 5500.0, "paid": 5500.0, "wo": 0.0, "st": "paid", "qid": "2044", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151187 (id 2044), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,187)."}]'::jsonb;
  j_line jsonb := '[{"num": "1151135-AM", "d": "Room and care - Oct 25-31, 2024 prorated (QB \"Oct prorated\"; QB lines say \"Shared Room\"; the QB customer notes say private room)", "ct": "room_and_board", "q": 1, "u": 500, "a": 500, "ps": "2024-10-25", "pe": "2024-11-30"}, {"num": "1151135-AM", "d": "Room and care - Nov 2024 (QB lines say \"Shared Room\"; the QB customer notes say private room)", "ct": "room_and_board", "q": 1, "u": 5500, "a": 5500, "ps": "2024-10-25", "pe": "2024-11-30"}, {"num": "1151140-AM", "d": "Room and care - Dec 2024", "ct": "room_and_board", "q": 1, "u": 5500, "a": 5500, "ps": "2024-12-01", "pe": "2024-12-31"}, {"num": "1151148-AM", "d": "Room and care - Jan 2025", "ct": "room_and_board", "q": 1, "u": 5500, "a": 5500, "ps": "2025-01-01", "pe": "2025-01-31"}, {"num": "1151158-AM", "d": "Room and care - Feb 2025 (QB invoice has no month; period inferred)", "ct": "room_and_board", "q": 1, "u": 5500, "a": 5500, "ps": "2025-02-01", "pe": "2025-02-28"}, {"num": "1151170-AM", "d": "Room and care - Mar 2025", "ct": "room_and_board", "q": 1, "u": 5500, "a": 5500, "ps": "2025-03-01", "pe": "2025-03-31"}, {"num": "1151177-AM", "d": "Room and care - Apr 2025", "ct": "room_and_board", "q": 1, "u": 5500, "a": 5500, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "1151187-AM", "d": "Room and care - May 2025 (billed in full; passed away 05/19/2025)", "ct": "room_and_board", "q": 1, "u": 5500, "a": 5500, "ps": "2025-05-01", "pe": "2025-05-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1479", "num": "1151135-AM", "a": 500, "d": "2024-10-11", "m": "check", "ref": "294", "n": "QB memo: deposit for room"}, {"qb": "1480", "num": "1151135-AM", "a": 500, "d": "2024-10-18", "m": "check", "ref": "295", "n": "QB memo: deposit for room"}, {"qb": "1535", "num": "1151135-AM", "a": 5000, "d": "2024-10-31", "m": "check", "ref": "5410", "n": ""}, {"qb": "1590", "num": "1151140-AM", "a": 5500, "d": "2024-11-25", "m": "check", "ref": "5413", "n": ""}, {"qb": "1699", "num": "1151148-AM", "a": 5500, "d": "2024-12-30", "m": "check", "ref": "5416", "n": ""}, {"qb": "1823", "num": "1151158-AM", "a": 5500, "d": "2025-02-01", "m": "check", "ref": "5419", "n": ""}, {"qb": "1887", "num": "1151170-AM", "a": 5500, "d": "2025-02-27", "m": "check", "ref": "5420", "n": ""}, {"qb": "1953", "num": "1151177-AM", "a": 5500, "d": "2025-03-31", "m": "check", "ref": "5421", "n": ""}, {"qb": "2060", "num": "1151187-AM", "a": 5500, "d": "2025-05-01", "m": "check", "ref": "5422", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='ag.|mz.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('57dee787b10e60672f93adc4ae5ea1b7','200c9a4800ebe52b6be2c260cdef82f3','aa5cc848e4f845a305d0db0d6f11be4d','92dd637fe2fce7237ca6f216ad1e2f90')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Ag.', 'Mz.', '1901-01-01', 'ag.|mz.|1901-01-01', 'deceased', v_llc, '2024-10-25', '2025-05-19',
          'Former resident, created from the QuickBooks legacy import. move-in 10/25/2024 and passed away 05/19/2025 per the QB customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-10-25', '2025-05-19', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 10/25/2024 and passed away 05/19/2025 per the QB customer notes.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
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

QB customer 202 (deleted): date of admission 10/25/24, long term; rate $5,500, private room (the QB invoice lines say Shared Room); passed away 5/19/25. May 2025 was billed and paid in full. Her first invoice (Oct prorated $500 + November $5,500) was paid by two $500.00 "deposit for room" checks and one $5,000.00 check. All payments are checks.',v_llc,false,'app_manager');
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
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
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
  if (v_out->>'inv_count')::int <> 7 or (v_out->>'inv_total')::numeric <> 39000.0 or (v_out->>'pay_total')::numeric <> 39000.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 39000.0 or (v_out->>'line_count')::int <> 8 or (v_out->>'pay_count')::int <> 9
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Ag.Mz. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Ag.Mz. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B06';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'e6cf633b-4ce9-5ae8-9c3b-9d358fb52f5e';
  v_stay uuid := '0c3a4408-acdb-51c4-8ed5-0d1b9d1200f5';
  v_note uuid := '5ca59cfc-1a72-52b8-a560-46bcbc096ffa';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 205 and 206';
  j_prof jsonb := '[{"pk": "ILS", "pa": "69270837-a325-4272-851c-8fe5938599d1", "pn": "ILS", "pt": "ils", "bt": "long_term", "rate": 4650, "s": "2024-11-09", "e": "2025-01-19", "rt": "monthly", "id": "720a8ed7-6038-5df8-aa6b-850154d1423b", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 205 and 206). ILS; monthly rate 4,650.00. Never billed by the CRM."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1350, "s": "2024-11-09", "e": "2025-01-19", "rt": "monthly", "id": "7d206802-b774-54c1-a000-820dd4a5f2a0", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 205 and 206). Private Pay (Resident''s Portion); monthly rate 1,350.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1151142", "num": "1151142-AT", "dt": "2024-11-20", "due": "2024-12-01", "ps": "2024-11-09", "pe": "2024-11-30", "tot": 990.0, "paid": 990.0, "wo": 0.0, "st": "paid", "qid": "1574", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1151142 (id 1574), billed to Private Pay (Resident''s Portion). Period inferred: QuickBooks says \"for December\", but December is billed on 1151145. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,142)."}, {"lf": false, "leg": "1151145", "num": "1151145-AT", "dt": "2024-11-20", "due": "2024-12-10", "ps": "2024-12-01", "pe": "2024-12-31", "tot": 990.0, "paid": 990.0, "wo": 0.0, "st": "paid", "qid": "1653", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1151145 (id 1653), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,145)."}, {"lf": false, "leg": "1151150", "num": "1151150-AT", "dt": "2024-12-18", "due": "2025-01-01", "ps": "2025-01-01", "pe": "2025-01-19", "tot": 827.41, "paid": 827.41, "wo": 0.0, "st": "paid", "qid": "1681", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1151150 (id 1681), billed to Private Pay (Resident''s Portion). Period end inferred. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,150)."}, {"lf": false, "leg": "1151155", "num": "1151155-AT", "dt": "2024-11-09", "due": "2024-12-01", "ps": "2024-11-09", "pe": "2024-11-30", "tot": 4650.0, "paid": 4650.0, "wo": 0.0, "st": "paid", "qid": "1706", "pk": "ILS", "pa": "69270837-a325-4272-851c-8fe5938599d1", "cu": "ab9598d6-3cfd-4da2-9712-103115f28b2b", "ln": "QB invoice 1151155 (id 1706), billed to ILS. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,155)."}, {"lf": false, "leg": "1151151", "num": "1151151-AT", "dt": "2024-12-18", "due": "2025-01-01", "ps": "2024-12-01", "pe": "2024-12-31", "tot": 4650.0, "paid": 4650.0, "wo": 0.0, "st": "paid", "qid": "1682", "pk": "ILS", "pa": "69270837-a325-4272-851c-8fe5938599d1", "cu": "ab9598d6-3cfd-4da2-9712-103115f28b2b", "ln": "QB invoice 1151151 (id 1682), billed to ILS. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,151)."}]'::jsonb;
  j_line jsonb := '[{"num": "1151142-AT", "d": "Private Room - With Level of Care - resident portion, Nov 9-30, 2024 prorated (22/30 x $1,350.00; QB line says \"for December\"; period inferred)", "ct": "room_and_board", "q": 1, "u": 990, "a": 990, "ps": "2024-11-09", "pe": "2024-11-30"}, {"num": "1151145-AT", "d": "Private Room - With Level of Care - resident portion, Dec 2024 ($1,350.00 less QB \"Credit from November Deposit\" $360.00)", "ct": "room_and_board", "q": 1, "u": 990, "a": 990, "ps": "2024-12-01", "pe": "2024-12-31"}, {"num": "1151150-AT", "d": "Private Room - With Level of Care - resident portion, Jan 2025 prorated (QB \"January prorated\"; end date inferred as 19/31 x $1,350.00)", "ct": "room_and_board", "q": 1, "u": 827.41, "a": 827.41, "ps": "2025-01-01", "pe": "2025-01-19"}, {"num": "1151155-AT", "d": "Private Room - With Level of Care - ILS portion, Nov 2024 (QB line says \"November prorated\" but bills the full $4,650.00)", "ct": "room_and_board", "q": 1, "u": 4650, "a": 4650, "ps": "2024-11-09", "pe": "2024-11-30"}, {"num": "1151151-AT", "d": "Private Room - With Level of Care - ILS portion, Dec 2024", "ct": "room_and_board", "q": 1, "u": 4650, "a": 4650, "ps": "2024-12-01", "pe": "2024-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1557", "num": "1151142-AT", "a": 990, "d": "2024-11-13", "m": "check", "ref": "102", "n": "One QB check payment of $1,350.00: $990.00 here and $360.00 on 1151145"}, {"qb": "1557", "num": "1151145-AT", "a": 360, "d": "2024-11-13", "m": "check", "ref": "102", "n": "One QB check payment of $1,350.00: $990.00 on 1151142 and $360.00 here"}, {"qb": "1661", "num": "1151145-AT", "a": 630, "d": "2024-12-06", "m": "check", "ref": "103", "n": "One QB check payment of $1,350.00: $630.00 here and $720.00 on 1151150"}, {"qb": "1661", "num": "1151150-AT", "a": 720, "d": "2024-12-06", "m": "check", "ref": "103", "n": "One QB check payment of $1,350.00: $630.00 on 1151145 and $720.00 here"}, {"qb": "1702", "num": "1151150-AT", "a": 107.41, "d": "2025-01-02", "m": "other", "ref": "1afg55ml67916255", "n": "QuickBooks Payments payment (card or bank transfer not shown in QuickBooks); reference = QuickBooks Payment ID; one QB payment of $730.00 (deposited 01/03/2025): $107.41 here; the other $622.59 was applied in QB on 12/17/2025 to invoice 1151266 (credit-balance clearing), held for the accountant and not imported"}, {"qb": "1827", "num": "1151155-AT", "a": 4650, "d": "2025-01-24", "m": "ach", "ref": "", "n": "QB reference \"ACH\"; matched to the bank feed in QuickBooks"}, {"qb": "1846", "num": "1151151-AT", "a": 4650, "d": "2025-02-11", "m": "ach", "ref": "EFT000000021628", "n": "Matched to the bank feed in QuickBooks"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='ay.|tg.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('fdddefe46d017caded678bacd9e5384e','692aa0a6dead70e58cbae306343a1492','d318bed95dee6fb6cd19b6534dc5e399','6d906f4253cc4a02aceb536ef5856ac4','77445572413c884770e8128df89955b5')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('69270837-a325-4272-851c-8fe5938599d1','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','ab9598d6-3cfd-4da2-9712-103115f28b2b')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Ay.', 'Tg.', '1901-01-01', 'ay.|tg.|1901-01-01', 'discharged', v_llc, '2024-11-09', '2025-01-19',
          'Former resident, created from the QuickBooks legacy import. move-in 11/09/2024 per the QB customer notes; no move-out date in QuickBooks: set to 01/19/2025, the end of the last prorated resident-portion bill (January prorated $827.41 = 19/31 of $1,350; inferred).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-11-09', '2025-01-19', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 11/09/2024 per the QB customer notes; no move-out date in QuickBooks: set to 01/19/2025, the end of the last prorated resident-portion bill (January prorated $827.41 = 19/31 of $1,350; inferred).');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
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

QB customers 205 (resident, deleted) and 206 (ILS, deleted): date of admission 11/09/2024; monthly rate $6,000 = ILS $4,650 + family $1,350. No move-out date in QB. Resident-portion invoices: November prorated (QB "With Level of Care for December", $990.00 = 22/30 of $1,350), December ($1,350.00 less a $360.00 credit from the November deposit = $990.00) and January prorated ($827.41). Not imported (held for the accountant): invoice 1151266 ($622.59, 12/17/2025, "billing to clear credit balance") and the $622.59 part of QuickBooks Payments payment 1702 ($730.00, 01/02/2025) applied to it; ILS invoice 1151156 (January 2025, $4,650.00) and QB payment 1962 ($4,650.00, 01/24/2025, entered 04/03/2025) that pays it, which no bank deposit backs (the only $4,650.00 ILS bank deposit that day is linked to QB payment 1827).',v_llc,false,'app_manager');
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
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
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
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 12107.41 or (v_out->>'pay_total')::numeric <> 12107.41
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 12107.41 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Ay.Tg. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Ay.Tg. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B06';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '4eac4518-ef79-51c8-a6db-099fcfb6c229';
  v_stay uuid := '9ce88bfc-9a99-5715-a011-8cda9bbc0cea';
  v_note uuid := 'd79d18d1-8d3a-536a-8229-9ad88f3bbcb2';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 209';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 6000, "s": "2025-01-17", "e": "2025-02-28", "rt": "monthly", "id": "1ef0e648-6846-5e89-82c0-b47679deb20f", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 209). Private Pay (Full); monthly rate 6,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1151162", "num": "1151162-SMK", "dt": "2025-01-17", "due": "2025-01-31", "ps": "2025-01-17", "pe": "2025-01-31", "tot": 2709.67, "paid": 2709.67, "wo": 0.0, "st": "paid", "qid": "1743", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151162 (id 1743), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,162)."}, {"lf": false, "leg": "1151163", "num": "1151163-SMK", "dt": "2025-01-17", "due": "2025-02-10", "ps": "2025-02-01", "pe": "2025-02-28", "tot": 6000.0, "paid": 6000.0, "wo": 0.0, "st": "paid", "qid": "1744", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151163 (id 1744), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,163)."}]'::jsonb;
  j_line jsonb := '[{"num": "1151162-SMK", "d": "Private Room - With Level of Care - Jan 17-31, 2025 prorated", "ct": "room_and_board", "q": 1, "u": 2709.67, "a": 2709.67, "ps": "2025-01-17", "pe": "2025-01-31"}, {"num": "1151163-SMK", "d": "Private Room - With Level of Care - Feb 2025", "ct": "room_and_board", "q": 1, "u": 6000, "a": 6000, "ps": "2025-02-01", "pe": "2025-02-28"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1811", "num": "1151162-SMK", "a": 2709.67, "d": "2025-01-29", "m": "check", "ref": "3115", "n": "One QB check payment of $8,709.67: $2,709.67 here and $6,000.00 on 1151163"}, {"qb": "1811", "num": "1151163-SMK", "a": 6000, "d": "2025-01-29", "m": "check", "ref": "3115", "n": "One QB check payment of $8,709.67: $2,709.67 on 1151162 and $6,000.00 here"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='sl.|mk.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('e3c40110e92e71e6563d1f9ec35ca60f','9c4628bff399f1e9ce23594841cf310c','464ee36d4c765483d3dc67c54fd48d82','810141529daafda6d96dbb8b1ff39207','dadfed015b559d9cb1b2c82ddf17aeef')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Sl.', 'Mk.', '1901-01-01', 'sl.|mk.|1901-01-01', 'discharged', v_llc, '2025-01-17', '2025-02-28',
          'Former resident, created from the QuickBooks legacy import. move-in 01/17/2025 per the QB customer notes; no move-out date in QuickBooks: set to 02/28/2025, the end of the last billed month (inferred).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-01-17', '2025-02-28', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 01/17/2025 per the QB customer notes; no move-out date in QuickBooks: set to 02/28/2025, the end of the last billed month (inferred).');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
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

QB customer 209 (deleted): date of admission 01/17/2025; rate $6,000, deposit $500. No move-out date in QB; the last invoice is February 2025. One check (3115, $8,709.67) paid both invoices.',v_llc,false,'app_manager');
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
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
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
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 8709.67 or (v_out->>'pay_total')::numeric <> 8709.67
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 8709.67 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Sl.Mk. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Sl.Mk. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B06';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '2cdf3e23-a445-5fad-9e73-0dc5a47bb562';
  v_stay uuid := '6ac8e664-367f-558a-9f8e-4c144f7a2e2c';
  v_note uuid := 'bae38e00-60dc-56a0-8c6c-f366d0326247';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 207';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4500, "s": "2025-02-03", "e": "2025-05-02", "rt": "monthly", "id": "0b91acd3-8dae-5401-877d-c7cdf62e001a", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 207). Private Pay (Full); monthly rate 4,500.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1151164", "num": "1151164-CP", "dt": "2025-02-07", "due": "2025-02-07", "ps": "2025-02-03", "pe": "2025-02-28", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "1841", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151164 (id 1841), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,164)."}, {"lf": false, "leg": "1151181", "num": "1151181-CP", "dt": "2025-03-21", "due": "2025-03-26", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "1930", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151181 (id 1930), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,181)."}, {"lf": false, "leg": "1151182", "num": "1151182-CP", "dt": "2025-03-21", "due": "2025-04-10", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "1931", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151182 (id 1931), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,182)."}, {"lf": false, "leg": "1151190", "num": "1151190-CP", "dt": "2025-04-21", "due": "2025-05-10", "ps": "2025-05-01", "pe": "2025-05-02", "tot": 290.32, "paid": 290.32, "wo": 0.0, "st": "paid", "qid": "2047", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151190 (id 2047), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,190)."}]'::jsonb;
  j_line jsonb := '[{"num": "1151164-CP", "d": "Room and care - shared room, Feb 2025 (billed in full from the 02/03/2025 admission)", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2025-02-03", "pe": "2025-02-28"}, {"num": "1151181-CP", "d": "Room and care - shared room, Mar 2025", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2025-03-01", "pe": "2025-03-31"}, {"num": "1151182-CP", "d": "Room and care - shared room, Apr 2025", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "1151190-CP", "d": "Room and care - shared room, May 1-2, 2025 (QB \"Final Billing for May\", 2/31 x $4,500.00)", "ct": "room_and_board", "q": 1, "u": 290.32, "a": 290.32, "ps": "2025-05-01", "pe": "2025-05-02"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1729", "num": "1151164-CP", "a": 500, "d": "2025-01-16", "m": "check", "ref": "1564", "n": "QB memo: deposit"}, {"qb": "1828", "num": "1151164-CP", "a": 4000, "d": "2025-02-07", "m": "check", "ref": "2125", "n": ""}, {"qb": "1952", "num": "1151181-CP", "a": 4500, "d": "2025-03-31", "m": "check", "ref": "2131", "n": ""}, {"qb": "1966", "num": "1151182-CP", "a": 4500, "d": "2025-04-04", "m": "check", "ref": "2132", "n": ""}, {"qb": "2081", "num": "1151190-CP", "a": 290.32, "d": "2025-05-09", "m": "check", "ref": "2134", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='cs.|pt.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('d55aa4d368a66321fed8c480bdcba4de','19b153e0c2b90da6df589616f0fdae65','4a857fdd9ac2522264426e72d4eea6a4','25a82b20b408960262bfe09497b6b7ba')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Cs.', 'Pt.', '1901-01-01', 'cs.|pt.|1901-01-01', 'deceased', v_llc, '2025-02-03', '2025-05-02',
          'Former resident, created from the QuickBooks legacy import. move-in 02/03/2025 and passed away 05/02/2025 per the QB customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-02-03', '2025-05-02', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 02/03/2025 and passed away 05/02/2025 per the QB customer notes.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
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

QB customer 207 (pp): date of admission 02/03/2025, shared room, $4,500, private pay; passed away 5/2/25. February was paid by a $500.00 deposit check (01/16/2025) and a $4,000.00 check. All payments are checks.',v_llc,false,'app_manager');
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
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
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
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 13790.32 or (v_out->>'pay_total')::numeric <> 13790.32
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 13790.32 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Cs.Pt. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Cs.Pt. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B06';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'a58027b4-1d61-52f0-88d8-d99cfc18ecaa';
  v_stay uuid := '9c461dd2-5cc9-591b-9f77-e5d35550071d';
  v_note uuid := 'dd859e53-c9f2-5469-b8ca-26365f529504';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 211 and 212';
  j_prof jsonb := '[{"pk": "ILS", "pa": "69270837-a325-4272-851c-8fe5938599d1", "pn": "ILS", "pt": "ils", "bt": "long_term", "rate": 4270, "s": "2025-02-05", "e": "2025-04-30", "rt": "monthly", "id": "b374a8ea-081f-5a48-9c48-05ae244c97b7", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 211 and 212). ILS; monthly rate 4,270.00. Never billed by the CRM."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1530, "s": "2025-02-05", "e": "2025-04-30", "rt": "monthly", "id": "8b4d6344-4c45-5fbf-bba2-663125080b69", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 211 and 212). Private Pay (Resident''s Portion); monthly rate 1,530.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1151165", "num": "1151165-PMC", "dt": "2025-02-19", "due": "2025-02-19", "ps": "2025-02-05", "pe": "2025-02-28", "tot": 4270.0, "paid": 4270.0, "wo": 0.0, "st": "paid", "qid": "1861", "pk": "ILS", "pa": "69270837-a325-4272-851c-8fe5938599d1", "cu": "ab9598d6-3cfd-4da2-9712-103115f28b2b", "ln": "QB invoice 1151165 (id 1861), billed to ILS. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,165)."}, {"lf": false, "leg": "1151171", "num": "1151171-PMC", "dt": "2025-02-20", "due": "2025-03-10", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 4270.0, "paid": 4270.0, "wo": 0.0, "st": "paid", "qid": "1868", "pk": "ILS", "pa": "69270837-a325-4272-851c-8fe5938599d1", "cu": "ab9598d6-3cfd-4da2-9712-103115f28b2b", "ln": "QB invoice 1151171 (id 1868), billed to ILS. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,171)."}, {"lf": false, "leg": "1151178", "num": "1151178-PMC", "dt": "2025-03-20", "due": "2025-04-10", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 4270.0, "paid": 4270.0, "wo": 0.0, "st": "paid", "qid": "1925", "pk": "ILS", "pa": "69270837-a325-4272-851c-8fe5938599d1", "cu": "ab9598d6-3cfd-4da2-9712-103115f28b2b", "ln": "QB invoice 1151178 (id 1925), billed to ILS. Billed in full for April; passed away 04/14/2025. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,178)."}, {"lf": false, "leg": "1151166", "num": "1151166-PMC", "dt": "2025-03-24", "due": "2025-03-31", "ps": "2025-02-05", "pe": "2025-02-28", "tot": 1530.0, "paid": 1530.0, "wo": 0.0, "st": "paid", "qid": "1863", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1151166 (id 1863), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,166)."}, {"lf": false, "leg": "1151172", "num": "1151172-PMC", "dt": "2025-03-24", "due": "2025-03-31", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 1530.0, "paid": 1530.0, "wo": 0.0, "st": "paid", "qid": "1884", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1151172 (id 1884), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,172)."}, {"lf": false, "leg": "1151183", "num": "1151183-PMC", "dt": "2025-03-24", "due": "2025-04-10", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 1530.0, "paid": 1530.0, "wo": 0.0, "st": "paid", "qid": "1938", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1151183 (id 1938), billed to Private Pay (Resident''s Portion). Billed in full for April; passed away 04/14/2025. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,183)."}]'::jsonb;
  j_line jsonb := '[{"num": "1151165-PMC", "d": "Private Room - With Level of Care - ILS portion, Feb 2025 (billed in full from the 02/05/2025 admission)", "ct": "room_and_board", "q": 1, "u": 4270, "a": 4270, "ps": "2025-02-05", "pe": "2025-02-28"}, {"num": "1151171-PMC", "d": "Private Room - With Level of Care - ILS portion, Mar 2025", "ct": "room_and_board", "q": 1, "u": 4270, "a": 4270, "ps": "2025-03-01", "pe": "2025-03-31"}, {"num": "1151178-PMC", "d": "Private Room - With Level of Care - ILS portion, Apr 2025 (QB memo \"April\"; the QB line text says \"March\")", "ct": "room_and_board", "q": 1, "u": 4270, "a": 4270, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "1151166-PMC", "d": "Private Room - With Level of Care - resident portion, Feb 2025", "ct": "room_and_board", "q": 1, "u": 1530, "a": 1530, "ps": "2025-02-05", "pe": "2025-02-28"}, {"num": "1151172-PMC", "d": "Private Room - With Level of Care - resident portion, Mar 2025", "ct": "room_and_board", "q": 1, "u": 1530, "a": 1530, "ps": "2025-03-01", "pe": "2025-03-31"}, {"num": "1151183-PMC", "d": "Private Room - With Level of Care - resident portion, Apr 2025", "ct": "room_and_board", "q": 1, "u": 1530, "a": 1530, "ps": "2025-04-01", "pe": "2025-04-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1878", "num": "1151165-PMC", "a": 4270, "d": "2025-02-25", "m": "ach", "ref": "", "n": "QB reference \"ACH\""}, {"qb": "1904", "num": "1151171-PMC", "a": 4270, "d": "2025-03-10", "m": "ach", "ref": "", "n": "QB reference \"ACH\""}, {"qb": "1972", "num": "1151178-PMC", "a": 4270, "d": "2025-04-08", "m": "ach", "ref": "4.8.25", "n": ""}, {"qb": "1942", "num": "1151166-PMC", "a": 1530, "d": "2025-03-28", "m": "other", "ref": "1amd83bh94146288", "n": "QuickBooks Payments payment (card or bank transfer not shown in QuickBooks); reference = QuickBooks Payment ID; deposited by QB deposit 1948 ($3,060.00, 03/28/2025)"}, {"qb": "1943", "num": "1151172-PMC", "a": 1530, "d": "2025-03-28", "m": "other", "ref": "1amd8t9d52442438", "n": "QuickBooks Payments payment (card or bank transfer not shown in QuickBooks); reference = QuickBooks Payment ID; deposited by QB deposit 1948 ($3,060.00, 03/28/2025)"}, {"qb": "1976", "num": "1151183-PMC", "a": 1530, "d": "2025-04-10", "m": "other", "ref": "1anqm80592833224", "n": "QuickBooks Payments payment (card or bank transfer not shown in QuickBooks); reference = QuickBooks Payment ID; deposited by QB deposit 1981"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='pr.|mi.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('83808fced343cb6cfc865d7d3749504f','cd5b4f957642b24cbfccde56753e760c','7116d832eac8e96a68e17740ad62ee53','43beeecd2317b5cb1d5afd99dffd0f73')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('69270837-a325-4272-851c-8fe5938599d1','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','ab9598d6-3cfd-4da2-9712-103115f28b2b')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Pr.', 'Mi.', '1901-01-01', 'pr.|mi.|1901-01-01', 'deceased', v_llc, '2025-02-05', '2025-04-14',
          'Former resident, created from the QuickBooks legacy import. move-in 02/05/2025 and passed away 04/14/2025 per the QB customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-02-05', '2025-04-14', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 02/05/2025 and passed away 04/14/2025 per the QB customer notes.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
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

QB customers 211 (ILS) and 212 (PP): date of admission 02-05-2025; rate ILS $4,270 + client $1,530; passed away 4.14.25. February and April were billed in full to both payers and paid. The resident portion was paid with QuickBooks Payments.',v_llc,false,'app_manager');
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
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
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
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 17400.0 or (v_out->>'pay_total')::numeric <> 17400.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 17400.0 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Pr.Mi. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Pr.Mi. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B06';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '3ddd2e66-657e-547a-9c01-65d7052b53c5';
  v_stay uuid := '2c8468b2-a780-55c8-a98a-0e9142778871';
  v_note uuid := '82784386-0f1a-545c-ba34-e259444c07fd';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 210 and 218';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-02-18", "e": "2025-05-31", "rt": "daily", "id": "616da788-c1e9-5c59-8009-5a41d9d03707", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 210 and 218). MasterCare Recuperative; daily rate 202.07. Never billed by the CRM."}, {"pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 5838.1, "s": "2025-06-01", "e": "2025-07-25", "rt": "monthly", "id": "56db99b3-44af-59cf-a630-94c82af58114", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 210 and 218). MasterCare Long-Term; monthly rate 5,838.10. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1151173", "num": "1151173-JC", "dt": "2025-02-28", "due": "2025-03-30", "ps": "2025-02-18", "pe": "2025-02-28", "tot": 2222.77, "paid": 2222.77, "wo": 0.0, "st": "paid", "qid": "1905", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1151173 (id 1905), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,173)."}, {"lf": false, "leg": "1151174", "num": "1151174-JC", "dt": "2025-03-01", "due": "2025-03-15", "ps": "2025-03-01", "pe": "2025-03-15", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "1906", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1151174 (id 1906), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,174)."}, {"lf": false, "leg": "1151175", "num": "1151175-JC", "dt": "2025-03-15", "due": "2025-03-30", "ps": "2025-03-16", "pe": "2025-03-30", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "1907", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1151175 (id 1907), billed to MasterCare Recuperative. Period start set to 03/16/2025: QuickBooks says 03/15-03/30 but bills 15 days, and 03/15 is on 1151174. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,175)."}, {"lf": false, "leg": "1151184", "num": "1151184-JC", "dt": "2025-04-15", "due": "2025-04-30", "ps": "2025-03-31", "pe": "2025-04-15", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "1975", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1151184 (id 1975), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,184)."}, {"lf": false, "leg": "1151185", "num": "1151185-JC", "dt": "2025-04-30", "due": "2025-05-15", "ps": "2025-04-16", "pe": "2025-04-30", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "2041", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1151185 (id 2041), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,185)."}, {"lf": true, "leg": "1151193", "num": "1151193-JC", "dt": "2025-05-06", "due": "2025-05-21", "ps": "2025-05-01", "pe": "2025-05-15", "tot": 3131.05, "paid": 3131.05, "wo": 0.0, "st": "paid", "qid": "2140", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1151193 (id 2140), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,193)."}, {"lf": false, "leg": "1151198", "num": "1151198-JC", "dt": "2025-05-28", "due": "2025-06-27", "ps": "2025-05-16", "pe": "2025-05-31", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "2163", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1151198 (id 2163), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,198)."}, {"lf": false, "leg": "1151199", "num": "1151199-JC", "dt": "2025-06-01", "due": "2025-07-16", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 5838.1, "paid": 5838.1, "wo": 0.0, "st": "paid", "qid": "2188", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1151199 (id 2188), billed to MasterCare Long-Term. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,199)."}, {"lf": false, "leg": "1151210", "num": "1151210-JC", "dt": "2025-06-27", "due": "2025-08-11", "ps": "2025-07-01", "pe": "2025-07-25", "tot": 4708.15, "paid": 4708.15, "wo": 0.0, "st": "paid", "qid": "2224", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1151210 (id 2224), billed to MasterCare Long-Term. Period end inferred. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,210)."}]'::jsonb;
  j_line jsonb := '[{"num": "1151173-JC", "d": "MasterCare Recuperative - Feb 18-28, 2025 (11 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 2222.77, "a": 2222.77, "ps": "2025-02-18", "pe": "2025-02-28"}, {"num": "1151174-JC", "d": "MasterCare Recuperative - Mar 1-15, 2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-03-01", "pe": "2025-03-15"}, {"num": "1151175-JC", "d": "MasterCare Recuperative - Mar 16-30, 2025 (15 days x $202.07; QB says 03/15-03/30)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-03-16", "pe": "2025-03-30"}, {"num": "1151184-JC", "d": "MasterCare Recuperative - Mar 31 - Apr 15, 2025 (16 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-03-31", "pe": "2025-04-15"}, {"num": "1151185-JC", "d": "MasterCare Recuperative - Apr 16-30, 2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-04-16", "pe": "2025-04-30"}, {"num": "1151193-JC", "d": "MasterCare Recuperative - May 1-15, 2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-05-01", "pe": "2025-05-15"}, {"num": "1151193-JC", "d": "Late fee (QB line \"Flat fee - Applied on May 22, 2025\")", "ct": "other", "q": 1, "u": 100, "a": 100, "ps": "2025-05-01", "pe": "2025-05-15"}, {"num": "1151198-JC", "d": "MasterCare Recuperative - May 16-31, 2025 (16 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-05-16", "pe": "2025-05-31"}, {"num": "1151199-JC", "d": "Private Room - With Level of Care - MasterCare, Jun 2025", "ct": "room_and_board", "q": 1, "u": 5838.1, "a": 5838.1, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "1151210-JC", "d": "Private Room - With Level of Care - MasterCare, Jul 2025 prorated to the move-out (QB $4,708.15; end date inferred)", "ct": "room_and_board", "q": 1, "u": 4708.15, "a": 4708.15, "ps": "2025-07-01", "pe": "2025-07-25"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2139", "num": "1151173-JC", "a": 2020.7, "d": "2025-05-06", "m": "ach", "ref": "", "n": "One QB MasterCare payment of $11,213.85 split over five invoices; ACH from MasterCare (QB payment method EFT, no reference)"}, {"qb": "2139", "num": "1151174-JC", "a": 3031.05, "d": "2025-05-06", "m": "ach", "ref": "", "n": "One QB MasterCare payment of $11,213.85 split over five invoices; ACH from MasterCare (QB payment method EFT, no reference)"}, {"qb": "2139", "num": "1151175-JC", "a": 2828.98, "d": "2025-05-06", "m": "ach", "ref": "", "n": "One QB MasterCare payment of $11,213.85 split over five invoices; ACH from MasterCare (QB payment method EFT, no reference)"}, {"qb": "2139", "num": "1151184-JC", "a": 3233.12, "d": "2025-05-06", "m": "ach", "ref": "", "n": "One QB MasterCare payment of $11,213.85 split over five invoices; ACH from MasterCare (QB payment method EFT, no reference)"}, {"qb": "2139", "num": "1151185-JC", "a": 100, "d": "2025-05-06", "m": "ach", "ref": "", "n": "One QB MasterCare payment of $11,213.85 split over five invoices; ACH from MasterCare (QB payment method EFT, no reference)"}, {"qb": "2178", "num": "1151173-JC", "a": 202.07, "d": "2025-06-09", "m": "ach", "ref": "", "n": "ACH from MasterCare (QB payment method EFT, no reference)"}, {"qb": "2179", "num": "1151175-JC", "a": 202.07, "d": "2025-06-09", "m": "ach", "ref": "", "n": "ACH from MasterCare (QB payment method EFT, no reference)"}, {"qb": "2189", "num": "1151185-JC", "a": 2931.05, "d": "2025-06-17", "m": "ach", "ref": "", "n": "One QB payment of $3,031.05: $2,931.05 here and $100.00 on 1151193; ACH from MasterCare (QB payment method EFT, no reference)"}, {"qb": "2189", "num": "1151193-JC", "a": 100, "d": "2025-06-17", "m": "ach", "ref": "", "n": "One QB payment of $3,031.05: $2,931.05 on 1151185 and $100.00 here; ACH from MasterCare (QB payment method EFT, no reference)"}, {"qb": "2191", "num": "1151193-JC", "a": 3031.05, "d": "2025-06-17", "m": "ach", "ref": "", "n": "ACH from MasterCare (QB payment method EFT, no reference)"}, {"qb": "2190", "num": "1151198-JC", "a": 3233.12, "d": "2025-06-17", "m": "ach", "ref": "", "n": "ACH from MasterCare (QB payment method EFT, no reference)"}, {"qb": "2363", "num": "1151199-JC", "a": 5838.1, "d": "2025-08-06", "m": "ach", "ref": "", "n": "One QB payment of $10,546.25 (QB memo \"Prorated for Her Move out date\"): $5,838.10 here and $4,708.15 on 1151210; ACH from MasterCare (QB payment method EFT, no reference)"}, {"qb": "2363", "num": "1151210-JC", "a": 4708.15, "d": "2025-08-06", "m": "ach", "ref": "", "n": "One QB payment of $10,546.25 (QB memo \"Prorated for Her Move out date\"): $5,838.10 on 1151199 and $4,708.15 here; ACH from MasterCare (QB payment method EFT, no reference)"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='jd.|cd.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('7f468fac675f937dd6961ceac5d83901','1cf66f974f6572b277e124ed7b60f982','80fb3ab5177598cf7135a5601bcfafba','86c1113624525f839e9461af3b378ee3','c3cb1d7c8d4763699dd9ee87557eda7d')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875','70391de7-21d5-4c81-b4b4-7f87b6a7b02b')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Jd.', 'Cd.', '1901-01-01', 'jd.|cd.|1901-01-01', 'discharged', v_llc, '2025-02-18', '2025-07-25',
          'Former resident, created from the QuickBooks legacy import. move-in 02/18/2025 per the QB customer notes; no move-out date in QuickBooks: set to 07/25/2025 from the last invoice (July 2025, $4,708.15 = 25 days at $5,838.10 a month) and the QB payment memo "Prorated for Her Move out date" (inferred).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-02-18', '2025-07-25', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 02/18/2025 per the QB customer notes; no move-out date in QuickBooks: set to 07/25/2025 from the last invoice (July 2025, $4,708.15 = 25 days at $5,838.10 a month) and the QB payment memo "Prorated for Her Move out date" (inferred).');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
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

QB customers 210 (MC Recup), 218 (MC) and 219 (PP): date of admission 02/18/2025, long term; MasterCare Recuperative at $202.07 a day, moved to regular MasterCare (recorded as MasterCare Long-Term) in June 2025 at $5,838.10 a month; private-pay share $1,161.90 (her only PP invoice, 1151201, is voided in QB and not imported). Two MasterCare Recuperative invoices carry a $100.00 flat late fee line. Every invoice is paid by MasterCare (ACH).',v_llc,false,'app_manager');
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
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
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
  if (v_out->>'inv_count')::int <> 9 or (v_out->>'inv_total')::numeric <> 31459.46 or (v_out->>'pay_total')::numeric <> 31459.46
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 1 or (v_out->>'line_total')::numeric <> 31459.46 or (v_out->>'line_count')::int <> 10 or (v_out->>'pay_count')::int <> 13
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Jd.Cd. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Jd.Cd. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B06';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '348ad7e0-7d5e-573d-91a6-2e243eb20e17';
  v_stay uuid := 'de2833e2-c46f-539e-942f-a27448ac3a0d';
  v_note uuid := '32f32c35-2f1c-552c-b6df-96198b51a4ea';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 221';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-07-15", "e": "2025-09-30", "rt": "daily", "id": "522f2a7d-70d7-521d-ba49-19272ee09438", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 221). MasterCare Recuperative; daily rate 202.07. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": true, "leg": "1151213", "num": "1151213-CG", "dt": "2025-07-17", "due": "2025-08-16", "ps": "2025-07-15", "pe": "2025-07-31", "tot": 3535.19, "paid": 3535.19, "wo": 0.0, "st": "paid", "qid": "2334", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1151213 (id 2334), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,213)."}, {"lf": false, "leg": "1151237", "num": "1151237-CG", "dt": "2025-08-22", "due": "2025-10-06", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 6264.17, "paid": 6264.17, "wo": 0.0, "st": "paid", "qid": "2415", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1151237 (id 2415), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,237)."}, {"lf": false, "leg": "1151247", "num": "1151247-CG", "dt": "2025-09-30", "due": "2025-11-14", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 6062.1, "paid": 6062.1, "wo": 0.0, "st": "paid", "qid": "2513", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1151247 (id 2513), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,247)."}]'::jsonb;
  j_line jsonb := '[{"num": "1151213-CG", "d": "MasterCare Recuperative - Jul 15-31, 2025 (17 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3435.19, "a": 3435.19, "ps": "2025-07-15", "pe": "2025-07-31"}, {"num": "1151213-CG", "d": "Late fee (QB line \"Flat fee - Applied on Aug 17, 2025\")", "ct": "other", "q": 1, "u": 100, "a": 100, "ps": "2025-07-15", "pe": "2025-07-31"}, {"num": "1151237-CG", "d": "MasterCare Recuperative - Aug 2025 (31 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 6264.17, "a": 6264.17, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "1151247-CG", "d": "MasterCare Recuperative - Sep 2025 (30 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 6062.1, "a": 6062.1, "ps": "2025-09-01", "pe": "2025-09-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3386", "num": "1151213-CG", "a": 3535.19, "d": "2025-11-24", "m": "ach", "ref": "", "n": "MasterCare ACH; QB records it in the bank-feed account \"Cash & Cash Equivalents\"; bank-feed deposit 11/24/2025 $3,535.19 (MASTER CARE BILL_PAY 112025)"}, {"qb": "3426", "num": "1151237-CG", "a": 6264.17, "d": "2025-12-26", "m": "ach", "ref": "", "n": "MasterCare ACH; QB records it in the bank-feed account \"Cash & Cash Equivalents\"; bank-feed deposit 12/26/2025 $6,264.17 (MASTER CARE BILL_PAY 122325)"}, {"qb": "3668", "num": "1151247-CG", "a": 6062.1, "d": "2026-03-26", "m": "ach", "ref": "", "n": "MasterCare ACH; QB records it in the bank-feed account \"Cash & Cash Equivalents\"; QB memo \"MASTERCARE PAID ACH INTO BANK\"; bank deposit 03/11/2026 $6,062.10 (Mastercare Bill.com)"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='cl.|gv.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('f01c68687bc4a7dc15fd87ffb5ead084','42a30c4174a2b0c87cb93737a64fc638','9e566d7bc3aba811e07e51e16b1354a4','8b9e78984ea76109842e9777c2d9e536','93cd9efd10109d93e53b7d051c8ea58a','716a14349e1a69a692ecfc965a8d667e')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Cl.', 'Gv.', '1901-01-01', 'cl.|gv.|1901-01-01', 'discharged', v_llc, '2025-07-15', '2025-09-30',
          'Former resident, created from the QuickBooks legacy import. move-in 07/15/2025 per the QB customer notes; no move-out date in QuickBooks: set to 09/30/2025, the end of the last billed month (inferred).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-07-15', '2025-09-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 07/15/2025 per the QB customer notes; no move-out date in QuickBooks: set to 09/30/2025, the end of the last billed month (inferred).');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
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

QB customer 221 (sub-customer of "Master Care Recuperative"): date of admission 07/15/2025, $202.07 daily, self responsible. Last billed month September 2025. His July invoice carries a $100.00 flat late fee line. All three invoices are paid by MasterCare (ACH); each QB payment has a matching MasterCare bank-feed deposit in "Cash & Cash Equivalents" (11/24/2025 $3,535.19, 12/26/2025 $6,264.17, 03/11/2026 $6,062.10), still waiting in the QuickBooks For Review list.',v_llc,false,'app_manager');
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
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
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
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 15861.46 or (v_out->>'pay_total')::numeric <> 15861.46
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 1 or (v_out->>'line_total')::numeric <> 15861.46 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Cl.Gv. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Cl.Gv. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
