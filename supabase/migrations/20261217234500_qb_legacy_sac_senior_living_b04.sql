-- QuickBooks legacy import, Sacramento Senior Living (CRM LLC-0010, homes #25 and #7). Batch QB-LEGACY-2026-12-LLC0010-P3-B04.
-- Six former MasterCare Recuperative residents who are in QuickBooks but not in the CRM: each is a new INACTIVE legacy resident
-- (placeholder initials; real names are filled afterwards by one exact-id update, so they never appear in this public repository;
-- 1901-01-01 stands in for the date of birth), stay history #1 at the home QuickBooks names (home #25 inferred for two people),
-- one ended MasterCare Recuperative profile (daily rate, billing_active false, recurring off), one internal note with the
-- QuickBooks customer notes, and the QuickBooks invoices and payments:
--   Fw.Dw.: 3 invoices $6,062.10 (3 lines), 4 payment rows $6,062.10, 1 profile, home #25, open balance $0.00.
--   Gw.Nw.: 2 invoices $3,031.05 (2 lines), 2 payment rows $3,031.05, 1 profile, home #25, open balance $0.00.
--   Dw.Aw.: 2 invoices $4,054.00 (2 lines), 2 payment rows $4,054.00, 1 profile, home #7, open balance $0.00.
--   Rk.Tn.: 5 invoices $18,397.82 (6 lines), 5 payment rows $18,397.82, 1 profile, home #25, open balance $0.00.
--   Rf.Tp.: 3 invoices $9,932.30 (3 lines), 3 payment rows $9,932.30, 1 profile, home #25, open balance $0.00.
--   Tw.Vw.: 2 invoices $11,717.99 (5 lines), 2 payment rows $11,717.99, 1 profile, home #25, open balance $0.00.
-- Payers: existing ones only (MasterCare Recuperative); no payer is created.
-- Left out: voided $0.00 invoices. One QuickBooks Kaiser customer is not in this batch at all (identity question pending).
-- Due dates are QuickBooks's own due dates. Two invoices keep QuickBooks's $100.00 "late fee" line ('other', late_fee_applied).
-- Invoice guard: aborts on the full CRM number, or the bare QuickBooks number (as a number, number prefix or legacy number), in ANY
-- LLC and ANY status; no exception (no B01/B02/B03 row shares a QuickBooks number with this batch).
-- Apply batches B01, B02 and B03 before this batch.
-- Nothing here bills, schedules or emails. No assignment, bed or occupancy row. Each block is guarded and all-or-nothing:
-- any existing id, name fingerprint, invoice number or QuickBooks payment id, a missing payer, or any post-check mismatch,
-- rolls that block back with a WARNING (never fails the deploy; re-running writes nothing). Proof: local Postgres 16
-- (b04/migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B04';
  v_llc text := 'LLC-0010';
  v_fac uuid := '73b2db90-3961-4e3e-9df7-3289eb0c9412';
  v_res uuid := '345d773e-d5b2-55a9-b47d-457a5325fd62';
  v_stay uuid := '3057d071-2d39-59ee-a777-7b835c2f0ecc';
  v_note uuid := 'b9c76004-4b78-5c62-900a-f5f673c7e436';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 155';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-02-09", "e": "2025-03-10", "rt": "daily", "id": "8ffcff9f-970e-518d-9ad2-2cc663ea4a7a", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 155). MasterCare Recuperative; daily rate 202.07, 2025-02-09 to 2025-03-10. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "2171142", "num": "2171142-FDG", "dt": "2025-02-15", "due": "2025-03-02", "ps": "2025-02-09", "pe": "2025-02-15", "tot": 1414.49, "paid": 1414.49, "wo": 0.0, "st": "paid", "qid": "1877", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 2171142 (id 1877), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,142)."}, {"lf": false, "leg": "2171163", "num": "2171163-FDG", "dt": "2025-02-28", "due": "2025-03-15", "ps": "2025-02-16", "pe": "2025-02-28", "tot": 2626.91, "paid": 2626.91, "wo": 0.0, "st": "paid", "qid": "1929", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 2171163 (id 1929), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,163)."}, {"lf": false, "leg": "2171171", "num": "2171171-FDG", "dt": "2025-03-15", "due": "2025-03-30", "ps": "2025-03-01", "pe": "2025-03-10", "tot": 2020.7, "paid": 2020.7, "wo": 0.0, "st": "paid", "qid": "2007", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 2171171 (id 2007), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,171)."}]'::jsonb;
  j_line jsonb := '[{"num": "2171142-FDG", "d": "Board & Care Services - Feb 9-15, 2025 (7 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 1414.49, "a": 1414.49, "ps": "2025-02-09", "pe": "2025-02-15"}, {"num": "2171163-FDG", "d": "Board & Care Services - Feb 16-28, 2025 (13 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 2626.91, "a": 2626.91, "ps": "2025-02-16", "pe": "2025-02-28"}, {"num": "2171171-FDG", "d": "Board & Care Services - Mar 1-10, 2025 (QB \"Final Billing\") (10 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 2020.7, "a": 2020.7, "ps": "2025-03-01", "pe": "2025-03-10"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2436", "num": "2171142-FDG", "a": 1414.49, "d": "2025-06-16", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks); one QB payment of $2,929.98 split over two invoices"}, {"qb": "2436", "num": "2171163-FDG", "a": 1515.49, "d": "2025-06-16", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks); one QB payment of $2,929.98 split over two invoices"}, {"qb": "3143", "num": "2171163-FDG", "a": 1111.42, "d": "2025-11-24", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks)"}, {"qb": "3144", "num": "2171171-FDG", "a": 2020.7, "d": "2025-11-24", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks)"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='fw.|dw.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('edbbff7b7e29ea40adaaf659c2774071')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number. No exception: no B01/B02/B03 row shares a QB number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))
) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Fw.', 'Dw.', '1901-01-01', 'fw.|dw.|1901-01-01', 'discharged', v_llc, '2025-02-09', '2025-03-10',
          'Former resident, created from the QuickBooks legacy import. admitted 02/09/2025 per the QB customer notes; last billed through 03/10/2025 ("Final Billing").', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-02-09', '2025-03-10', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, Sacramento Senior Living, home #25). admitted 02/09/2025 per the QB customer notes; last billed through 03/10/2025 ("Final Billing").');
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
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 155 (MC Recup): date of admission 02/09/25; MasterCare Recuperative, daily $202.07; billed on the 15th and 30th. The home is not stated in QuickBooks; home #25 is inferred. Three invoices (02/09 to 03/10/2025, the last marked "Final Billing"), all paid by MasterCare ACH (QB payments 2436, 3143 and 3144).',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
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
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 6062.1 or (v_out->>'pay_total')::numeric <> 6062.1
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 6062.1 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Fw.Dw. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Fw.Dw. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B04';
  v_llc text := 'LLC-0010';
  v_fac uuid := '73b2db90-3961-4e3e-9df7-3289eb0c9412';
  v_res uuid := '94c3e611-c91b-5760-8f55-0433d5e6c269';
  v_stay uuid := '6e72902b-b398-5ffd-b609-219345a434b8';
  v_note uuid := '4f7698b4-390f-5f16-80c2-20e88bd8b6ce';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 158';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-03-05", "e": "2025-03-19", "rt": "daily", "id": "16270198-52b2-56c0-b4cb-d9e712950b49", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 158). MasterCare Recuperative; daily rate 202.07, 2025-03-05 to 2025-03-19. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "2171167", "num": "2171167-GNV", "dt": "2025-03-15", "due": "2025-03-30", "ps": "2025-03-05", "pe": "2025-03-15", "tot": 2222.77, "paid": 2222.77, "wo": 0.0, "st": "paid", "qid": "1961", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 2171167 (id 1961), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,167)."}, {"lf": false, "leg": "2171173", "num": "2171173-GNV", "dt": "2025-03-30", "due": "2025-04-14", "ps": "2025-03-16", "pe": "2025-03-19", "tot": 808.28, "paid": 808.28, "wo": 0.0, "st": "paid", "qid": "2009", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 2171173 (id 2009), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,173)."}]'::jsonb;
  j_line jsonb := '[{"num": "2171167-GNV", "d": "Board & Care Services - Mar 5-15, 2025 (11 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 2222.77, "a": 2222.77, "ps": "2025-03-05", "pe": "2025-03-15"}, {"num": "2171173-GNV", "d": "Board & Care Services - Mar 16-19, 2025 (4 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 808.28, "a": 808.28, "ps": "2025-03-16", "pe": "2025-03-19"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2326", "num": "2171167-GNV", "a": 2222.77, "d": "2025-06-24", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks)"}, {"qb": "2327", "num": "2171173-GNV", "a": 808.28, "d": "2025-06-24", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks)"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='gw.|nw.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('2a61a4205079278ad534b1d05e305e0e','57fee51f1213d4273c2822e0a70c34a7')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number. No exception: no B01/B02/B03 row shares a QB number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))
) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Gw.', 'Nw.', '1901-01-01', 'gw.|nw.|1901-01-01', 'discharged', v_llc, '2025-03-05', '2025-03-19',
          'Former resident, created from the QuickBooks legacy import. admitted 03/05/2025 and moved 03/19/2025 per the QB customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-03-05', '2025-03-19', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, Sacramento Senior Living, home #25). admitted 03/05/2025 and moved 03/19/2025 per the QB customer notes.');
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
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 158 (MC Recup): 6825 Bender Ct (home #25); date of admission 03/05/2025; moved 3/19/2025; private room; daily $202.07. Two invoices paid by MasterCare ACH on 06/24/2025 (QB payments 2326 and 2327; each payment matched to the invoice of the same amount). Two voided $0.00 invoices (2171192, 2171193) are not imported.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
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
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 3031.05 or (v_out->>'pay_total')::numeric <> 3031.05
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 3031.05 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Gw.Nw. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Gw.Nw. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B04';
  v_llc text := 'LLC-0010';
  v_fac uuid := '479f5fa0-b084-4488-9a04-75c1a29e30af';
  v_res uuid := 'd9beda1d-db75-5f81-b8bd-0ff66c01d2b1';
  v_stay uuid := '79811fb8-0224-550f-89ad-4069aa086819';
  v_note uuid := 'c8a58837-264c-5e6b-9e6f-f13914977005';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 229';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2025-12-12", "e": "2025-12-31", "rt": "daily", "id": "ce53adb0-a9fb-5d44-8c3b-b590969bf0d3", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 229). MasterCare Recuperative; daily rate 202.70, 2025-12-12 to 2025-12-31. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100845(282)", "num": "100845(282)-DAR", "dt": "2025-12-16", "due": "2026-01-30", "ps": "2025-12-12", "pe": "2025-12-15", "tot": 810.8, "paid": 810.8, "wo": 0.0, "st": "paid", "qid": "3186", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100845(282) (id 3186), billed to MasterCare Recuperative. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(314)", "num": "100845(314)-DAR", "dt": "2026-01-02", "due": "2026-02-16", "ps": "2025-12-16", "pe": "2025-12-31", "tot": 3243.2, "paid": 3243.2, "wo": 0.0, "st": "paid", "qid": "3242", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100845(314) (id 3242), billed to MasterCare Recuperative. Period 12/16-12/31 inferred from the 16 days billed. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100845(282)-DAR", "d": "Board & Care Services - Dec 12-15, 2025 (4 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 810.8, "a": 810.8, "ps": "2025-12-12", "pe": "2025-12-15"}, {"num": "100845(314)-DAR", "d": "Board & Care Services - Dec 16-31, 2025 (QB memo \"12/15/2025-12/31/2025\") (16 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3243.2, "a": 3243.2, "ps": "2025-12-16", "pe": "2025-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3671", "num": "100845(282)-DAR", "a": 810.8, "d": "2026-03-31", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks); QB memo \"Master Care paid ACH\"; one QB payment of $4,054.00 split over two invoices"}, {"qb": "3671", "num": "100845(314)-DAR", "a": 3243.2, "d": "2026-03-31", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks); QB memo \"Master Care paid ACH\"; one QB payment of $4,054.00 split over two invoices"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='dw.|aw.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('ffc5d79e046a8d2f68b3f142bf12a1ed','09166fafe995f49030245e172597c006')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number. No exception: no B01/B02/B03 row shares a QB number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))
) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Dw.', 'Aw.', '1901-01-01', 'dw.|aw.|1901-01-01', 'discharged', v_llc, '2025-12-12', '2025-12-31',
          'Former resident, created from the QuickBooks legacy import. moved in 12/12/2025 per the QB customer notes; last billed through 12/31/2025 (move-out date inferred).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-12-12', '2025-12-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, Sacramento Senior Living III, home #7). moved in 12/12/2025 per the QB customer notes; last billed through 12/31/2025 (move-out date inferred).');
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
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 229 (MC Recup): 8901 Sonoma Valley Way (home #7); move-in date 12/12/2025; MasterCare Recuperative $202.70 daily. Two invoices (12/12 to 12/31/2025) paid by one MasterCare ACH payment on 03/31/2026 (QB payment 3671, $4,054.00). The second invoice memo says "12/15/2025-12/31/2025" but bills 16 days ($3,243.20), so its period is 12/16 to 12/31. The move-out date is inferred from the last invoice.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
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
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 4054.0 or (v_out->>'pay_total')::numeric <> 4054.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 4054.0 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Dw.Aw. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Dw.Aw. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B04';
  v_llc text := 'LLC-0010';
  v_fac uuid := '73b2db90-3961-4e3e-9df7-3289eb0c9412';
  v_res uuid := '05a75959-1039-51bb-bd5f-f739fdd55fbd';
  v_stay uuid := '5b501e61-89fb-5ff2-82f5-bc2fe0a371d4';
  v_note uuid := 'eb367211-0513-5e3b-a619-3d2bbdc144f2';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 175';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-04-16", "e": "2025-07-15", "rt": "daily", "id": "80e1ed65-47ba-5cc8-9f29-44fbc3f6e9be", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 175). MasterCare Recuperative; daily rate 202.07, 2025-04-16 to 2025-07-15. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "2171220", "num": "2171220-RTK", "dt": "2025-05-14", "due": "2025-05-29", "ps": "2025-04-16", "pe": "2025-04-30", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "2201", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 2171220 (id 2201), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,220)."}, {"lf": false, "leg": "2171221", "num": "2171221-RTK", "dt": "2025-05-14", "due": "2025-05-27", "ps": "2025-05-01", "pe": "2025-05-15", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "2202", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 2171221 (id 2202), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,221)."}, {"lf": false, "leg": "100845(93)", "num": "100845(93)-RTK", "dt": "2025-05-28", "due": "2025-06-10", "ps": "2025-05-16", "pe": "2025-05-31", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "2245", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100845(93) (id 2245), billed to MasterCare Recuperative. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(102)", "num": "100845(102)-RTK", "dt": "2025-06-16", "due": "2025-07-10", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 6062.1, "paid": 6062.1, "wo": 0.0, "st": "paid", "qid": "2287", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100845(102) (id 2287), billed to MasterCare Recuperative. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(137)", "num": "100845(137)-RTK", "dt": "2025-07-31", "due": "2025-09-14", "ps": "2025-07-01", "pe": "2025-07-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "2471", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100845(137) (id 2471), billed to MasterCare Recuperative. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "2171220-RTK", "d": "Board & Care Services - Apr 16-30, 2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-04-16", "pe": "2025-04-30"}, {"num": "2171221-RTK", "d": "Board & Care Services - May 1-15, 2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-05-01", "pe": "2025-05-15"}, {"num": "100845(93)-RTK", "d": "Board & Care Services - May 16-31, 2025 (16 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-05-16", "pe": "2025-05-31"}, {"num": "100845(102)-RTK", "d": "Board & Care Services - Jun 1-15, 2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100845(102)-RTK", "d": "Board & Care Services - Jun 16-30, 2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100845(137)-RTK", "d": "Board & Care Services - Jul 1-15, 2025 (QB \"Final Billing ... recup expires\") (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-07-01", "pe": "2025-07-15"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2328", "num": "2171220-RTK", "a": 3031.05, "d": "2025-06-24", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks); matched to the invoice of the same amount"}, {"qb": "2329", "num": "2171221-RTK", "a": 3031.05, "d": "2025-06-24", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks); matched to the invoice of the same amount"}, {"qb": "2330", "num": "100845(93)-RTK", "a": 3233.12, "d": "2025-06-24", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks)"}, {"qb": "2657", "num": "100845(102)-RTK", "a": 6062.1, "d": "2025-08-13", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks)"}, {"qb": "3818", "num": "100845(137)-RTK", "a": 3040.5, "d": "2026-05-22", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks)"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='rk.|tn.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('a0412f094056aa9cd44c38b045ace26b','3cc400cb26c9dfb7754a22d79c555ff1','14c8a52aad76d7880634b91c7ab6a471')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number. No exception: no B01/B02/B03 row shares a QB number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))
) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Rk.', 'Tn.', '1901-01-01', 'rk.|tn.|1901-01-01', 'discharged', v_llc, '2025-04-16', '2025-12-26',
          'Former resident, created from the QuickBooks legacy import. admitted 04/16/2025 per the QB customer notes; QB notes say the bed was released 12/26/2025; last billed through 07/15/2025 (recuperative authorization expired).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-04-16', '2025-12-26', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, Sacramento Senior Living, home #25). admitted 04/16/2025 per the QB customer notes; QB notes say the bed was released 12/26/2025; last billed through 07/15/2025 (recuperative authorization expired).');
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
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 175 (MC Recup): 6825 Bender Court (home #25); date of admission 4/16/25; bed was released 12/26/2025; QB notes say "Was told we cant Bill Mc Aug." QuickBooks billed $202.07 daily on the four April to June invoices and $202.70 daily on the July 1-15 invoice; the profile carries $202.07. Imported: five invoices 04/16 to 07/15/2025 (the last marked "Final Billing ... recup expires"), all paid by MasterCare ACH. Not imported: five voided $0.00 invoices (August; and July 16 to October 14 re-authorization invoices). No invoice in QuickBooks covers 07/16/2025 to 12/26/2025.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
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
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 18397.82 or (v_out->>'pay_total')::numeric <> 18397.82
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 18397.82 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 5}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Rk.Tn. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Rk.Tn. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B04';
  v_llc text := 'LLC-0010';
  v_fac uuid := '73b2db90-3961-4e3e-9df7-3289eb0c9412';
  v_res uuid := '8a783268-82e3-5da0-93a4-a08d89d47e3e';
  v_stay uuid := '5cb64ac6-fb8b-5fb0-a8cd-578fb56f20c9';
  v_note uuid := 'f194f0df-59d1-52b1-b491-31a681167019';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 201';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2025-08-28", "e": "2025-10-15", "rt": "daily", "id": "9e880218-bf45-50ba-a755-ca49fc4e7930", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 201). MasterCare Recuperative; daily rate 202.70, 2025-08-28 to 2025-10-15. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100845(209)", "num": "100845(209)-RTH", "dt": "2025-08-31", "due": "2025-10-30", "ps": "2025-08-28", "pe": "2025-08-31", "tot": 810.8, "paid": 810.8, "wo": 0.0, "st": "paid", "qid": "2783", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100845(209) (id 2783), billed to MasterCare Recuperative. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(210)", "num": "100845(210)-RTH", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 6081.0, "paid": 6081.0, "wo": 0.0, "st": "paid", "qid": "2784", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100845(210) (id 2784), billed to MasterCare Recuperative. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(227)", "num": "100845(227)-RTH", "dt": "2025-10-16", "due": "2025-12-15", "ps": "2025-10-01", "pe": "2025-10-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "2859", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100845(227) (id 2859), billed to MasterCare Recuperative. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100845(209)-RTH", "d": "Board & Care Services - Aug 28-31, 2025 (4 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 810.8, "a": 810.8, "ps": "2025-08-28", "pe": "2025-08-31"}, {"num": "100845(210)-RTH", "d": "Board & Care Services - Sep 1-30, 2025 (30 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 6081.0, "a": 6081.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "100845(227)-RTH", "d": "Board & Care Services - Oct 1-15, 2025 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-10-01", "pe": "2025-10-15"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3813", "num": "100845(209)-RTH", "a": 810.8, "d": "2026-05-22", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks)"}, {"qb": "3815", "num": "100845(210)-RTH", "a": 6081.0, "d": "2026-05-22", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks)"}, {"qb": "3672", "num": "100845(227)-RTH", "a": 3040.5, "d": "2026-03-31", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks); QB memo \"Master Care paid ACH\""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='rf.|tp.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('76ddcb6e4767e4e88ba2f3fbac6ac927','104f3e753e6c88548f56d59f8184da32','2755737955a912dea252f709aa29476f')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number. No exception: no B01/B02/B03 row shares a QB number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))
) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Rf.', 'Tp.', '1901-01-01', 'rf.|tp.|1901-01-01', 'discharged', v_llc, '2025-08-25', '2025-10-15',
          'Former resident, created from the QuickBooks legacy import. admitted 08/25/2025 per the QB customer notes; last billed through 10/15/2025 (move-out date inferred).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-08-25', '2025-10-15', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, Sacramento Senior Living, home #25). admitted 08/25/2025 per the QB customer notes; last billed through 10/15/2025 (move-out date inferred).');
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
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 201 (MC Recup): 6825 Bender Court (home #25); date of admission 08/25/2025; authorization expires Nov. 26 2025; QB notes say a private party is to be billed $1,085.40 when the 90 days are up (name and phone left out here). Three invoices 08/28 to 10/15/2025, all paid by MasterCare ACH (QB payments 3672, 3813, 3815). The move-out date is inferred from the last invoice; no invoice covers 10/16 to 11/26/2025 or any private portion.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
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
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 9932.3 or (v_out->>'pay_total')::numeric <> 9932.3
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 9932.3 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Rf.Tp. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Rf.Tp. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B04';
  v_llc text := 'LLC-0010';
  v_fac uuid := '73b2db90-3961-4e3e-9df7-3289eb0c9412';
  v_res uuid := 'd1eb0366-2ffa-55cc-828a-cb58cf00b918';
  v_stay uuid := '36c398d1-ab40-51b4-8b39-ecf3e419f234';
  v_note uuid := 'e70674ce-6ff1-50aa-ace9-d0d09cb77a12';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 188';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-06-04", "e": "2025-07-31", "rt": "daily", "id": "ae44d6e8-0477-5ce2-986f-dc1ba442b9b3", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 188). MasterCare Recuperative; daily rate 202.07, 2025-06-04 to 2025-07-31. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": true, "leg": "100845(113)", "num": "100845(113)-TVN", "dt": "2025-06-24", "due": "2025-07-07", "ps": "2025-06-04", "pe": "2025-06-30", "tot": 5353.82, "paid": 5353.82, "wo": 0.0, "st": "paid", "qid": "2325", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100845(113) (id 2325), billed to MasterCare Recuperative. Paid in full in QuickBooks."}, {"lf": true, "leg": "100845(139)", "num": "100845(139)-TVN", "dt": "2025-07-10", "due": "2025-08-24", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 6364.17, "paid": 6364.17, "wo": 0.0, "st": "paid", "qid": "2473", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100845(139) (id 2473), billed to MasterCare Recuperative. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100845(113)-TVN", "d": "Board & Care Services - Jun 4-15, 2025 (11 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 2222.77, "a": 2222.77, "ps": "2025-06-04", "pe": "2025-06-30"}, {"num": "100845(113)-TVN", "d": "Board & Care Services - Jun 16-30, 2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-04", "pe": "2025-06-30"}, {"num": "100845(113)-TVN", "d": "Late fee (QB line \"late fee\")", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2025-06-04", "pe": "2025-06-30"}, {"num": "100845(139)-TVN", "d": "Board & Care Services - Jul 1-31, 2025 (31 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 6264.17, "a": 6264.17, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100845(139)-TVN", "d": "Late fee (QB line \"late fee\")", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2025-07-01", "pe": "2025-07-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2656", "num": "100845(113)-TVN", "a": 5353.82, "d": "2025-08-12", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks)"}, {"qb": "3134", "num": "100845(139)-TVN", "a": 6364.17, "d": "2025-11-24", "m": "ach", "ref": "", "n": "ACH deposit to the operating account (QuickBooks payment method \"ACH\"; no check or reference number in QuickBooks)"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='tw.|vw.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('d2ec511fb1ef8e2abe521a21c3a991db','8ca19f90d661726f3d9982944fab5f8e','bfd3a79c09444b3759bdfc07b39da0f5')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number. No exception: no B01/B02/B03 row shares a QB number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))
) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Tw.', 'Vw.', '1901-01-01', 'tw.|vw.|1901-01-01', 'discharged', v_llc, '2025-06-04', '2025-07-31',
          'Former resident, created from the QuickBooks legacy import. billing authorization 06/04/2025 per the QB customer notes; last billed through 07/31/2025 (move-out date inferred).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-06-04', '2025-07-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, Sacramento Senior Living, home #25). billing authorization 06/04/2025 per the QB customer notes; last billed through 07/31/2025 (move-out date inferred).');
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
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)

QB customer 188 (MC Recup): billing authorization 6/4/25; daily $202.07. The home is not stated in QuickBooks; home #25 is inferred. Two invoices (06/04 to 07/31/2025), each with a $100.00 "late fee" line, both paid in full by MasterCare ACH (QB payments 2656 and 3134). The move-out date is inferred from the last invoice.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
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
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 11717.99 or (v_out->>'pay_total')::numeric <> 11717.99
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 2 or (v_out->>'line_total')::numeric <> 11717.99 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Tw.Vw. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Tw.Vw. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
