-- QuickBooks legacy import, Sacramento Senior Living (CRM LLC-0010, homes #25, #24 and #7): seven former residents who are in
-- QuickBooks but not in the CRM. Batch QB-LEGACY-2026-12-LLC0010-P3-B03.
-- Each is a new INACTIVE legacy resident (placeholder initials; real names are filled afterwards by one exact-id update,
-- so they never appear in this public repository; 1901-01-01 stands in for the date of birth), stay history #1 at the
-- home QuickBooks names (home inferred for two people), ended profiles (one per payer QuickBooks billed), one internal
-- note with the QuickBooks customer notes, and the QuickBooks invoices and payments:
--   Dz.Cz.: 4 invoices $19,053.80 (4 lines), 4 payment rows $17,448.40, write-offs $1,605.40, 1 profile(s), open balance $0.00.
--   Qz.Bz.: 1 invoices $3,500.00 (1 lines), 1 payment rows $3,500.00, 1 profile(s), open balance $0.00.
--   Rz.Kz.: 21 invoices $78,458.36 (23 lines), 25 payment rows $78,458.36, 3 profile(s), open balance $0.00.
--   Jz.Sz.: 14 invoices $42,483.79 (15 lines), 14 payment rows $42,483.79, 2 profile(s), open balance $0.00.
--   Sz.Pz.: 4 invoices $19,200.00 (4 lines), 4 payment rows $19,200.00, 1 profile(s), open balance $0.00.
--   Uz.Fz.: 1 invoices $3,000.00 (1 lines), 1 payment rows $3,000.00, 1 profile(s), open balance $0.00.
--   Ez.Nz.: 9 invoices $41,909.46 (11 lines), 9 payment rows $41,365.18, credits $544.28, 4 profile(s), open balance $0.00.
-- Payers: existing ones only (Private Pay Full, Resident's Portion, ASC, MasterCare Long-Term, MasterCare Recuperative,
-- Kaiser); no payer is created. A fiduciary payer with no CRM alias is on Private Pay (Full), as in batch B02.
-- Left out, held for the accountant (never a whole person): one $5,500.00 payment and the two invoices it paid (a credit
-- moved to another resident). Old MasterCare invoices that may be unpaid stay out (they are on the accountant's list).
-- Voided and $0.00 invoices and payments, and invoices on a deleted duplicate customer, are not imported.
-- Due dates are QuickBooks's own due dates. Three invoices keep QuickBooks's $100.00 late-fee line and are flagged
-- late_fee_applied. Two MasterCare invoices carry write-offs (a QuickBooks deletion credit memo cleared their shortfall);
-- one invoice carries a $544.28 credit (a QuickBooks credit memo).
-- The invoice-exists guard aborts on the full CRM number or the bare QuickBooks number (as a number, number prefix or
-- legacy number) in ANY LLC; no exception is needed (no B01/B02 row shares a QuickBooks number with this batch).
-- Apply batches B01 and B02 before this batch.
-- Nothing here bills, schedules or emails. No assignment, bed or occupancy row. Each block is guarded and all-or-nothing:
-- any existing id, name fingerprint, invoice number or QuickBooks payment id, a missing payer, or any post-check mismatch,
-- rolls that block back with a WARNING (never fails the deploy; re-running writes nothing). Proof: local Postgres 16
-- (b03/migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B03';
  v_llc text := 'LLC-0010';
  v_fac uuid := '73b2db90-3961-4e3e-9df7-3289eb0c9412';
  v_res uuid := 'bf856506-da18-5ce6-a47f-5f5b82290c64';
  v_stay uuid := '39236716-2c76-58f5-950a-8cfe963ddcd5';
  v_note uuid := '2f3a80e7-925a-518b-a634-d8f90fc7bbb8';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 83';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2023-12-29", "e": "2024-07-31", "rt": "daily", "id": "cc2a3e39-b830-5260-b117-8b39ff73f2f4", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 83). MasterCare Recuperative; daily rate 202.70. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1167104", "num": "1167104-DN", "dt": "2024-02-02", "due": "2024-02-15", "ps": "2023-12-29", "pe": "2023-12-31", "tot": 608.1, "paid": 608.1, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "470", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1167104 (id 470), billed to MasterCare Recuperative. QB memo \"December\". Paid in full in QuickBooks. QuickBooks shows the number with commas (1,167,104)."}, {"lf": false, "leg": "1167105", "num": "1167105-DN", "dt": "2024-02-02", "due": "2024-02-15", "ps": "2024-01-01", "pe": "2024-01-31", "tot": 6283.7, "paid": 6283.7, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "472", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1167105 (id 472), billed to MasterCare Recuperative. QB memo \"January\". Paid in full in QuickBooks. QuickBooks shows the number with commas (1,167,105)."}, {"lf": false, "leg": "1167126", "num": "1167126-DN", "dt": "2024-02-29", "due": "2024-04-14", "ps": "2024-02-01", "pe": "2024-02-29", "tot": 5878.3, "paid": 5278.3, "wo": 600.0, "cr": 0.0, "st": "paid", "qid": "570", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1167126 (id 570), billed to MasterCare Recuperative. QB memo \"February\". MasterCare paid $5,278.30; the $600.00 shortfall was cleared by QuickBooks deletion credit memo 1902 (02/19/2025) and is imported as a write-off. QuickBooks shows the number with commas (1,167,126)."}, {"lf": false, "leg": "1167142", "num": "1167142-DN", "dt": "2024-04-16", "due": "2024-04-29", "ps": "2024-03-01", "pe": "2024-03-31", "tot": 6283.7, "paid": 5278.3, "wo": 1005.4, "cr": 0.0, "st": "paid", "qid": "732", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1167142 (id 732), billed to MasterCare Recuperative. QB memo \"March\". MasterCare paid $5,278.30; the $1,005.40 shortfall was cleared by QuickBooks deletion credit memo 1902 (02/19/2025) and is imported as a write-off. QuickBooks shows the number with commas (1,167,142)."}]'::jsonb;
  j_line jsonb := '[{"num": "1167104-DN", "d": "Respite - Dec 29-31, 2023 (3 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 608.1, "a": 608.1, "ps": "2023-12-29", "pe": "2023-12-31"}, {"num": "1167105-DN", "d": "Respite - Jan 2024 (31 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 6283.7, "a": 6283.7, "ps": "2024-01-01", "pe": "2024-01-31"}, {"num": "1167126-DN", "d": "Respite - Feb 2024 (29 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 5878.3, "a": 5878.3, "ps": "2024-02-01", "pe": "2024-02-29"}, {"num": "1167142-DN", "d": "Respite - Mar 2024 (31 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 6283.7, "a": 6283.7, "ps": "2024-03-01", "pe": "2024-03-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "831", "num": "1167104-DN", "a": 608.1, "d": "2024-04-22", "m": "other", "ref": "", "n": "method not stated in QuickBooks; no reference in QuickBooks"}, {"qb": "832", "num": "1167105-DN", "a": 6283.7, "d": "2024-04-22", "m": "other", "ref": "", "n": "method not stated in QuickBooks; no reference in QuickBooks"}, {"qb": "833", "num": "1167126-DN", "a": 5278.3, "d": "2024-04-22", "m": "other", "ref": "", "n": "method not stated in QuickBooks; no reference in QuickBooks"}, {"qb": "834", "num": "1167142-DN", "a": 5278.3, "d": "2024-04-22", "m": "other", "ref": "", "n": "method not stated in QuickBooks; no reference in QuickBooks"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='dz.|cz.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('91168ac55d2750bdc431d384da30c9c9','36a89b22b1dbb352c084a232745101d7','706e6a1bbaf65cb26f479220ec9aa332')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status): the suffixed CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number. No exception: no B01/B02 row shares a QuickBooks number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Dz.', 'Cz.', '1901-01-01', 'dz.|cz.|1901-01-01', 'discharged', v_llc, '2023-12-29', '2024-07-31',
          'Former resident, created from the QuickBooks legacy import. admitted 12/29/2023 per the QB customer notes; last billed for July 2024 (move-out date inferred).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2023-12-29', '2024-07-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, Sacramento Senior Living, home #25). admitted 12/29/2023 per the QB customer notes; last billed for July 2024 (move-out date inferred).');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,x.cr,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,cr numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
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

QB customer 83 "Mastercare Respite" (deleted): home #25; shared room; date of admission 12/29/23; respite under the MasterCare Medical Respite Program; daily rate $202.70; LOA dated 01/24/24. The move-out date is inferred from the last QuickBooks invoice. Imported: Dec 2023 to Mar 2024 with MasterCare''s payments of 04/22/2024. February and March 2024 were each paid $5,278.30; the shortfalls ($600.00 and $1,005.40) were cleared in QuickBooks by a deletion credit memo (02/19/2025, "Open Debt Cleared $26,334.80") and are imported as write-offs. NOT imported (on the accountant''s MasterCare list): the April to July 2024 invoices ($24,729.40), never paid in QuickBooks and cleared only by that deletion credit memo. A voided $0.00 payment is not imported.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,cr,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,credits_applied,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_cr', (select coalesce(sum(credits_applied),0) from accounting_invoice where resident_id=v_res),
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
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 19053.8 or (v_out->>'pay_total')::numeric <> 17448.4
     or (v_out->>'inv_wo')::numeric <> 1605.4 or (v_out->>'inv_cr')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 19053.8 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Dz.Cz. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Dz.Cz. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B03';
  v_llc text := 'LLC-0010';
  v_fac uuid := '73b2db90-3961-4e3e-9df7-3289eb0c9412';
  v_res uuid := '65dc2242-0453-5012-a21e-8896111a5b6c';
  v_stay uuid := 'a192c3c0-add2-5c1c-8aa8-400c350e049f';
  v_note uuid := '07b952c3-04a5-5917-8f32-a2d364415273';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 150';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3500, "s": "2025-01-01", "e": "2025-01-31", "rt": "monthly", "id": "f9283772-3ca4-53dd-8c22-b4822daa532f", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 150). Private Pay (Full); monthly rate 3,500.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "2171115", "num": "2171115-QB", "dt": "2024-12-18", "due": "2024-12-31", "ps": "2025-01-01", "pe": "2025-01-31", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "1682", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 2171115 (id 1682), billed to Private Pay (Full). QB memo \"January\". Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,115)."}]'::jsonb;
  j_line jsonb := '[{"num": "2171115-QB", "d": "Monthly rate - Jan 2025", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2025-01-01", "pe": "2025-01-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1701", "num": "2171115-QB", "a": 3500, "d": "2024-12-23", "m": "check", "ref": "138", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='qz.|bz.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('d2ca748033190fac475a11d4ff1dcf45','ecb72b65317072d7cb11f5651042cf1a','ed13e3ced73e394d8661ea821ac37040')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status): the suffixed CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number. No exception: no B01/B02 row shares a QuickBooks number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Qz.', 'Bz.', '1901-01-01', 'qz.|bz.|1901-01-01', 'discharged', v_llc, '2024-09-20', '2025-01-31',
          'Former resident, created from the QuickBooks legacy import. date of admission 09/20/2024 per the QB customer notes; only January 2025 was billed here (move-out date inferred).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-09-20', '2025-01-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, Sacramento Senior Living, home #25). date of admission 09/20/2024 per the QB customer notes; only January 2025 was billed here (move-out date inferred).');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,x.cr,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,cr numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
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

