-- QuickBooks legacy import, Golden Heritage Senior Care (CRM LLC-0003, home #12): former resident M.S. (deceased), in QuickBooks and
-- on the Trello board but not in the CRM. Batch QB-LEGACY-2026-12-LLC0003-TRELLO-B05.
--   New INACTIVE legacy resident (placeholder initials; real name and QuickBooks notes are filled afterwards by one exact-id
--   update). Stay history only: no assignment, no bed, profile ended. 1 invoice 5,000.00, 1 QuickBooks payment 5,000.00.
--   Left out: QB invoice 391426 (voided, 0.00) and QB deposit 2568 (the bank deposit of payment 2567, not a second payment).
--   Re-stamp the version to a real current UTC timestamp later than the live ledger max right before merge (CLAUDE.md 0A rule 3).

do $imp$
declare
  v_dry boolean := false;
  v_llc text := 'LLC-0003';
  v_res uuid := 'e8de7ec5-b093-45ee-a82e-cb4b64afb3d2';
  v_note uuid := '86a40d75-25f0-4030-9a1a-8d7db000ff3f';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Golden Heritage QB customer 125';
  j_inv jsonb := '[{"llc": "LLC-0003", "fac": "19cab6ac-b9bc-4880-9b58-ece28b0a1fe5", "batch": "QB-LEGACY-2026-12-LLC0003-TRELLO-B05", "leg": "391396", "dt": "2025-08-20", "due": "2025-09-10", "ps": "2025-08-20", "pe": "2025-09-19", "tot": 5000.0, "qid": "2414", "terms": null, "bp": "0784f182-8dcd-45c7-8440-923fa8ec2090", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "num": "391396-MS", "wo": 0, "paid": 5000.0, "st": "paid", "ln": "QB invoice 391396 (id 2414). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"leg": "391396", "d": "Board & Care - 08/20/2025 - 09/19/2025", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2025-08-20", "pe": "2025-09-19"}]'::jsonb;
  j_pay jsonb := '[{"llc": "LLC-0003", "fac": "19cab6ac-b9bc-4880-9b58-ece28b0a1fe5", "batch": "QB-LEGACY-2026-12-LLC0003-TRELLO-B05", "qb": "2567", "leg": "391396", "a": 5000.0, "d": "2025-09-07", "m": "ach", "ref": "1a762t55", "n": "QB payment 2567 (5,000.00, 2025-09-07), QuickBooks Payments bank transfer, paid in full to QB invoice 391396.", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
  j_prof jsonb := '[{"bp": "0784f182-8dcd-45c7-8440-923fa8ec2090", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "payer_name": "Private Pay (Full Private Pay)", "payer_type": "private_pay_full_private_pay", "billing_type": "private_pay", "rate_type": "monthly", "rate": 5000.0, "terms_profile": null, "start": "2025-08-20", "end": "2025-09-24", "note": "Historical profile from QuickBooks legacy import (Golden Heritage Senior Care, QB customer 125). Private pay 5,000.00/month; QuickBooks billing started 08/20/2025. Never billed by the CRM."}]'::jsonb;
  j_stay jsonb := '[{"id": "ca8817b8-38fe-4a8e-8c08-55bb13092353", "n": 1, "din": "2025-08-01", "dout": "2025-09-24", "why": "deceased", "fac": "19cab6ac-b9bc-4880-9b58-ece28b0a1fe5", "llc": "LLC-0003", "note": "Created 2026-12-17 from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003). Home #12 per the Trello board. Transitioned in 08/01/2025 from a home of another LLC per the QuickBooks notes; billing here from 08/20/2025; passed away 09/24/2025."}]'::jsonb;
  j_hold_inv jsonb := '[{"llc": "LLC-0003", "fac": "19cab6ac-b9bc-4880-9b58-ece28b0a1fe5", "batch": "QB-LEGACY-2026-12-LLC0003-TRELLO-B05", "leg": "391426", "num": "391426-MS"}]'::jsonb;
  j_hold_pay jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='m.|s.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('6d2cc8fb6592a72921afc537cf31071a')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num, x.llc from jsonb_to_recordset(j_inv) x(leg text, num text, llc text) union select h.leg, h.num, h.llc from jsonb_to_recordset(j_hold_inv) h(leg text, num text, llc text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=x.llc and (replace(a.number,',','') = x.leg or replace(a.legacy_qb_invoice_number,',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select x.qb, x.llc from jsonb_to_recordset(j_pay) x(qb text, llc text) union select h.qb, h.llc from jsonb_to_recordset(j_hold_pay) h(qb text, llc text)) x where a.llc_id=x.llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction p, jsonb_to_recordset(j_pni) x(id uuid) where p.id=x.id) then raise exception 'ABORT pni id exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'M.', 'S.', '1901-01-01', 'm.|s.|1901-01-01', 'deceased', v_llc, '2025-08-01', '2025-09-24',
          'Former resident, created from the QuickBooks legacy import. Moved to home #12 on 08/01/2025 (transition from another home per the QuickBooks notes); passed away 09/24/2025 per the QuickBooks notes.', 'in_house', null);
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
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 5000.00 or (v_out->>'pay_total')::numeric <> 5000.00
     or (v_out->>'inv_writeoffs')::numeric <> 0.00
     or (v_out->>'line_total')::numeric <> 5000.00 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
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
  raise notice 'QB legacy import M.S. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import M.S. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
