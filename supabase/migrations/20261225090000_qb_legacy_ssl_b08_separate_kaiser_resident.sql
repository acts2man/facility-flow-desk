-- File version 20261225090000 is a placeholder; re-stamp from the live ledger max at merge time.
-- QuickBooks legacy import, Sacramento Senior Living (CRM LLC-0010, home #25 inferred). Batch QB-LEGACY-2026-12-LLC0010-P3-B08.
-- One former Kaiser resident who is in QuickBooks (customer 145) but not in the CRM, created as a SEPARATE person per leadership decision
-- 2026-12-23: a new INACTIVE legacy resident (placeholder initials; the real name is filled afterwards by one exact-id update, so it never
-- appears in this public repository; 1901-01-01 stands in for the date of birth), stay history #1 (not current), one ended Kaiser profile
-- (monthly, billing_active false, recurring off), one internal note with the QuickBooks customer notes, and the QuickBooks invoices and payments:
--   Hv.Ps.: 3 invoices $12,000.00 (3 lines), 3 payment rows $12,000.00, 1 profile, home #25, open balance $0.00.
-- Payer: existing Kaiser alias only; no payer is created.
-- HELD, not imported (accountant question): invoices 2171096 and 2171147, credit memos 241 and 272, QB payments 3754 and 3756 ($0.00).
-- Due dates are QuickBooks's own due dates.
-- Invoice guard: aborts on the full CRM number, or the bare QuickBooks number (as a number, number prefix or legacy number), in ANY
-- LLC and ANY status; no exception. Payment guard: any of the QB payment ids already in LLC-0010.
-- Apply batches B01 to B07 before this batch.
-- Nothing here bills, schedules or emails. No assignment, bed or occupancy row. The block is guarded and all-or-nothing:
-- any existing id, name fingerprint, invoice number or QuickBooks payment id, a missing payer, or any post-check mismatch,
-- rolls it back with a WARNING (never fails the deploy; re-running writes nothing). Proof: local Postgres 16 (b08_HP/DRYRUN.md).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B08';
  v_llc text := 'LLC-0010';
  v_fac uuid := '73b2db90-3961-4e3e-9df7-3289eb0c9412';
  v_res uuid := 'e1fce975-aaaf-5cc6-9528-bd83353f3204';
  v_stay uuid := '89590083-8757-52ee-b5dd-9e6d6ed9971e';
  v_note uuid := 'c4afb8a1-3034-53b8-a1c3-fba2dd4fc556';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-23 | Sacramento Senior Living QB customer 145';
  j_prof jsonb := '[{"pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 4000.0, "s": "2024-09-13", "e": "2024-12-31", "rt": "monthly", "id": "f952f74e-d241-594f-9066-254e601b7c35", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 145). Kaiser; monthly rate 4,000.00, 2024-09-13 to 2024-12-31. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "2171066", "num": "2171066-HPS", "dt": "2024-09-17", "due": "2024-09-30", "ps": "2024-09-13", "pe": "2024-09-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "1314", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 2171066 (id 1314), billed to Kaiser. Period 09/13-09/30/2024 from the QB line description \"Prorated for Sep\" and the admission date. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,066)."}, {"lf": false, "leg": "2171097", "num": "2171097-HPS", "dt": "2024-10-31", "due": "2024-11-13", "ps": "2024-11-01", "pe": "2024-11-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "1528", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 2171097 (id 1528), billed to Kaiser. Period Nov 2024 inferred: QB invoice 2171096 of the same date is \"Level of Care Oct.\" (held) and 2171102 is December. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,097)."}, {"lf": false, "leg": "2171102", "num": "2171102-HPS", "dt": "2024-11-20", "due": "2024-12-03", "ps": "2024-12-01", "pe": "2024-12-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "1585", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 2171102 (id 1585), billed to Kaiser. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,102)."}]'::jsonb;
  j_line jsonb := '[{"num": "2171066-HPS", "d": "Private Room - Sep 13-30, 2024 (QB \"Prorated for Sep\", $4,000.00)", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-09-13", "pe": "2024-09-30"}, {"num": "2171097-HPS", "d": "Shared Room - Level of Care, Nov 2024 (QB \"Level of Care\", no month)", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-11-01", "pe": "2024-11-30"}, {"num": "2171102-HPS", "d": "Shared Room - With Level of Care for December 2024 (QB memo \"December\")", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-12-01", "pe": "2024-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1777", "num": "2171066-HPS", "a": 4000.0, "d": "2025-01-24", "m": "ach", "ref": "", "n": "Kaiser ACH deposit to WF Checking (x9419) (QuickBooks reference \"ACH\", payment method ACH); QB links this payment to invoice 2171066"}, {"qb": "1776", "num": "2171097-HPS", "a": 4000.0, "d": "2025-01-24", "m": "ach", "ref": "", "n": "Kaiser ACH deposit to WF Checking (x9419) (QuickBooks reference \"ACH\", payment method ACH); QB links this payment to invoice 2171097"}, {"qb": "1775", "num": "2171102-HPS", "a": 4000.0, "d": "2025-01-24", "m": "ach", "ref": "", "n": "Kaiser ACH deposit to WF Checking (x9419) (QuickBooks reference \"ACH\", payment method ACH); QB links this payment to invoice 2171102"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='hv.|ps.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('7099d9e8f5e2cacd82cba40eb30f0312','3ca053a9fb6d042257264ff774587412','d0d64b4c5f72c0d0cee18f8e8051cf05','999f59acd004032b520e3ed06fcb6212')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a')) <> 1 or (select count(*) from accounting_customer where id in ('71c5d3b9-dbe0-4558-933e-50aaeca8dcb0')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number. No exception: no B01/B02/B03 row shares a QB number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num)
                    or regexp_replace(a.number,'[,\s]','','g') ~ ('(^|[^0-9])'||x.leg||'([^0-9]|$)')
                    or regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[,\s]','','g') ~ ('(^|[^0-9])'||x.leg||'([^0-9]|$)'))
) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and btrim(a.qb_payment_id)=x.qb) then raise exception 'ABORT payment exists'; end if;
  -- any other LLC: the same QB payment id with the same amount and date (QB ids repeat across QuickBooks companies, so the id alone is not checked there)
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text, a numeric, d date) where btrim(a.qb_payment_id)=x.qb and a.amount=x.a and a.payment_date=x.d) then raise exception 'ABORT payment exists in another LLC'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Hv.', 'Ps.', '1901-01-01', 'hv.|ps.|1901-01-01', 'discharged', v_llc, '2024-09-13', '2024-12-31',
          'Former resident, created from the QuickBooks legacy import. date of admission 09/13/2024 per the QB customer notes; last billed through 12/31/2024 (move-out date inferred).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-09-13', '2024-12-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-23 from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, Sacramento Senior Living, home #25). date of admission 09/13/2024 per the QB customer notes; last billed through 12/31/2024 (move-out date inferred).');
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
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/23/2026)

QB customer 145 (Kaiser). A separate person from any other CRM resident (per leadership decision 2026-12-23). Date of admission 9/13/2024; Kaiser rate $4,000.00 a month; 2-month LOA expiring 11/12/2024, LOA extension 01/13/2025 (placement agent name left out here). The home is not stated in QuickBooks; home #25 is inferred. Imported: three Kaiser invoices (September 2024 "Prorated for Sep", the "Level of Care" invoice of 10/31/2024 imported as November 2024, and December 2024), each paid by its own Kaiser ACH payment on 01/24/2025 (QB payments 1777, 1776, 1775). NOT imported, held for the accountant: invoice 2171096 ("Level of Care Oct.", $4,000.00, 10/31/2024) cleared by credit memo 272 ($3,969.98) and $30.02 of QB payment 3754; invoice 2171147 ("Shell", $30.02, 02/14/2025) cleared by credit memo 241 ($30.02); QB payment 3754 ($30.02, 04/24/2026) and the $0.00 QB payment 3756. The move-out date is inferred from the last imported invoice.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 12000.0 or (v_out->>'pay_total')::numeric <> 12000.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 12000.0 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"2d94da69-57c0-42bd-a873-bae3f88a132a": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Hv.Ps. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Hv.Ps. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