QB customer 150 (fiduciary): moved from another care home; QB notes say bill from January forward; date of admission 09/20/24; rate $3,500.00; bill to the fiduciary. The fiduciary has no CRM payer alias, so the invoice is on Private Pay (Full) (as in batch B02). The home is not stated in QuickBooks; home #25 is inferred, and so is the move-out date. One invoice (January 2025) paid by check 138.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,cr,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,credits_applied,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_cr', (select coalesce(sum(credits_applied),0) from accounting_invoice where resident_id=v_res),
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
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 3500.0 or (v_out->>'pay_total')::numeric <> 3500.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_cr')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 3500.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Qz.Bz. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Qz.Bz. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B03';
  v_llc text := 'LLC-0010';
  v_fac uuid := '73b2db90-3961-4e3e-9df7-3289eb0c9412';
  v_res uuid := 'd937c793-a76f-5b92-8246-a632a75f4dbd';
  v_stay uuid := '7e887883-4811-5f2c-a48e-8ff8fd26412b';
  v_note uuid := '986546cc-931e-56b3-9d8c-49349489cfd0';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 164 and 189';
  j_prof jsonb := '[{"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 7444.2, "s": "2025-03-25", "e": "2026-01-31", "rt": "monthly", "id": "18c49b4a-0bb6-5fae-bc9d-9c11c93ce8b2", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 164 and 189). MasterCare Long-Term; monthly rate 7,444.20. Never billed by the CRM."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1420.07, "s": "2025-03-25", "e": "2025-12-31", "rt": "monthly", "id": "02915eba-cd7b-5228-8e1b-5df11a4b2a7c", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 164 and 189). Private Pay (Resident''s Portion); monthly rate 1,420.07. Never billed by the CRM."}, {"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 1420.07, "s": "2026-01-01", "e": "2026-02-28", "rt": "monthly", "id": "a86607cc-a580-541a-ab2d-4ee0fa9df28f", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 164 and 189). Private Pay (Full); monthly rate 1,420.07. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "2171189", "num": "2171189-RC", "dt": "2025-03-31", "due": "2025-05-15", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 7444.2, "paid": 7444.2, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2051", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 2171189 (id 2051), billed to MasterCare Long-Term. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,189)."}, {"lf": false, "leg": "2171194", "num": "2171194-RC", "dt": "2025-04-20", "due": "2025-06-04", "ps": "2025-05-01", "pe": "2025-05-31", "tot": 7444.2, "paid": 7444.2, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2126", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 2171194 (id 2126), billed to MasterCare Long-Term. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,194)."}, {"lf": false, "leg": "2171225", "num": "2171225-RC", "dt": "2025-05-20", "due": "2025-07-04", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 7444.2, "paid": 7444.2, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2212", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 2171225 (id 2212), billed to MasterCare Long-Term. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,225)."}, {"lf": false, "leg": "100845(104)", "num": "100845(104)-RC", "dt": "2025-06-20", "due": "2025-08-04", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 7444.2, "paid": 7444.2, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2289", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100845(104) (id 2289), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": true, "leg": "100845(144)", "num": "100845(144)-RC", "dt": "2025-08-31", "due": "2025-10-30", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 7544.2, "paid": 7544.2, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2523", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100845(144) (id 2523), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(178)", "num": "100845(178)-RC", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 7444.2, "paid": 7444.2, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2679", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100845(178) (id 2679), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(199)", "num": "100845(199)-RC", "dt": "2025-10-31", "due": "2025-12-30", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 7444.2, "paid": 7444.2, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2773", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100845(199) (id 2773), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(271)", "num": "100845(271)-RC", "dt": "2025-11-30", "due": "2026-01-29", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 7444.2, "paid": 7444.2, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "3148", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100845(271) (id 3148), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(308)", "num": "100845(308)-RC", "dt": "2025-12-31", "due": "2026-03-01", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 7444.2, "paid": 7444.2, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "3226", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100845(308) (id 3226), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(120)", "num": "100845(120)-RC", "dt": "2025-06-27", "due": "2025-07-10", "ps": "2025-03-25", "pe": "2025-03-31", "tot": 55.8, "paid": 55.8, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2337", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(120) (id 2337), billed to Private Pay (Resident''s Portion). QB line \"March\". Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(121)", "num": "100845(121)-RC", "dt": "2025-06-27", "due": "2025-07-10", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 55.8, "paid": 55.8, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2338", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(121) (id 2338), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(122)", "num": "100845(122)-RC", "dt": "2025-06-27", "due": "2025-07-10", "ps": "2025-05-01", "pe": "2025-05-31", "tot": 55.8, "paid": 55.8, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2339", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(122) (id 2339), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(159)", "num": "100845(159)-RC", "dt": "2025-07-20", "due": "2025-08-02", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 55.8, "paid": 55.8, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2546", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(159) (id 2546), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(160)", "num": "100845(160)-RC", "dt": "2025-07-20", "due": "2025-08-02", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 1196.87, "paid": 1196.87, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2547", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(160) (id 2547), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(161)", "num": "100845(161)-RC", "dt": "2025-07-20", "due": "2025-08-02", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 1420.07, "paid": 1420.07, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2548", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(161) (id 2548), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(222)", "num": "100845(222)-RC", "dt": "2025-08-20", "due": "2025-09-02", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 1420.07, "paid": 1420.07, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2839", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(222) (id 2839), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(223)", "num": "100845(223)-RC", "dt": "2025-09-20", "due": "2025-10-03", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 1420.07, "paid": 1420.07, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2840", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(223) (id 2840), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(236)", "num": "100845(236)-RC", "dt": "2025-10-20", "due": "2025-11-02", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 1420.07, "paid": 1420.07, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2868", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(236) (id 2868), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(263)", "num": "100845(263)-RC", "dt": "2025-11-20", "due": "2025-12-03", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 1420.07, "paid": 1420.07, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "3127", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(263) (id 3127), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(295)", "num": "100845(295)-RC", "dt": "2025-12-20", "due": "2026-01-02", "ps": "2026-01-01", "pe": "2026-01-31", "tot": 1420.07, "paid": 1420.07, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "3208", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100845(295) (id 3208), billed to Private Pay (Full). MasterCare billed nothing for this month (its invoice was voided in QuickBooks), so this is on Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(325)", "num": "100845(325)-RC", "dt": "2026-01-20", "due": "2026-02-02", "ps": "2026-02-01", "pe": "2026-02-28", "tot": 1420.07, "paid": 1420.07, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "3277", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100845(325) (id 3277), billed to Private Pay (Full). MasterCare billed nothing for this month (its invoice was voided in QuickBooks), so this is on Private Pay (Full). Billed for February 2026, after the 01/31/2026 move-out. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "2171189-RC", "d": "Shared Room - With Level of Care - Apr 2025", "ct": "room_and_board", "q": 1, "u": 7444.2, "a": 7444.2, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "2171194-RC", "d": "Shared Room - With Level of Care - May 2025", "ct": "room_and_board", "q": 1, "u": 7444.2, "a": 7444.2, "ps": "2025-05-01", "pe": "2025-05-31"}, {"num": "2171225-RC", "d": "Shared Room - With Level of Care - Jun 2025", "ct": "room_and_board", "q": 1, "u": 7444.2, "a": 7444.2, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100845(104)-RC", "d": "Shared Room - With Level of Care - Jul 2025", "ct": "room_and_board", "q": 1, "u": 7444.2, "a": 7444.2, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100845(144)-RC", "d": "Shared Room - With Level of Care - Aug 2025", "ct": "room_and_board", "q": 1, "u": 7444.2, "a": 7444.2, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "100845(144)-RC", "d": "Late fee (QB line \"Flat fee - Applied on Sep 4, 2025\")", "ct": "other", "q": 1, "u": 100, "a": 100, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "100845(178)-RC", "d": "Shared Room - With Level of Care - Sep 2025", "ct": "room_and_board", "q": 1, "u": 7444.2, "a": 7444.2, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "100845(199)-RC", "d": "Shared Room - With Level of Care - Oct 2025", "ct": "room_and_board", "q": 1, "u": 7444.2, "a": 7444.2, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "100845(271)-RC", "d": "Shared Room - With Level of Care - Nov 2025", "ct": "room_and_board", "q": 1, "u": 7444.2, "a": 7444.2, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "100845(308)-RC", "d": "Shared Room - With Level of Care - Dec 2025", "ct": "room_and_board", "q": 1, "u": 7444.2, "a": 7444.2, "ps": "2025-12-01", "pe": "2025-12-31"}, {"num": "100845(120)-RC", "d": "Resident''s portion - Mar 25-31, 2025", "ct": "room_and_board", "q": 1, "u": 55.8, "a": 55.8, "ps": "2025-03-25", "pe": "2025-03-31"}, {"num": "100845(121)-RC", "d": "Resident''s portion - Apr 2025", "ct": "room_and_board", "q": 1, "u": 55.8, "a": 55.8, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "100845(122)-RC", "d": "Resident''s portion - May 2025", "ct": "room_and_board", "q": 1, "u": 55.8, "a": 55.8, "ps": "2025-05-01", "pe": "2025-05-31"}, {"num": "100845(159)-RC", "d": "Resident''s portion - Jun 2025", "ct": "room_and_board", "q": 1, "u": 55.8, "a": 55.8, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100845(160)-RC", "d": "Resident''s portion - Jul 2025", "ct": "room_and_board", "q": 1, "u": 55.8, "a": 55.8, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100845(160)-RC", "d": "Rate increase (QB line)", "ct": "room_and_board", "q": 1, "u": 1141.07, "a": 1141.07, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100845(161)-RC", "d": "Resident''s portion - Aug 2025", "ct": "room_and_board", "q": 1, "u": 1420.07, "a": 1420.07, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "100845(222)-RC", "d": "Resident''s portion - Sep 2025", "ct": "room_and_board", "q": 1, "u": 1420.07, "a": 1420.07, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "100845(223)-RC", "d": "Resident''s portion - Oct 2025", "ct": "room_and_board", "q": 1, "u": 1420.07, "a": 1420.07, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "100845(236)-RC", "d": "Resident''s portion - Nov 2025", "ct": "room_and_board", "q": 1, "u": 1420.07, "a": 1420.07, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "100845(263)-RC", "d": "Resident''s portion - Dec 2025", "ct": "room_and_board", "q": 1, "u": 1420.07, "a": 1420.07, "ps": "2025-12-01", "pe": "2025-12-31"}, {"num": "100845(295)-RC", "d": "Monthly rate - Jan 2026", "ct": "room_and_board", "q": 1, "u": 1420.07, "a": 1420.07, "ps": "2026-01-01", "pe": "2026-01-31"}, {"num": "100845(325)-RC", "d": "Monthly rate - Feb 2026", "ct": "room_and_board", "q": 1, "u": 1420.07, "a": 1420.07, "ps": "2026-02-01", "pe": "2026-02-28"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2559", "num": "2171189-RC", "a": 7444.2, "d": "2025-07-28", "m": "ach", "ref": "", "n": "MasterCare paid by ACH (QuickBooks method \"ACH\"); one QB payment of $22,332.60 split over three invoices"}, {"qb": "2559", "num": "2171194-RC", "a": 7444.2, "d": "2025-07-28", "m": "ach", "ref": "", "n": "MasterCare paid by ACH (QuickBooks method \"ACH\"); one QB payment of $22,332.60 split over three invoices"}, {"qb": "2559", "num": "2171225-RC", "a": 7444.2, "d": "2025-07-28", "m": "ach", "ref": "", "n": "MasterCare paid by ACH (QuickBooks method \"ACH\"); one QB payment of $22,332.60 split over three invoices"}, {"qb": "2761", "num": "100845(104)-RC", "a": 7444.2, "d": "2025-09-08", "m": "ach", "ref": "", "n": "MasterCare paid by ACH (QuickBooks method \"ACH\")"}, {"qb": "3264", "num": "100845(144)-RC", "a": 7544.2, "d": "2026-01-15", "m": "other", "ref": "", "n": "method not stated in QuickBooks; QB memo names the account the payment was made to"}, {"qb": "3639", "num": "100845(178)-RC", "a": 7444.2, "d": "2026-03-26", "m": "ach", "ref": "", "n": "MasterCare paid by ACH (QuickBooks method \"ACH\"); one QB payment of $29,776.80 split over four invoices"}, {"qb": "3639", "num": "100845(199)-RC", "a": 7444.2, "d": "2026-03-26", "m": "ach", "ref": "", "n": "MasterCare paid by ACH (QuickBooks method \"ACH\"); one QB payment of $29,776.80 split over four invoices"}, {"qb": "3639", "num": "100845(271)-RC", "a": 7444.2, "d": "2026-03-26", "m": "ach", "ref": "", "n": "MasterCare paid by ACH (QuickBooks method \"ACH\"); one QB payment of $29,776.80 split over four invoices"}, {"qb": "3639", "num": "100845(308)-RC", "a": 7444.2, "d": "2026-03-26", "m": "ach", "ref": "", "n": "MasterCare paid by ACH (QuickBooks method \"ACH\"); one QB payment of $29,776.80 split over four invoices"}, {"qb": "2757", "num": "100845(120)-RC", "a": 55.8, "d": "2025-09-12", "m": "check", "ref": "1387273", "n": "QuickBooks recorded this check into \"Cash & Cash Equivalents\" (a bank-feed account), not Undeposited Funds; no matching bank deposit duplicate was found, so it is imported as a real payment; one QB payment split over several invoices"}, {"qb": "2757", "num": "100845(121)-RC", "a": 55.8, "d": "2025-09-12", "m": "check", "ref": "1387273", "n": "QuickBooks recorded this check into \"Cash & Cash Equivalents\" (a bank-feed account), not Undeposited Funds; no matching bank deposit duplicate was found, so it is imported as a real payment; one QB payment split over several invoices"}, {"qb": "2757", "num": "100845(122)-RC", "a": 55.8, "d": "2025-09-12", "m": "check", "ref": "1387273", "n": "QuickBooks recorded this check into \"Cash & Cash Equivalents\" (a bank-feed account), not Undeposited Funds; no matching bank deposit duplicate was found, so it is imported as a real payment; one QB payment split over several invoices"}, {"qb": "2757", "num": "100845(159)-RC", "a": 55.8, "d": "2025-09-12", "m": "check", "ref": "1387273", "n": "QuickBooks recorded this check into \"Cash & Cash Equivalents\" (a bank-feed account), not Undeposited Funds; no matching bank deposit duplicate was found, so it is imported as a real payment; one QB payment split over several invoices"}, {"qb": "2757", "num": "100845(160)-RC", "a": 417.87, "d": "2025-09-12", "m": "check", "ref": "1387273", "n": "QuickBooks recorded this check into \"Cash & Cash Equivalents\" (a bank-feed account), not Undeposited Funds; no matching bank deposit duplicate was found, so it is imported as a real payment; one QB payment split over several invoices"}, {"qb": "2757", "num": "100845(161)-RC", "a": 779.0, "d": "2025-09-12", "m": "check", "ref": "1387273", "n": "QuickBooks recorded this check into \"Cash & Cash Equivalents\" (a bank-feed account), not Undeposited Funds; no matching bank deposit duplicate was found, so it is imported as a real payment; one QB payment split over several invoices"}, {"qb": "2758", "num": "100845(222)-RC", "a": 1420.07, "d": "2025-09-12", "m": "check", "ref": "1389865", "n": "QuickBooks recorded this check into \"Cash & Cash Equivalents\" (a bank-feed account), not Undeposited Funds; no matching bank deposit duplicate was found, so it is imported as a real payment"}, {"qb": "3199", "num": "100845(223)-RC", "a": 1420.07, "d": "2025-12-18", "m": "check", "ref": "1399854", "n": ""}, {"qb": "3241", "num": "100845(236)-RC", "a": 1420.07, "d": "2026-01-02", "m": "check", "ref": "1403159", "n": "one QB payment split over several invoices"}, {"qb": "3241", "num": "100845(263)-RC", "a": 1420.07, "d": "2026-01-02", "m": "check", "ref": "1403159", "n": "one QB payment split over several invoices"}, {"qb": "3241", "num": "100845(295)-RC", "a": 934.8, "d": "2026-01-02", "m": "check", "ref": "1403159", "n": "one QB payment split over several invoices"}, {"qb": "3300", "num": "100845(325)-RC", "a": 1420.07, "d": "2026-02-02", "m": "check", "ref": "1393182", "n": ""}, {"qb": "3301", "num": "100845(160)-RC", "a": 779.0, "d": "2026-02-02", "m": "check", "ref": "1396569", "n": "one QB payment split over several invoices"}, {"qb": "3301", "num": "100845(161)-RC", "a": 155.8, "d": "2026-02-02", "m": "check", "ref": "1396569", "n": "one QB payment split over several invoices"}, {"qb": "3301", "num": "100845(295)-RC", "a": 485.27, "d": "2026-02-02", "m": "check", "ref": "1396569", "n": "one QB payment split over several invoices"}, {"qb": "3476", "num": "100845(161)-RC", "a": 485.27, "d": "2026-02-06", "m": "check", "ref": "1407838", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='rz.|kz.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('8be7f910bf17d3688471bc9bed22d043','132e69a0e599f837a7b0659d11ddc12f','d29d6ec2abf0d46881f030130c31ead5','c707fc1f4a84e6b8cec933f3e2b93dcb')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629','70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 3 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','7cab6557-29e6-4925-8565-04dc07ee9558')) <> 3 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status): the suffixed CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number. No exception: no B01/B02 row shares a QuickBooks number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Rz.', 'Kz.', '1901-01-01', 'rz.|kz.|1901-01-01', 'discharged', v_llc, '2025-03-25', '2026-01-31',
          'Former resident, created from the QuickBooks legacy import. admitted 03/25/2025 and moved out 01/31/2026 per the QB customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-03-25', '2026-01-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, Sacramento Senior Living, home #25). admitted 03/25/2025 and moved out 01/31/2026 per the QB customer notes.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,x.cr,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,cr numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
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

