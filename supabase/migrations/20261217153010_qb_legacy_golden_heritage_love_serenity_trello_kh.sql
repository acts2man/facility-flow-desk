-- QuickBooks legacy import, one former resident K.H. billed by two companies: Love and Serenity (CRM LLC-0008, QB customer 286,
-- June - July 2025) and Golden Heritage Senior Care (CRM LLC-0003, home #9, QB customer 124, August 2025). Same person in both files
-- (same name, back-to-back months, the Golden Heritage notes name the earlier home), so ONE resident with two stays. In QuickBooks and
-- on the Trello board but not in the CRM. Batches QB-LEGACY-2026-12-LLC0008-TRELLO-B04 (LLC-0008 rows) and
-- QB-LEGACY-2026-12-LLC0003-TRELLO-B08 (LLC-0003 rows).
--   New INACTIVE legacy resident (placeholder initials; real name and QuickBooks notes are filled afterwards by one exact-id
--   update). Stay history only: no assignment, no bed, profile ended. 3 invoices 10,474.32, 4 QuickBooks payments 10,474.32.
--   LLC-0008 rows carry no home: the CRM has no Love and Serenity home that matches the one named in QuickBooks.
--   HELD (not imported, guarded): Golden Heritage QB invoice 391413 (September 2025, after the 08/30/2025 move-out) and
--   QB payment 3050 that pays it, until the accountant confirms them.
--   Re-stamp the version to a real current UTC timestamp later than the live ledger max right before merge (CLAUDE.md 0A rule 3).

do $imp$
declare
  v_dry boolean := false;
  v_llc text := 'LLC-0003';
  v_res uuid := '2321ec23-7b84-438a-955b-21fe2b00a0f1';
  v_note uuid := 'f674417d-bd84-4c1a-9231-70aa71475fa7';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Golden Heritage QB customer 124 + Love and Serenity QB customer 286';
  j_inv jsonb := '[{"llc": "LLC-0008", "fac": null, "batch": "QB-LEGACY-2026-12-LLC0008-TRELLO-B04", "leg": "100197", "dt": "2025-06-05", "due": "2025-06-18", "ps": "2025-06-04", "pe": "2025-06-30", "tot": 4598.82, "qid": "3002", "terms": null, "bp": "bd7abb4c-c6b4-4c61-88b2-099a7f3657f1", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "num": "100197-KH", "wo": 0, "paid": 4598.82, "st": "paid", "ln": "QB invoice 100197 (id 3002). Paid in full in QuickBooks."}, {"llc": "LLC-0008", "fac": null, "batch": "QB-LEGACY-2026-12-LLC0008-TRELLO-B04", "leg": "100207", "dt": "2025-07-02", "due": "2025-07-15", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 875.5, "qid": "3128", "terms": null, "bp": "bd7abb4c-c6b4-4c61-88b2-099a7f3657f1", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "xn": "Love and Serenity billed July as a remaining balance only (question for the office: where the rest of July was billed).", "num": "100207-KH", "wo": 0, "paid": 875.5, "st": "paid", "ln": "QB invoice 100207 (id 3128). Paid in full in QuickBooks. Love and Serenity billed July as a remaining balance only (question for the office: where the rest of July was billed)."}, {"llc": "LLC-0003", "fac": "4f7a2623-9014-45c4-b5d0-11dab8ad4d23", "batch": "QB-LEGACY-2026-12-LLC0003-TRELLO-B08", "leg": "391384", "dt": "2025-08-04", "due": "2025-09-03", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 5000.0, "qid": "2355", "terms": "net_30", "bp": "bd7abb4c-c6b4-4c61-88b2-099a7f3657f1", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "num": "391384-KH", "wo": 0, "paid": 5000.0, "st": "paid", "ln": "QB invoice 391384 (id 2355). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"leg": "100197", "d": "June (prorated) - 27 days x 166.66 - 06/04/2025 - 06/30/2025", "ct": "room_and_board", "q": 27, "u": 166.66, "a": 4499.82, "ps": "2025-06-04", "pe": "2025-06-30"}, {"leg": "100197", "d": "Online fee", "ct": "manual_charge", "q": 1, "u": 99.0, "a": 99.0, "ps": "2025-06-04", "pe": "2025-06-30"}, {"leg": "100207", "d": "July (remaining balance plus 3% online fee) - 07/01/2025 - 07/31/2025", "ct": "room_and_board", "q": 1, "u": 875.5, "a": 875.5, "ps": "2025-07-01", "pe": "2025-07-31"}, {"leg": "391384", "d": "Private pay - August 2025", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2025-08-01", "pe": "2025-08-31"}]'::jsonb;
  j_pay jsonb := '[{"llc": "LLC-0008", "fac": null, "batch": "QB-LEGACY-2026-12-LLC0008-TRELLO-B04", "qb": "3003", "leg": "100197", "a": 1700.0, "d": "2025-06-05", "m": "cash", "ref": "", "n": "QB payment 3003 (1,700.00, 2025-06-05), cash per QuickBooks. Part payment of QB invoice 100197.", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558"}, {"llc": "LLC-0008", "fac": null, "batch": "QB-LEGACY-2026-12-LLC0008-TRELLO-B04", "qb": "3010", "leg": "100197", "a": 2898.82, "d": "2025-06-07", "m": "credit_card", "ref": "00709P", "n": "QB payment 3010 (2,898.82, 2025-06-07), QuickBooks Payments card. Rest of QB invoice 100197.", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558"}, {"llc": "LLC-0008", "fac": null, "batch": "QB-LEGACY-2026-12-LLC0008-TRELLO-B04", "qb": "3137", "leg": "100207", "a": 875.5, "d": "2025-07-08", "m": "credit_card", "ref": "00895P", "n": "QB payment 3137 (875.50, 2025-07-08), QuickBooks Payments card. Paid in full to QB invoice 100207.", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558"}, {"llc": "LLC-0003", "fac": "4f7a2623-9014-45c4-b5d0-11dab8ad4d23", "batch": "QB-LEGACY-2026-12-LLC0003-TRELLO-B08", "qb": "2356", "leg": "391384", "a": 5000.0, "d": "2025-08-04", "m": "check", "ref": "286920", "n": "QB payment 2356 (5,000.00, 2025-08-04), check per QuickBooks. Paid in full to QB invoice 391384.", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
  j_prof jsonb := '[{"bp": "bd7abb4c-c6b4-4c61-88b2-099a7f3657f1", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "payer_name": "Private Pay (Full Private Pay)", "payer_type": "private_pay_full_private_pay", "billing_type": "private_pay", "rate_type": "monthly", "rate": 5000.0, "terms_profile": null, "start": "2025-06-04", "end": "2025-08-30", "note": "Historical profile from QuickBooks legacy import (Love and Serenity QB customer 286, then Golden Heritage QB customer 124). Private pay 5,000.00/month. Never billed by the CRM."}]'::jsonb;
  j_stay jsonb := '[{"id": "ee43afdf-4c19-4fd3-9b7d-dd3f5c1dc4ab", "n": 1, "din": "2025-06-04", "dout": "2025-07-31", "why": "other", "fac": null, "llc": "LLC-0008", "note": "Created 2026-12-17 from QuickBooks legacy import (Love and Serenity, CRM LLC-0008, QB customer 286). Billed by Love and Serenity 06/04/2025 - 07/31/2025; the home is not recorded (the QuickBooks notes name a home the CRM does not list for LLC-0008). Moved on to Golden Heritage home #9 08/01/2025."}, {"id": "79b76a16-6c52-4e70-a02f-a0b6a0efedfd", "n": 2, "din": "2025-08-01", "dout": "2025-08-30", "why": "discharged", "fac": "4f7a2623-9014-45c4-b5d0-11dab8ad4d23", "llc": "LLC-0003", "note": "Created 2026-12-17 from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003, QB customer 124). Home #9 per the Trello board. Private pay from 08/01/2025; moved out 08/30/2025 per the QuickBooks notes."}]'::jsonb;
  j_hold_inv jsonb := '[{"llc": "LLC-0003", "fac": "4f7a2623-9014-45c4-b5d0-11dab8ad4d23", "batch": "QB-LEGACY-2026-12-LLC0003-TRELLO-B08", "leg": "391413", "num": "391413-KH"}]'::jsonb;
  j_hold_pay jsonb := '[{"llc": "LLC-0003", "fac": "4f7a2623-9014-45c4-b5d0-11dab8ad4d23", "batch": "QB-LEGACY-2026-12-LLC0003-TRELLO-B08", "qb": "3050"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='k.|h.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('f93b1e3cc8ae9beba1238e3822a7fe0a')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num, x.llc from jsonb_to_recordset(j_inv) x(leg text, num text, llc text) union select h.leg, h.num, h.llc from jsonb_to_recordset(j_hold_inv) h(leg text, num text, llc text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=x.llc and (replace(a.number,',','') = x.leg or replace(a.legacy_qb_invoice_number,',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select x.qb, x.llc from jsonb_to_recordset(j_pay) x(qb text, llc text) union select h.qb, h.llc from jsonb_to_recordset(j_hold_pay) h(qb text, llc text)) x where a.llc_id=x.llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction p, jsonb_to_recordset(j_pni) x(id uuid) where p.id=x.id) then raise exception 'ABORT pni id exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'K.', 'H.', '1901-01-01', 'k.|h.|1901-01-01', 'discharged', v_llc, '2025-06-04', '2025-08-30',
          'Former resident, created from the QuickBooks legacy import. Billed by Love and Serenity (LLC-0008) from 06/04/2025, then by Golden Heritage (LLC-0003, home #9) from 08/01/2025; moved out 08/30/2025 per the QuickBooks notes.', 'in_house', null);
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
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 10474.32 or (v_out->>'pay_total')::numeric <> 10474.32
     or (v_out->>'inv_writeoffs')::numeric <> 0.00
     or (v_out->>'line_total')::numeric <> 10474.32 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'inv_fac_llc_mismatch')::int <> 0 or (v_out->>'pay_llc_mismatch')::int <> 0 or (v_out->>'late_fee_flags')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.00 or (v_out->>'pni_purchases')::numeric <> 0.00
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stay_count')::int <> 2 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'resident'->>'llc') <> v_llc
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import K.H. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import K.H. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
