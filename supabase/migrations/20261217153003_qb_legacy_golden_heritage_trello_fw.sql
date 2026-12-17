-- QuickBooks legacy import, Golden Heritage Senior Care (CRM LLC-0003, home #9): former resident F.W., in QuickBooks and on the
-- Trello board but not in the CRM. Batch QB-LEGACY-2026-12-LLC0003-TRELLO-B01.
--   New INACTIVE legacy resident (placeholder initials; real name and QuickBooks notes are filled afterwards by one exact-id
--   update). Stay history only: no assignment, no bed, profile ended. 2 invoices 7,499.90, 1 QuickBooks payment (2 rows) 7,499.90.
--   Re-stamp the version to a real current UTC timestamp later than the live ledger max right before merge (CLAUDE.md 0A rule 3).

do $imp$
declare
  v_dry boolean := false;
  v_llc text := 'LLC-0003';
  v_res uuid := '3b68e2c5-419f-4b6d-bfe1-ef48af270a0e';
  v_note uuid := '1eb19af8-0256-4078-b0d3-8dd4354f7a16';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Golden Heritage QB customer 138';
  j_inv jsonb := '[{"llc": "LLC-0003", "fac": "4f7a2623-9014-45c4-b5d0-11dab8ad4d23", "batch": "QB-LEGACY-2026-12-LLC0003-TRELLO-B01", "leg": "391447", "dt": "2025-09-30", "due": "2025-11-14", "ps": "2025-09-09", "pe": "2025-09-30", "tot": 4459.4, "qid": "2620", "terms": "net_45", "bp": "ac555fb2-fb0c-42b8-9157-0f09bc0826da", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "num": "391447-FW", "wo": 0, "paid": 4459.4, "st": "paid", "ln": "QB invoice 391447 (id 2620). Paid in full in QuickBooks."}, {"llc": "LLC-0003", "fac": "4f7a2623-9014-45c4-b5d0-11dab8ad4d23", "batch": "QB-LEGACY-2026-12-LLC0003-TRELLO-B01", "leg": "391469", "dt": "2025-10-16", "due": "2025-11-30", "ps": "2025-10-01", "pe": "2025-10-15", "tot": 3040.5, "qid": "3533", "terms": "net_45", "bp": "ac555fb2-fb0c-42b8-9157-0f09bc0826da", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "num": "391469-FW", "wo": 0, "paid": 3040.5, "st": "paid", "ln": "QB invoice 391469 (id 3533). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"leg": "391447", "d": "MasterCare Recuperative - 22 days x 202.70 - 09/09/2025 - 09/30/2025 (QB: Pro-rated billing for 09/09/2025-09/30/2025)", "ct": "room_and_board", "q": 22, "u": 202.7, "a": 4459.4, "ps": "2025-09-09", "pe": "2025-09-30"}, {"leg": "391469", "d": "MasterCare Recuperative - 15 days x 202.70 - 10/01/2025 - 10/15/2025 (QB: Billing for 10/01/25-10/15/25)", "ct": "room_and_board", "q": 15, "u": 202.7, "a": 3040.5, "ps": "2025-10-01", "pe": "2025-10-15"}]'::jsonb;
  j_pay jsonb := '[{"llc": "LLC-0003", "fac": "4f7a2623-9014-45c4-b5d0-11dab8ad4d23", "batch": "QB-LEGACY-2026-12-LLC0003-TRELLO-B01", "qb": "3937", "leg": "391447", "a": 4459.4, "d": "2026-01-07", "m": "other", "ref": "", "n": "QB payment 3937 (total 7,499.90, 2026-01-07): MasterCare payment per QuickBooks, deposited 01/07/2026 per the QuickBooks memo; QuickBooks records no payment method. Split 4,459.40 to QB invoice 391447", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a"}, {"llc": "LLC-0003", "fac": "4f7a2623-9014-45c4-b5d0-11dab8ad4d23", "batch": "QB-LEGACY-2026-12-LLC0003-TRELLO-B01", "qb": "3937", "leg": "391469", "a": 3040.5, "d": "2026-01-07", "m": "other", "ref": "", "n": "QB payment 3937 (total 7,499.90, 2026-01-07): MasterCare payment per QuickBooks, deposited 01/07/2026 per the QuickBooks memo; QuickBooks records no payment method. Split 3,040.50 to QB invoice 391469", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
  j_prof jsonb := '[{"bp": "ac555fb2-fb0c-42b8-9157-0f09bc0826da", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "payer_name": "MasterCare Recuperative", "payer_type": "mastercare_recuperative", "billing_type": "recuperative", "rate_type": "daily", "rate": 202.7, "terms_profile": "net_45", "start": "2025-09-09", "end": "2025-10-25", "note": "Historical profile from QuickBooks legacy import (Golden Heritage Senior Care, QB customer 138). Billed 202.70/day, terms Net 45 per QuickBooks (the QuickBooks notes say 202.07/day). Never billed by the CRM. 10/16/2025 - 10/25/2025 was never billed in QuickBooks."}]'::jsonb;
  j_stay jsonb := '[{"id": "3bc24505-bb1c-41c0-bc5b-d7a0c76cef33", "n": 1, "din": "2025-09-09", "dout": "2025-10-25", "why": "discharged", "fac": "4f7a2623-9014-45c4-b5d0-11dab8ad4d23", "llc": "LLC-0003", "note": "Created 2026-12-17 from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003). Home #9 per the QuickBooks customer notes (shared room). MasterCare Recuperative from 09/09/2025; moved out 10/25/2025 per the QuickBooks notes. QuickBooks billed through 10/15/2025 only."}]'::jsonb;
  j_hold_inv jsonb := '[]'::jsonb;
  j_hold_pay jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='f.|w.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('184ce1c6fd07646886f50851270fd90f')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num, x.llc from jsonb_to_recordset(j_inv) x(leg text, num text, llc text) union select h.leg, h.num, h.llc from jsonb_to_recordset(j_hold_inv) h(leg text, num text, llc text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=x.llc and (replace(a.number,',','') = x.leg or replace(a.legacy_qb_invoice_number,',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select x.qb, x.llc from jsonb_to_recordset(j_pay) x(qb text, llc text) union select h.qb, h.llc from jsonb_to_recordset(j_hold_pay) h(qb text, llc text)) x where a.llc_id=x.llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction p, jsonb_to_recordset(j_pni) x(id uuid) where p.id=x.id) then raise exception 'ABORT pni id exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'F.', 'W.', '1901-01-01', 'f.|w.|1901-01-01', 'discharged', v_llc, '2025-09-09', '2025-10-25',
          'Former resident, created from the QuickBooks legacy import. Move-in 09/09/2025 and move-out 10/25/2025 from the QuickBooks customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    select x.id, v_res, x.n, x.din, x.dout, x.why, x.fac, x.llc, 'in_house', false, x.note
    from jsonb_to_recordset(j_stay) x(id uuid, n int, din date, dout date, why text, fac uuid, llc text, note text);
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.bp, v_res, x.pa, x.payer_name, x.payer_type, x.billing_type, x.rate_type, x.rate, x.terms_profile, x.start, x."end", 'ended', false, false, true, now(), x.note
    from jsonb_to_recordset(j_prof) x(bp uuid, pa uuid, payer_name text, payer_type text, billing_type text, rate_type text, rate numeric, terms_profile text, start date, "end" date, note text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select x.llc,x.fac,x.cu,v_res,x.bp,x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,x.wo,x.st,'standard','not_sent',x.terms,false,v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',x.batch
    from jsonb_to_recordset(j_inv) x(leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,wo numeric,st text,qid text,terms text,bp uuid,pa uuid,cu uuid,llc text,fac uuid,batch text,ln text) returning id,legacy_qb_invoice_number)
  select jsonb_object_agg(legacy_qb_invoice_number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.leg)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(leg text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select x.llc,x.fac,(v_iv->>x.leg)::uuid,x.cu,v_res,x.pa,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||' | '||x.n,true,now(),x.qb,'quickbooks',x.batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,leg text,a numeric,d date,m text,ref text,n text,pa uuid,cu uuid,llc text,fac uuid,batch text);
  insert into pni_transaction (id,resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,notes,reimbursable,payment_method)
    select x.id,v_res,x.llc,x.t,x.a,x.d,x.descr,x.src,x.ref,x.n,true,x.pm
    from jsonb_to_recordset(j_pni) x(id uuid,t text,a numeric,d date,descr text,src text,ref text,n text,llc text,pm text);
  insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role)
  values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/17/2026)'||chr(10)||chr(10)||'(QuickBooks notes are added by a follow-up update.)',v_llc,false,'app_manager');

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select jsonb_agg(jsonb_build_array(stay_number,llc_id,facility_id,move_in_date,discharge_date) order by stay_number) from resident_stay where resident_id=v_res),
    'stay_count', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date) from billing_profile where resident_id=v_res),
    'inv[n,llc,date,period,total,paid,wo,bal,status]', (select jsonb_agg(jsonb_build_array(number,llc_id,date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res),
    'inv_by_batch', (select jsonb_object_agg(import_batch_id,n) from (select import_batch_id,count(*) n from accounting_invoice where resident_id=v_res group by 1) q),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_writeoffs', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and b.payer_alias_id<>i.payer_alias_id),
    'inv_fac_llc_mismatch', (select count(*) from accounting_invoice i join facility f on f.id=i.facility_id where i.resident_id=v_res and f.llc_id<>i.llc_id),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.payer_alias_id<>i.payer_alias_id),
    'pay_llc_mismatch', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and (p.llc_id<>i.llc_id or p.facility_id is distinct from i.facility_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'late_fee_flags', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'pay[qb,inv,amt,date,method]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase'),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 7499.90 or (v_out->>'pay_total')::numeric <> 7499.90
     or (v_out->>'inv_writeoffs')::numeric <> 0.00
     or (v_out->>'line_total')::numeric <> 7499.90 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'inv_fac_llc_mismatch')::int <> 0 or (v_out->>'pay_llc_mismatch')::int <> 0 or (v_out->>'late_fee_flags')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.00 or (v_out->>'pni_purchases')::numeric <> 0.00
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stay_count')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'resident'->>'llc') <> v_llc
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import F.W. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import F.W. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