QB customers 164 (MasterCare) and 189 (private portion, deleted): home #25; date of admission 03/25/2025 (QB notes give 03/25-27/2025); moved out 01/31/26; MasterCare Long-Term $7,444.20 a month; resident''s portion $55.80, later $1,420.07. Imported: nine MasterCare invoices (April to December 2025) and twelve private-portion invoices (March 2025 to February 2026) with their payments. January and February 2026 are on Private Pay (Full) because MasterCare billed nothing for them (its invoices were voided); February 2026 was billed after the move-out. Two checks (1387273 and 1389865, 09/12/2025) were recorded in QuickBooks into "Cash & Cash Equivalents"; no duplicate deposit was found, so both are imported. NOT imported: a duplicate QuickBooks customer 182 ("Master Care", deleted) that billed April to July 2025 again with late fees (cleared by a deletion credit memo) and March 25-31, 2025 ($1,680.91 + a $100.00 late fee), which is on the accountant''s MasterCare list; voided $0.00 invoices.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,cr,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,credits_applied,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_cr', (select coalesce(sum(credits_applied),0) from accounting_invoice where resident_id=v_res),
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
  if (v_out->>'inv_count')::int <> 21 or (v_out->>'inv_total')::numeric <> 78458.36 or (v_out->>'pay_total')::numeric <> 78458.36
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_cr')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 1 or (v_out->>'line_total')::numeric <> 78458.36 or (v_out->>'line_count')::int <> 23 or (v_out->>'pay_count')::int <> 25
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 3
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Rz.Kz. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Rz.Kz. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B03';
  v_llc text := 'LLC-0010';
  v_fac uuid := '479f5fa0-b084-4488-9a04-75c1a29e30af';
  v_res uuid := '642ff08a-b1ac-5b63-ae98-781cd2f57524';
  v_stay uuid := 'a8e48b1e-c28a-50f1-8d0b-6fb9c48de490';
  v_note uuid := '57e08488-d6bc-5b8b-82c4-a313292f0cef';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 185 and 190';
  j_prof jsonb := '[{"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 5843.9, "s": "2025-06-02", "e": "2025-12-15", "rt": "monthly", "id": "37c7da2e-2200-58fa-ad20-90187536d7fc", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 185 and 190). MasterCare Long-Term; monthly rate 5,843.90. Never billed by the CRM."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 656.1, "s": "2025-06-02", "e": "2025-12-15", "rt": "monthly", "id": "6a72191a-88dc-58f6-9e93-fc96f640cc29", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 185 and 190). Private Pay (Resident''s Portion); monthly rate 656.10. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100845(126)", "num": "100845(126)-JS", "dt": "2025-06-30", "due": "2025-08-29", "ps": "2025-06-02", "pe": "2025-06-30", "tot": 5843.9, "paid": 5843.9, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2384", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100845(126) (id 2384), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(127)", "num": "100845(127)-JS", "dt": "2025-07-31", "due": "2025-09-29", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 5843.9, "paid": 5843.9, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2385", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100845(127) (id 2385), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(153)", "num": "100845(153)-JS", "dt": "2025-08-31", "due": "2025-10-30", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 5843.9, "paid": 5843.9, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2540", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100845(153) (id 2540), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(216)", "num": "100845(216)-JS", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 5843.9, "paid": 5843.9, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2825", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100845(216) (id 2825), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(245)", "num": "100845(245)-JS", "dt": "2025-10-31", "due": "2025-12-30", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 5843.9, "paid": 5843.9, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2970", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100845(245) (id 2970), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(273)", "num": "100845(273)-JS", "dt": "2025-11-30", "due": "2026-01-29", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 5843.9, "paid": 5843.9, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "3150", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100845(273) (id 3150), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(304)", "num": "100845(304)-JS", "dt": "2025-12-30", "due": "2026-02-13", "ps": "2025-12-01", "pe": "2025-12-15", "tot": 2827.69, "paid": 2827.69, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "3222", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100845(304) (id 3222), billed to MasterCare Long-Term. QB line \"Final Prorated Billig 12/01/25-12/15/25\". Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(124)", "num": "100845(124)-JS", "dt": "2025-06-30", "due": "2025-07-13", "ps": "2025-06-02", "pe": "2025-06-30", "tot": 656.1, "paid": 656.1, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2382", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(124) (id 2382), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(125)", "num": "100845(125)-JS", "dt": "2025-06-30", "due": "2025-07-13", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 656.1, "paid": 656.1, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2383", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(125) (id 2383), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(152)", "num": "100845(152)-JS", "dt": "2025-07-20", "due": "2025-08-02", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 656.1, "paid": 656.1, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2539", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(152) (id 2539), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(191)", "num": "100845(191)-JS", "dt": "2025-09-05", "due": "2025-09-18", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 656.1, "paid": 656.1, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2721", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(191) (id 2721), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(215)", "num": "100845(215)-JS", "dt": "2025-09-20", "due": "2025-10-03", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 656.1, "paid": 656.1, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2823", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(215) (id 2823), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(232)", "num": "100845(232)-JS", "dt": "2025-10-20", "due": "2025-11-02", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 656.1, "paid": 656.1, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2864", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(232) (id 2864), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(259)", "num": "100845(259)-JS", "dt": "2025-11-20", "due": "2025-12-03", "ps": "2025-12-01", "pe": "2025-12-15", "tot": 656.1, "paid": 656.1, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "3123", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(259) (id 3123), billed to Private Pay (Resident''s Portion). Second line: QB line \"Refunded to family $-338.56\", a $338.56 charge in QuickBooks. It is the part of the December payment returned to the family: QuickBooks check 7021 (Purchase 3219, 12/23/2025, $338.56, memo \"refund\") was written to the family. Amount imported as QuickBooks shows it. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100845(126)-JS", "d": "Shared Room - With Level of Care - Jun 2025", "ct": "room_and_board", "q": 1, "u": 5843.9, "a": 5843.9, "ps": "2025-06-02", "pe": "2025-06-30"}, {"num": "100845(127)-JS", "d": "Shared Room - With Level of Care - Jul 2025", "ct": "room_and_board", "q": 1, "u": 5843.9, "a": 5843.9, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100845(153)-JS", "d": "Shared Room - With Level of Care - Aug 2025", "ct": "room_and_board", "q": 1, "u": 5843.9, "a": 5843.9, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "100845(216)-JS", "d": "Shared Room - With Level of Care - Sep 2025", "ct": "room_and_board", "q": 1, "u": 5843.9, "a": 5843.9, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "100845(245)-JS", "d": "Shared Room - With Level of Care - Oct 2025", "ct": "room_and_board", "q": 1, "u": 5843.9, "a": 5843.9, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "100845(273)-JS", "d": "Shared Room - With Level of Care - Nov 2025", "ct": "room_and_board", "q": 1, "u": 5843.9, "a": 5843.9, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "100845(304)-JS", "d": "Final prorated billing - Dec 1-15, 2025", "ct": "room_and_board", "q": 1, "u": 2827.69, "a": 2827.69, "ps": "2025-12-01", "pe": "2025-12-15"}, {"num": "100845(124)-JS", "d": "Resident''s portion - Jun 2025", "ct": "room_and_board", "q": 1, "u": 656.1, "a": 656.1, "ps": "2025-06-02", "pe": "2025-06-30"}, {"num": "100845(125)-JS", "d": "Resident''s portion - Jul 2025", "ct": "room_and_board", "q": 1, "u": 656.1, "a": 656.1, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100845(152)-JS", "d": "Resident''s portion - Aug 2025", "ct": "room_and_board", "q": 1, "u": 656.1, "a": 656.1, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "100845(191)-JS", "d": "Resident''s portion - Sep 2025", "ct": "room_and_board", "q": 1, "u": 656.1, "a": 656.1, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "100845(215)-JS", "d": "Resident''s portion - Oct 2025", "ct": "room_and_board", "q": 1, "u": 656.1, "a": 656.1, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "100845(232)-JS", "d": "Resident''s portion - Nov 2025", "ct": "room_and_board", "q": 1, "u": 656.1, "a": 656.1, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "100845(259)-JS", "d": "Resident''s portion - Dec 2025", "ct": "room_and_board", "q": 1, "u": 317.54, "a": 317.54, "ps": "2025-12-01", "pe": "2025-12-15"}, {"num": "100845(259)-JS", "d": "Overpayment refunded to family by check 7021 on 12/23/2025 (QB Purchase 3219)", "ct": "other", "q": 1, "u": 338.56, "a": 338.56, "ps": "2025-12-01", "pe": "2025-12-15"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3262", "num": "100845(126)-JS", "a": 5843.9, "d": "2026-01-15", "m": "other", "ref": "", "n": "method not stated in QuickBooks; QB memo names the account the payment was made to; one QB payment of $29,219.50 split over five invoices"}, {"qb": "3262", "num": "100845(127)-JS", "a": 5843.9, "d": "2026-01-15", "m": "other", "ref": "", "n": "method not stated in QuickBooks; QB memo names the account the payment was made to; one QB payment of $29,219.50 split over five invoices"}, {"qb": "3262", "num": "100845(153)-JS", "a": 5843.9, "d": "2026-01-15", "m": "other", "ref": "", "n": "method not stated in QuickBooks; QB memo names the account the payment was made to; one QB payment of $29,219.50 split over five invoices"}, {"qb": "3262", "num": "100845(216)-JS", "a": 5843.9, "d": "2026-01-15", "m": "other", "ref": "", "n": "method not stated in QuickBooks; QB memo names the account the payment was made to; one QB payment of $29,219.50 split over five invoices"}, {"qb": "3262", "num": "100845(245)-JS", "a": 5843.9, "d": "2026-01-15", "m": "other", "ref": "", "n": "method not stated in QuickBooks; QB memo names the account the payment was made to; one QB payment of $29,219.50 split over five invoices"}, {"qb": "3642", "num": "100845(273)-JS", "a": 5843.9, "d": "2026-03-26", "m": "ach", "ref": "", "n": "MasterCare paid by ACH (QuickBooks method \"ACH\"); one QB payment of $8,671.59 split over two invoices"}, {"qb": "3642", "num": "100845(304)-JS", "a": 2827.69, "d": "2026-03-26", "m": "ach", "ref": "", "n": "MasterCare paid by ACH (QuickBooks method \"ACH\"); one QB payment of $8,671.59 split over two invoices"}, {"qb": "2431", "num": "100845(124)-JS", "a": 656.1, "d": "2025-07-02", "m": "other", "ref": "000165", "n": "QuickBooks Payments payment (card or bank transfer not shown in QuickBooks); reference = QuickBooks Payment ID"}, {"qb": "2501", "num": "100845(125)-JS", "a": 656.1, "d": "2025-07-11", "m": "other", "ref": "057562", "n": "QuickBooks Payments payment (card or bank transfer not shown in QuickBooks); reference = QuickBooks Payment ID"}, {"qb": "2567", "num": "100845(152)-JS", "a": 656.1, "d": "2025-07-30", "m": "other", "ref": "021017", "n": "QuickBooks Payments payment (card or bank transfer not shown in QuickBooks); reference = QuickBooks Payment ID"}, {"qb": "2725", "num": "100845(191)-JS", "a": 656.1, "d": "2025-09-05", "m": "other", "ref": "058765", "n": "QuickBooks Payments payment (card or bank transfer not shown in QuickBooks); reference = QuickBooks Payment ID"}, {"qb": "2830", "num": "100845(215)-JS", "a": 656.1, "d": "2025-10-06", "m": "other", "ref": "038583", "n": "QuickBooks Payments payment (card or bank transfer not shown in QuickBooks); reference = QuickBooks Payment ID"}, {"qb": "3026", "num": "100845(232)-JS", "a": 656.1, "d": "2025-11-01", "m": "other", "ref": "089466", "n": "QuickBooks Payments payment (card or bank transfer not shown in QuickBooks); reference = QuickBooks Payment ID"}, {"qb": "3161", "num": "100845(259)-JS", "a": 656.1, "d": "2025-12-03", "m": "other", "ref": "033470", "n": "QuickBooks Payments payment (card or bank transfer not shown in QuickBooks); reference = QuickBooks Payment ID"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='jz.|sz.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('35ad9b39459e28b8ab6ae4bc06cc8137','f746c0066fa8b1d31ba0342a4fcee9ab','5283b278f16d3d51d86925424b460c32','b22e4c630046d7afe91df6b207b36350')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status): the suffixed CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number. No exception: no B01/B02 row shares a QuickBooks number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Jz.', 'Sz.', '1901-01-01', 'jz.|sz.|1901-01-01', 'deceased', v_llc, '2025-06-02', '2025-12-15',
          'Former resident, created from the QuickBooks legacy import. admitted 06/02/2025 and passed away 12/15/2025 per the QB customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-06-02', '2025-12-15', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, Sacramento Senior Living III, home #7). admitted 06/02/2025 and passed away 12/15/2025 per the QB customer notes.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,x.cr,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,cr numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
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

QB customers 185 (MasterCare) and 190 (private portion): home #7 (8901 Sonoma Valley Way); date of admission 06/02/25; passed away 12/15/2025; total rate $6,500.00 = MasterCare Long-Term $5,843.90 + resident''s portion $656.10. Imported: seven MasterCare and seven private-portion invoices with their payments (the private portion was paid by QuickBooks Payments). The December private-portion invoice has a line "Refunded to family $-338.56" that QuickBooks shows as a $338.56 charge: it is the overpayment refunded to the family by QuickBooks check 7021 (Purchase 3219, 12/23/2025, $338.56). Imported as QuickBooks shows it (December $317.54 + refunded $338.56 = $656.10 paid).',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,cr,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,credits_applied,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_cr', (select coalesce(sum(credits_applied),0) from accounting_invoice where resident_id=v_res),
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
  if (v_out->>'inv_count')::int <> 14 or (v_out->>'inv_total')::numeric <> 42483.79 or (v_out->>'pay_total')::numeric <> 42483.79
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_cr')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 42483.79 or (v_out->>'line_count')::int <> 15 or (v_out->>'pay_count')::int <> 14
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Jz.Sz. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Jz.Sz. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B03';
  v_llc text := 'LLC-0010';
  v_fac uuid := '0df788e6-131c-4e3e-bbec-31ba29c43026';
  v_res uuid := 'ab6930bb-b2e7-5b5e-adab-6abe905d930f';
  v_stay uuid := '59cf21f5-d326-5fc7-8a1f-77ac56b4651d';
  v_note uuid := 'baa3425d-b021-5cc2-bd55-315a49af1b6a';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 184';
  j_prof jsonb := '[{"pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "pn": "ASC", "pt": "asc", "bt": "long_term", "rate": 4800, "s": "2025-07-01", "e": "2025-11-15", "rt": "monthly", "id": "5782cb1d-29da-5fd3-a93e-d6b7e7084e43", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 184). ASC; monthly rate 4,800.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100845(105)", "num": "100845(105)-SP", "dt": "2025-06-20", "due": "2025-07-10", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 4800.0, "paid": 4800.0, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2290", "pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "cu": "f8361d76-7253-4dfc-a4b0-f8079f1c21df", "ln": "QB invoice 100845(105) (id 2290), billed to ASC. Period inferred from the invoice date (billed in advance for the next month). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(143)", "num": "100845(143)-SP", "dt": "2025-07-20", "due": "2025-08-10", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 4800.0, "paid": 4800.0, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2522", "pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "cu": "f8361d76-7253-4dfc-a4b0-f8079f1c21df", "ln": "QB invoice 100845(143) (id 2522), billed to ASC. QB memo \"Aug.\" Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(175)", "num": "100845(175)-SP", "dt": "2025-08-20", "due": "2025-09-10", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 4800.0, "paid": 4800.0, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2676", "pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "cu": "f8361d76-7253-4dfc-a4b0-f8079f1c21df", "ln": "QB invoice 100845(175) (id 2676), billed to ASC. Period inferred from the invoice date (billed in advance for the next month). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(195)", "num": "100845(195)-SP", "dt": "2025-09-20", "due": "2025-10-10", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 4800.0, "paid": 4800.0, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2769", "pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "cu": "f8361d76-7253-4dfc-a4b0-f8079f1c21df", "ln": "QB invoice 100845(195) (id 2769), billed to ASC. QB memo \"October\". Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100845(105)-SP", "d": "Monthly rate - Jul 2025", "ct": "room_and_board", "q": 1, "u": 4800, "a": 4800, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100845(143)-SP", "d": "Monthly rate - Aug 2025", "ct": "room_and_board", "q": 1, "u": 4800, "a": 4800, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "100845(175)-SP", "d": "Monthly rate - Sep 2025", "ct": "room_and_board", "q": 1, "u": 4800, "a": 4800, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "100845(195)-SP", "d": "Monthly rate - Oct 2025", "ct": "room_and_board", "q": 1, "u": 4800, "a": 4800, "ps": "2025-10-01", "pe": "2025-10-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2445", "num": "100845(105)-SP", "a": 4800, "d": "2025-07-07", "m": "check", "ref": "6643", "n": ""}, {"qb": "2590", "num": "100845(143)-SP", "a": 4800, "d": "2025-08-04", "m": "check", "ref": "6703", "n": "payment-to-invoice link read from the invoice (paid 08/04/2025)"}, {"qb": "2724", "num": "100845(175)-SP", "a": 4800, "d": "2025-09-05", "m": "check", "ref": "6770", "n": ""}, {"qb": "2877", "num": "100845(195)-SP", "a": 4800, "d": "2025-10-20", "m": "check", "ref": "6901", "n": "QuickBooks recorded this check into \"Cash & Cash Equivalents\" (a bank-feed account), not Undeposited Funds; no matching bank deposit duplicate was found, so it is imported as a real payment"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='sz.|pz.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('4eb9a023e2b3b7a8ed9689a1cc5fbafe','b25a0ba9d9570a16b6aa2c351e4fe53a','c457a72e8d17ca581e484143fb9e29e7','5623405b8a4e4f2cfafbce17618d7c91')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('56c79940-9718-4031-9f38-6e6f1ab00283')) <> 1 or (select count(*) from accounting_customer where id in ('f8361d76-7253-4dfc-a4b0-f8079f1c21df')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status): the suffixed CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number. No exception: no B01/B02 row shares a QuickBooks number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Sz.', 'Pz.', '1901-01-01', 'sz.|pz.|1901-01-01', 'deceased', v_llc, '2025-05-19', '2025-11-15',
          'Former resident, created from the QuickBooks legacy import. moved to home #24 on 05/19/2025 and passed away 11/15/2025 per the QB customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-05-19', '2025-11-15', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, Sacramento Senior Living II, home #24). moved to home #24 on 05/19/2025 and passed away 11/15/2025 per the QB customer notes.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,x.cr,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,cr numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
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

QB customer 184 (ASC, deleted): first admitted 02/16/23 at another home (Home 20); moved to home #24 on 5/19/25; billing at this company starts July 2025; rate $4,800.00 ASC; passed away 11/15/2025. Imported: four invoices (July to October 2025) with their checks. Check 6901 (10/20/2025) was recorded in QuickBooks into "Cash & Cash Equivalents"; imported as a real payment. NOT imported, held for the accountant: the prorated final invoice 100845(229) (11/01-11/15/2025, $2,400.00), invoice 100845(301) ($3,100.00, QB line "credit applied to" another resident) and QB payment 3159 (check 1001, 12/02/2025, $5,500.00) that paid both. Evidence for the accountant: the $3,100.00 applied to 100845(301) was paid out again by QuickBooks check 7019 (Purchase 3216, 12/22/2025, $3,100.00) to Abounding Peace (Vita Bella), memo a refund for this resident to apply to another resident''s ASC account.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,cr,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,credits_applied,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_cr', (select coalesce(sum(credits_applied),0) from accounting_invoice where resident_id=v_res),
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
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 19200.0 or (v_out->>'pay_total')::numeric <> 19200.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_cr')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 19200.0 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Sz.Pz. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Sz.Pz. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B03';
  v_llc text := 'LLC-0010';
  v_fac uuid := '0df788e6-131c-4e3e-bbec-31ba29c43026';
  v_res uuid := 'fcf0ebe7-3ce9-528a-b998-dc60e8987961';
  v_stay uuid := '9a79bb65-2c0e-51ca-8db3-3b445b7ccc4d';
  v_note uuid := '832bba3d-0a98-539e-a931-2af0ba0b07a2';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 198';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3000, "s": "2025-08-01", "e": "2025-08-31", "rt": "monthly", "id": "9b9efdb6-d4ce-5f1f-bb8e-1f5800302963", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 198). Private Pay (Full); monthly rate 3,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100845(173)", "num": "100845(173)-SU", "dt": "2025-07-20", "due": "2025-08-01", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 3000.0, "paid": 3000.0, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2651", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100845(173) (id 2651), billed to Private Pay (Full). QB memo \"Aug.\" Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100845(173)-SU", "d": "Monthly rate - Aug 2025", "ct": "room_and_board", "q": 1, "u": 3000, "a": 3000, "ps": "2025-08-01", "pe": "2025-08-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2652", "num": "100845(173)-SU", "a": 3000, "d": "2025-08-08", "m": "check", "ref": "850", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='uz.|fz.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('13e0c1b299dccca6ab2cff7264c2c8d2','b8e845103071736e84864fc0fa0d0308','45c842ca59da6bdd9f91bb5cbb15de76')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status): the suffixed CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number. No exception: no B01/B02 row shares a QuickBooks number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Uz.', 'Fz.', '1901-01-01', 'uz.|fz.|1901-01-01', 'discharged', v_llc, '2025-08-01', '2025-08-31',
          'Former resident, created from the QuickBooks legacy import. one month billed (August 2025); went to a skilled nursing facility and will not return per the QB customer notes (dates and home inferred).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-08-01', '2025-08-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, Sacramento Senior Living II, home #24). one month billed (August 2025); went to a skilled nursing facility and will not return per the QB customer notes (dates and home inferred).');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,x.cr,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,cr numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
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

QB customer 198 (PP): self-pay $3,000.00; QB notes say she went to a skilled nursing facility and will not return. The home and the stay dates are not in QuickBooks; home #24 and August 2025 are inferred from the only invoice. One invoice (August 2025) paid by check 850.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,cr,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,credits_applied,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_cr', (select coalesce(sum(credits_applied),0) from accounting_invoice where resident_id=v_res),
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
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 3000.0 or (v_out->>'pay_total')::numeric <> 3000.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_cr')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 3000.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Uz.Fz. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Uz.Fz. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B03';
  v_llc text := 'LLC-0010';
  v_fac uuid := '73b2db90-3961-4e3e-9df7-3289eb0c9412';
  v_res uuid := '87bfa373-930f-53c7-a4a9-9db6c45f46f5';
  v_stay uuid := '495c69b9-31f8-50e5-b9a9-048681ef01d3';
  v_note uuid := 'd43cc42a-ed85-5956-886c-f6449a82319a';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 162, 186 and 194';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 5000, "s": "2025-03-24", "e": "2025-04-30", "rt": "monthly", "id": "bc62364f-4d2e-5384-bbfd-f0ab4fa66a4e", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 162, 186 and 194). Private Pay (Full); monthly rate 5,000.00. Never billed by the CRM."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1207.08, "s": "2025-05-01", "e": "2025-07-14", "rt": "monthly", "id": "ffb88fab-ace9-5f24-8870-f3b37334e708", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 162, 186 and 194). Private Pay (Resident''s Portion); monthly rate 1,207.08. Never billed by the CRM."}, {"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 9092.09, "s": "2025-05-22", "e": "2025-07-31", "rt": "monthly", "id": "ef92dc49-a946-5d3b-bda4-300583835ca5", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 162, 186 and 194). MasterCare Long-Term; monthly rate 9,092.09. Never billed by the CRM."}, {"pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 9302, "s": "2025-07-24", "e": "2025-07-31", "rt": "monthly", "id": "fe9d775d-0f84-586d-8c9b-9a877a9b2d69", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 162, 186 and 194). Kaiser; monthly rate 9,302.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "2171188", "num": "2171188-ES", "dt": "2025-03-25", "due": "2025-03-25", "ps": "2025-03-24", "pe": "2025-03-31", "tot": 2840.0, "paid": 2840.0, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2042", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 2171188 (id 2042), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,188)."}, {"lf": false, "leg": "2171223", "num": "2171223-ES", "dt": "2025-04-01", "due": "2025-04-10", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2209", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 2171223 (id 2209), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,223)."}, {"lf": true, "leg": "2171205", "num": "2171205-ES", "dt": "2025-04-21", "due": "2025-05-04", "ps": "2025-05-01", "pe": "2025-05-31", "tot": 1798.0, "paid": 1798.0, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2137", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 2171205 (id 2137), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,205)."}, {"lf": false, "leg": "100845(84)", "num": "100845(84)-ES", "dt": "2025-05-20", "due": "2025-06-02", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 1207.08, "paid": 1207.08, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2223", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(84) (id 2223), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(112)", "num": "100845(112)-ES", "dt": "2025-06-24", "due": "2025-07-07", "ps": "2025-07-01", "pe": "2025-07-14", "tot": 545.0, "paid": 0.72, "wo": 0.0, "cr": 544.28, "st": "paid", "qid": "2301", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(112) (id 2301), billed to Private Pay (Resident''s Portion). Paid $0.72 (apparent overpayment); the other $544.28 was cleared by QuickBooks credit memo 271 (04/24/2026), imported as a credit. The July portion itself was paid by Zelle into Vita Bella (Vita Bella sales receipt 6056, $545.00): intercompany item for the accountant. Paid in full in QuickBooks."}, {"lf": true, "leg": "100845(95)", "num": "100845(95)-ES", "dt": "2025-06-09", "due": "2025-06-22", "ps": "2025-05-22", "pe": "2025-05-31", "tot": 3033.2, "paid": 3033.2, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2273", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100845(95) (id 2273), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(94)", "num": "100845(94)-ES", "dt": "2025-06-09", "due": "2025-06-22", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 9092.09, "paid": 9092.09, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2272", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100845(94) (id 2272), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(114)", "num": "100845(114)-ES", "dt": "2025-06-27", "due": "2025-08-11", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 9092.09, "paid": 9092.09, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2331", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100845(114) (id 2331), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(162)", "num": "100845(162)-ES", "dt": "2025-07-24", "due": "2025-08-06", "ps": "2025-07-24", "pe": "2025-07-24", "tot": 9302.0, "paid": 9302.0, "wo": 0.0, "cr": 0.0, "st": "paid", "qid": "2551", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 100845(162) (id 2551), billed to Kaiser. QuickBooks states no service period; the invoice date is used. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "2171188-ES", "d": "Prorated 3/24-3/31, 2025 (8 days x $355.00)", "ct": "room_and_board", "q": 1, "u": 2840, "a": 2840, "ps": "2025-03-24", "pe": "2025-03-31"}, {"num": "2171223-ES", "d": "Monthly rate - Apr 2025", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "2171205-ES", "d": "Resident''s portion - May 2025", "ct": "room_and_board", "q": 1, "u": 1698, "a": 1698, "ps": "2025-05-01", "pe": "2025-05-31"}, {"num": "2171205-ES", "d": "Late fee (QB line \"Flat fee - Applied on May 19, 2025\")", "ct": "other", "q": 1, "u": 100, "a": 100, "ps": "2025-05-01", "pe": "2025-05-31"}, {"num": "100845(84)-ES", "d": "Resident''s portion - Jun 2025", "ct": "room_and_board", "q": 1, "u": 1207.08, "a": 1207.08, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100845(112)-ES", "d": "Resident''s portion - Jul 1-14, 2025 prorated", "ct": "room_and_board", "q": 1, "u": 545, "a": 545, "ps": "2025-07-01", "pe": "2025-07-14"}, {"num": "100845(95)-ES", "d": "Prorated May 22-31, 2025 (10 days x $293.32)", "ct": "room_and_board", "q": 1, "u": 2933.2, "a": 2933.2, "ps": "2025-05-22", "pe": "2025-05-31"}, {"num": "100845(95)-ES", "d": "Late fee (QB line \"Flat fee - Applied on Jun 23, 2025\")", "ct": "other", "q": 1, "u": 100, "a": 100, "ps": "2025-05-22", "pe": "2025-05-31"}, {"num": "100845(94)-ES", "d": "Shared Room - With Level of Care - Jun 2025", "ct": "room_and_board", "q": 1, "u": 9092.09, "a": 9092.09, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100845(114)-ES", "d": "Shared Room - With Level of Care - Jul 2025", "ct": "room_and_board", "q": 1, "u": 9092.09, "a": 9092.09, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100845(162)-ES", "d": "Kaiser - QB invoice of 07/24/2025 (no period stated)", "ct": "room_and_board", "q": 1, "u": 9302, "a": 9302, "ps": "2025-07-24", "pe": "2025-07-24"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2043", "num": "2171188-ES", "a": 2840, "d": "2025-03-26", "m": "check", "ref": "153", "n": "one QB payment of $7,840.00 split over two invoices"}, {"qb": "2043", "num": "2171223-ES", "a": 5000, "d": "2025-03-26", "m": "check", "ref": "153", "n": "one QB payment of $7,840.00 split over two invoices"}, {"qb": "2451", "num": "2171205-ES", "a": 1798, "d": "2025-07-08", "m": "check", "ref": "154", "n": "one QB payment of $3,005.80 split over three invoices"}, {"qb": "2451", "num": "100845(84)-ES", "a": 1207.08, "d": "2025-07-08", "m": "check", "ref": "154", "n": "one QB payment of $3,005.80 split over three invoices"}, {"qb": "2451", "num": "100845(112)-ES", "a": 0.72, "d": "2025-07-08", "m": "check", "ref": "154", "n": "one QB payment of $3,005.80 split over three invoices"}, {"qb": "2623", "num": "100845(95)-ES", "a": 3033.2, "d": "2025-07-25", "m": "other", "ref": "", "n": "method not stated in QuickBooks"}, {"qb": "2560", "num": "100845(94)-ES", "a": 9092.09, "d": "2025-07-25", "m": "ach", "ref": "", "n": "MasterCare paid by ACH (QuickBooks method \"ACH\")"}, {"qb": "3133", "num": "100845(114)-ES", "a": 9092.09, "d": "2025-11-24", "m": "ach", "ref": "", "n": "MasterCare paid by ACH (QuickBooks method \"ACH\")"}, {"qb": "2552", "num": "100845(162)-ES", "a": 9302, "d": "2025-07-24", "m": "ach", "ref": "", "n": "method ACH in QuickBooks"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='ez.|nz.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('a7d3d0f576f43fa8abfc2dd0b7e289ae','728847b21a417620f0523a63222ca1c7')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a','4c9964f7-ab4c-4dd0-be7d-dc6208a7d629','70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 4 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','71c5d3b9-dbe0-4558-933e-50aaeca8dcb0','7cab6557-29e6-4925-8565-04dc07ee9558')) <> 4 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status): the suffixed CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number. No exception: no B01/B02 row shares a QuickBooks number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Ez.', 'Nz.', '1901-01-01', 'ez.|nz.|1901-01-01', 'discharged', v_llc, '2025-03-24', '2025-07-31',
          'Former resident, created from the QuickBooks legacy import. admitted 03/24/2025 per QuickBooks; last billed for July 2025 (move-out date inferred).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-03-24', '2025-07-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, Sacramento Senior Living, home #25). admitted 03/24/2025 per QuickBooks; last billed for July 2025 (move-out date inferred).');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,x.cr,x.wo,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,cr numeric,st text,qid text,pk text,pa uuid,cu uuid,ln text) returning id,number)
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

QB customers 162 (private portion), 186 (MasterCare) and 194 (Kaiser): home #25; admitted 3/24/2025; private $5,000.00 a month (March prorated at $355.00 a day), then MasterCare from 05/22/2025 with a resident''s portion, and one Kaiser invoice (07/24/2025, $9,302.00, no period stated). March and April 2025 are on Private Pay (Full); from May the private portion is on the Resident''s Portion profile. The July private-portion invoice (prorated 07/01-07/14) was paid $0.72 and cleared by QuickBooks credit memo 271 (04/24/2026, $544.28), imported as a credit. The July private portion was in fact paid by Zelle into Vita Bella''s QuickBooks ($545.00, Vita Bella sales receipt 6056, 08/04/2025, memo "JULY 2025"): an intercompany item for the accountant; the $0.72 from check 154 is an apparent overpayment. MasterCare paid the full month of July. QuickBooks check 1208 (Purchase 3717, 01/15/2026, $118.00, memo "REFUND", account Refunds To Residents) refunded $118.00 to the resident; what it refunded is not stated (not imported; it is not an A/R item). The move-out date and the MasterCare program (Long-Term) are inferred. A voided $0.00 credit memo is not imported.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,cr,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,credits_applied,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_cr', (select coalesce(sum(credits_applied),0) from accounting_invoice where resident_id=v_res),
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
  if (v_out->>'inv_count')::int <> 9 or (v_out->>'inv_total')::numeric <> 41909.46 or (v_out->>'pay_total')::numeric <> 41365.18
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_cr')::numeric <> 544.28 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 2 or (v_out->>'line_total')::numeric <> 41909.46 or (v_out->>'line_count')::int <> 11 or (v_out->>'pay_count')::int <> 9
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 4
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Ez.Nz. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Ez.Nz. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
