-- QuickBooks legacy import, Villa Natomas Elderly Care (CRM LLC-0011, home #19): seven former residents who are in
-- QuickBooks but not in the CRM. Batch QB-LEGACY-2026-12-LLC0011-P3-B05.
-- Each is a new INACTIVE legacy resident (placeholder initials; real names are filled afterwards by one exact-id update,
-- so they never appear in this public repository; no DOB in QuickBooks, so 1901-01-01 stays), stay history #1 at home #19,
-- ended profiles (one per payer QuickBooks billed), one internal note with the QuickBooks customer notes, and the
-- QuickBooks invoices and payments:
--   Gk.Kf.: 5 invoices $18,758.62 (5 lines), 5 payment rows $18,758.62, PNI: 2 rows (purchases $150.00, deposits $150.00), 1 profile(s), open balance $0.00.
--   Wb.Bk.: 12 invoices $39,434.67 (12 lines), 8 payment rows $35,114.67, write-offs $4,320.00, 2 profile(s), open balance $0.00.
--   Df.Fr.: 5 invoices $19,876.73 (5 lines), 5 payment rows $19,876.73, 1 profile(s), open balance $0.00.
--   Sv.Sc.: 1 invoices $13,510.00 (1 lines), 1 payment rows $13,510.00, 1 profile(s), open balance $0.00.
--   Lc.Cv.: 1 invoices $3,500.00 (1 lines), 1 payment rows $3,500.00, 1 profile(s), open balance $0.00.
--   Kc.Mc.: 2 invoices $16,240.00 (3 lines), 2 payment rows $16,240.00, 1 profile(s), open balance $0.00.
--   Dg.Lg.: 4 invoices $17,096.77 (4 lines), 6 payment rows $17,096.77, 1 profile(s), open balance $0.00.
-- Payers: existing ones only (Private Pay Full, Resident's Portion, MasterCare Long-Term, Kaiser, Alta); no payer is created.
-- Write-offs: four resident-portion invoices that QuickBooks cleared with one "payment" to Allowance for Bad Debts
-- (memo "FORGIVEN") are written off in full (status write_off, write_offs_applied, balance 0, no payment row).
-- Left out (held for the accountant): one overpayment-clearing invoice and the part of a check applied to it, two self-pay
-- invoices cleared by a "deletion" credit memo, and voided invoices.
-- Due dates are QuickBooks's own due dates. G.K.'s 150.00 transportation line (11/17/2023) on QB invoice 1151039 is a PNI
-- purchase, and the 150.00 check that paid it (QB payment 422) is a PNI deposit, not an invoice line and payment row.
-- Nothing here bills, schedules or emails. No assignment, bed or occupancy row. Each block is guarded and all-or-nothing:
-- any existing id, name fingerprint, invoice number or QuickBooks payment id, a missing payer, or any post-check mismatch,
-- rolls that block back with a WARNING (never fails the deploy; re-running writes nothing). Proof: local Postgres 16 runs
-- after batches B01-B04 (b05/migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B05';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '9de16898-bbab-5b04-ae59-cddbeba5aec7';
  v_stay uuid := '410c1ce3-9a96-5c5e-b884-35526f8b078f';
  v_note uuid := 'a369baf9-0a99-5ec8-b35c-58a3e89bf2e7';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 38';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4000, "s": "2023-09-20", "e": "2024-02-20", "rt": "monthly", "id": "1094503c-5fbc-50f6-b113-8a0ab15e2475", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 38). Private Pay (Full); monthly rate 4,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"leg": "1151036", "num": "1151036-GK", "dt": "2023-09-20", "due": "2023-10-10", "ps": "2023-09-20", "pe": "2023-10-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "384", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151036 (id 384), billed to Private Pay (Full). Period end 10/31/2023 is inferred. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,036)."}, {"leg": "1151039", "num": "1151039-GK", "dt": "2023-10-24", "due": "2023-11-10", "ps": "2023-11-01", "pe": "2023-11-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "407", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151039 (id 407), billed to Private Pay (Full). QB total 4,150.00 included a 150.00 \"transportation 11/17/23\" line, recorded in the CRM as a PNI purchase (brief rule 5, as in Vita Bella batch B07 and Villa Natomas batch B04), so this invoice is 4,000.00; the 150.00 check 5096 that paid it (QB payment 422) is a PNI deposit. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,039)."}, {"leg": "1151045", "num": "1151045-GK", "dt": "2023-11-26", "due": "2023-12-10", "ps": "2023-12-01", "pe": "2023-12-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "417", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151045 (id 417), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,045)."}, {"leg": "1151060", "num": "1151060-GK", "dt": "2024-01-01", "due": "2024-01-10", "ps": "2024-01-01", "pe": "2024-01-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "462", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151060 (id 462), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,060)."}, {"leg": "1151067", "num": "1151067-GK", "dt": "2024-02-01", "due": "2024-02-01", "ps": "2024-02-01", "pe": "2024-02-20", "tot": 2758.62, "paid": 2758.62, "wo": 0.0, "st": "paid", "qid": "476", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151067 (id 476), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,067)."}]'::jsonb;
  j_line jsonb := '[{"num": "1151036-GK", "d": "Private Room - With Level of Care - from Sep 20, 2023 (QB \"With Level of Care\"; period end inferred, QuickBooks has no separate October invoice)", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-09-20", "pe": "2023-10-31"}, {"num": "1151039-GK", "d": "Private Room - With Level of Care - Nov 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-11-01", "pe": "2023-11-30"}, {"num": "1151045-GK", "d": "Private Room - With Level of Care - Dec 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-12-01", "pe": "2023-12-31"}, {"num": "1151060-GK", "d": "Private Room - With Level of Care - Jan 2024", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2024-01-01", "pe": "2024-01-31"}, {"num": "1151067-GK", "d": "Private Room - With Level of Care - Feb 1-20, 2024 (QB \"February 02/01/24 - 02/20/24\")", "ct": "room_and_board", "q": 1, "u": 2758.62, "a": 2758.62, "ps": "2024-02-01", "pe": "2024-02-20"}]'::jsonb;
  j_pay jsonb := '[{"qb": "388", "num": "1151036-GK", "a": 4000, "d": "2023-10-06", "m": "check", "ref": "94087281", "n": ""}, {"qb": "421", "num": "1151039-GK", "a": 4000, "d": "2023-11-30", "m": "check", "ref": "99175837", "n": ""}, {"qb": "454", "num": "1151045-GK", "a": 4000, "d": "2023-12-15", "m": "check", "ref": "0004289723", "n": "QB memo names the resident"}, {"qb": "492", "num": "1151060-GK", "a": 4000, "d": "2024-02-12", "m": "check", "ref": "16098450", "n": ""}, {"qb": "487", "num": "1151067-GK", "a": 2758.62, "d": "2024-02-07", "m": "check", "ref": "14795822", "n": "One QuickBooks check payment of $4,000.00: $2,758.62 applied here; the other $1,241.38 was applied to invoice 1151157 (overpayment clearing, 01/08/2025), held for the accountant and not imported"}]'::jsonb;
  j_pni jsonb := '[{"k": "QB invoice 1151039 line \"transportation 11/17/23\"", "t": "purchase", "a": 150, "d": "2023-11-17", "ds": "Transportation 11/17/2023", "src": "QuickBooks legacy", "ref": "1151039", "m": null, "n": "Was a 150.00 line on QB invoice 1151039 (id 407, 10/24/2023); moved to PNI as a purchase (brief rule 5: off-pattern small charge)."}, {"k": "QB pmt 422 PNI", "t": "deposit", "a": 150, "d": "2023-11-30", "ds": "PNI", "src": "Payee", "ref": "5096", "m": "check", "n": "QB pmt 422 (150.00, check 5096, 11/30/2023) paid the transportation line of QB invoice 1151039; that charge is now a PNI purchase, so this payment is a PNI deposit."}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='gk.|kf.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('2767efae523df42c4fec199437dcc82f','0b7dfb3963101fbacb62e800d059c53b','446fface2b9baf87cc208eada646a955')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Gk.', 'Kf.', '1901-01-01', 'gk.|kf.|1901-01-01', 'deceased', v_llc, '2023-09-20', '2024-02-20',
          'Former resident, created from the QuickBooks legacy import. move-in to Villa Natomas 09/20/2023 and passed away on hospice care 02/20/2024 per the QB customer notes (original admission 10/19/2021 at another home).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2023-09-20', '2024-02-20', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in to Villa Natomas 09/20/2023 and passed away on hospice care 02/20/2024 per the QB customer notes (original admission 10/19/2021 at another home).');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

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

QB customer 38 (Retired Accounts sub-customer, deleted): original admission 10/19/21, transferred to Villa Natomas 9/20/23; rate $4,000, private room; passed away on hospice care 02/20/2024. All payments are checks deposited normally. Not imported (held for the accountant): invoice 1151157 ($1,241.38, dated 01/08/2025, QB memo "CLEARING OUT OVERPAYMENT ON RETIRED ACCOUNT") and the $1,241.38 part of check 14795822 (QB payment 487, $4,000.00, 02/07/2024) applied to it.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 18758.62 or (v_out->>'pay_total')::numeric <> 18758.62
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'line_total')::numeric <> 18758.62 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 2 or (v_out->>'pni_deposits')::numeric <> 150.0 or (v_out->>'pni_purchases')::numeric <> 150.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Gk.Kf. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Gk.Kf. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B05';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'a5f0a615-a01e-5df1-8c87-aeb69e015ca7';
  v_stay uuid := '0baf2260-cffa-5a1c-9d04-fabe76544ac0';
  v_note uuid := '506f5501-21a0-52a1-905a-f648434ebdd0';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 39 and 40';
  j_prof jsonb := '[{"pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 5920, "s": "2023-11-01", "e": "2024-04-17", "rt": "monthly", "id": "d2aeab68-4b7f-53b8-8075-022c7d5fa7da", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 39 and 40). MasterCare Long-Term; monthly rate 5,920.00. Never billed by the CRM."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1080, "s": "2023-11-01", "e": "2024-05-31", "rt": "monthly", "id": "5666aa6d-9b84-541f-9c65-382a97df3820", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 39 and 40). Private Pay (Resident''s Portion); monthly rate 1,080.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"leg": "1151040", "num": "1151040-WB", "dt": "2023-10-24", "due": "2023-11-10", "ps": "2023-11-01", "pe": "2023-11-30", "tot": 5920.0, "paid": 5920.0, "wo": 0.0, "st": "paid", "qid": "408", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1151040 (id 408), billed to MasterCare Long-Term. Period November 2023 is inferred. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,040)."}, {"leg": "1151046", "num": "1151046-WB", "dt": "2023-12-20", "due": "2024-01-10", "ps": "2023-12-01", "pe": "2023-12-31", "tot": 5920.0, "paid": 5920.0, "wo": 0.0, "st": "paid", "qid": "418", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1151046 (id 418), billed to MasterCare Long-Term. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,046)."}, {"leg": "1151052", "num": "1151052-WB", "dt": "2024-01-20", "due": "2024-02-19", "ps": "2024-01-01", "pe": "2024-01-31", "tot": 5920.0, "paid": 5920.0, "wo": 0.0, "st": "paid", "qid": "449", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1151052 (id 449), billed to MasterCare Long-Term. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,052)."}, {"leg": "1151063", "num": "1151063-WB", "dt": "2024-02-20", "due": "2024-03-21", "ps": "2024-02-01", "pe": "2024-02-29", "tot": 5920.0, "paid": 5920.0, "wo": 0.0, "st": "paid", "qid": "467", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1151063 (id 467), billed to MasterCare Long-Term. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,063)."}, {"leg": "1151097", "num": "1151097-WB", "dt": "2024-02-20", "due": "2024-04-05", "ps": "2024-03-01", "pe": "2024-03-31", "tot": 5920.0, "paid": 5920.0, "wo": 0.0, "st": "paid", "qid": "1050", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1151097 (id 1050), billed to MasterCare Long-Term. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,097)."}, {"leg": "1151089", "num": "1151089-WB", "dt": "2024-03-20", "due": "2024-05-04", "ps": "2024-04-01", "pe": "2024-04-17", "tot": 3354.67, "paid": 3354.67, "wo": 0.0, "st": "paid", "qid": "982", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1151089 (id 982), billed to MasterCare Long-Term. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,089)."}, {"leg": "1151053", "num": "1151053-WB", "dt": "2023-11-20", "due": "2023-12-10", "ps": "2023-12-01", "pe": "2023-12-31", "tot": 1080.0, "paid": 1080.0, "wo": 0.0, "st": "paid", "qid": "451", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1151053 (id 451), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,053)."}, {"leg": "1151051", "num": "1151051-WB", "dt": "2023-12-20", "due": "2024-01-10", "ps": "2024-01-01", "pe": "2024-01-31", "tot": 1080.0, "paid": 1080.0, "wo": 0.0, "st": "paid", "qid": "446", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1151051 (id 446), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,051)."}, {"leg": "1151068", "num": "1151068-WB", "dt": "2024-02-01", "due": "2024-02-01", "ps": "2024-02-01", "pe": "2024-02-29", "tot": 1080.0, "paid": 0.0, "wo": 1080.0, "st": "write_off", "qid": "477", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1151068 (id 477), billed to Private Pay (Resident''s Portion). Written off in full by QB payment 1119 (05/24/2024, $4,320.00, memo \"FORGIVEN\") to Allowance for Bad Debts; recorded here as a write-off, not cash. QuickBooks shows the number with commas (1,151,068)."}, {"leg": "1151073", "num": "1151073-WB", "dt": "2024-02-20", "due": "2024-03-01", "ps": "2024-03-01", "pe": "2024-03-31", "tot": 1080.0, "paid": 0.0, "wo": 1080.0, "st": "write_off", "qid": "496", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1151073 (id 496), billed to Private Pay (Resident''s Portion). Written off in full by QB payment 1119 (05/24/2024, $4,320.00, memo \"FORGIVEN\") to Allowance for Bad Debts; recorded here as a write-off, not cash. QuickBooks shows the number with commas (1,151,073)."}, {"leg": "1151078", "num": "1151078-WB", "dt": "2024-03-20", "due": "2024-04-01", "ps": "2024-04-01", "pe": "2024-04-30", "tot": 1080.0, "paid": 0.0, "wo": 1080.0, "st": "write_off", "qid": "905", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1151078 (id 905), billed to Private Pay (Resident''s Portion). Written off in full by QB payment 1119 (05/24/2024, $4,320.00, memo \"FORGIVEN\") to Allowance for Bad Debts; recorded here as a write-off, not cash. QuickBooks shows the number with commas (1,151,078)."}, {"leg": "1151100", "num": "1151100-WB", "dt": "2024-05-20", "due": "2024-06-01", "ps": "2024-05-01", "pe": "2024-05-31", "tot": 1080.0, "paid": 0.0, "wo": 1080.0, "st": "write_off", "qid": "1090", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1151100 (id 1090), billed to Private Pay (Resident''s Portion). Billed after the 04/17/2024 move-out; period inferred. Written off in full by QB payment 1119 (05/24/2024, $4,320.00, memo \"FORGIVEN\") to Allowance for Bad Debts; recorded here as a write-off, not cash. QuickBooks shows the number with commas (1,151,100)."}]'::jsonb;
  j_line jsonb := '[{"num": "1151040-WB", "d": "Private Room - With Level of Care - Nov 2023 (MasterCare portion; period inferred, QB invoice dated 10/24/2023 has no month)", "ct": "room_and_board", "q": 1, "u": 5920, "a": 5920, "ps": "2023-11-01", "pe": "2023-11-30"}, {"num": "1151046-WB", "d": "Private Room - With Level of Care - Dec 2023 (MasterCare portion; QB memo \"Dec\")", "ct": "room_and_board", "q": 1, "u": 5920, "a": 5920, "ps": "2023-12-01", "pe": "2023-12-31"}, {"num": "1151052-WB", "d": "Private Room - With Level of Care - Jan 2024 (MasterCare portion)", "ct": "room_and_board", "q": 1, "u": 5920, "a": 5920, "ps": "2024-01-01", "pe": "2024-01-31"}, {"num": "1151063-WB", "d": "Private Room - With Level of Care - Feb 2024 (MasterCare portion)", "ct": "room_and_board", "q": 1, "u": 5920, "a": 5920, "ps": "2024-02-01", "pe": "2024-02-29"}, {"num": "1151097-WB", "d": "Private Room - With Level of Care - Mar 2024 (MasterCare portion; QB memo \"March (Invoiced May)\")", "ct": "room_and_board", "q": 1, "u": 5920, "a": 5920, "ps": "2024-03-01", "pe": "2024-03-31"}, {"num": "1151089-WB", "d": "Private Room - With Level of Care - Apr 1-17, 2024 (MasterCare portion)", "ct": "room_and_board", "q": 1, "u": 3354.67, "a": 3354.67, "ps": "2024-04-01", "pe": "2024-04-17"}, {"num": "1151053-WB", "d": "Private Room - With Level of Care - Dec 2023 (resident portion)", "ct": "room_and_board", "q": 1, "u": 1080, "a": 1080, "ps": "2023-12-01", "pe": "2023-12-31"}, {"num": "1151051-WB", "d": "Private Room - With Level of Care - Jan 2024 (resident portion)", "ct": "room_and_board", "q": 1, "u": 1080, "a": 1080, "ps": "2024-01-01", "pe": "2024-01-31"}, {"num": "1151068-WB", "d": "Private Room - With Level of Care - Feb 2024 (resident portion)", "ct": "room_and_board", "q": 1, "u": 1080, "a": 1080, "ps": "2024-02-01", "pe": "2024-02-29"}, {"num": "1151073-WB", "d": "Private Room - With Level of Care - Mar 2024 (resident portion)", "ct": "room_and_board", "q": 1, "u": 1080, "a": 1080, "ps": "2024-03-01", "pe": "2024-03-31"}, {"num": "1151078-WB", "d": "Private Room - With Level of Care - Apr 2024 (resident portion, as billed)", "ct": "room_and_board", "q": 1, "u": 1080, "a": 1080, "ps": "2024-04-01", "pe": "2024-04-30"}, {"num": "1151100-WB", "d": "Private Room - With Level of Care - resident portion (QB invoice dated 05/20/2024 after the move-out, no month; period inferred as May 2024)", "ct": "room_and_board", "q": 1, "u": 1080, "a": 1080, "ps": "2024-05-01", "pe": "2024-05-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "424", "num": "1151040-WB", "a": 5920, "d": "2023-11-07", "m": "check", "ref": "7150235", "n": "QB memo: Already paid"}, {"qb": "485", "num": "1151046-WB", "a": 5920, "d": "2023-12-31", "m": "other", "ref": "", "n": "no payment method in QuickBooks; QB memo: December"}, {"qb": "517", "num": "1151052-WB", "a": 5920, "d": "2024-02-23", "m": "other", "ref": "", "n": "no payment method in QuickBooks; recorded straight to Checking in QuickBooks"}, {"qb": "914", "num": "1151063-WB", "a": 5920, "d": "2024-03-19", "m": "other", "ref": "", "n": "no payment method in QuickBooks; recorded straight to Checking in QuickBooks"}, {"qb": "1115", "num": "1151097-WB", "a": 5920, "d": "2024-05-23", "m": "other", "ref": "", "n": "no payment method in QuickBooks; recorded straight to Checking in QuickBooks"}, {"qb": "1114", "num": "1151089-WB", "a": 3354.67, "d": "2024-05-23", "m": "other", "ref": "", "n": "no payment method in QuickBooks; recorded straight to Checking in QuickBooks"}, {"qb": "486", "num": "1151053-WB", "a": 1080, "d": "2024-01-31", "m": "other", "ref": "", "n": "no payment method in QuickBooks"}, {"qb": "469", "num": "1151051-WB", "a": 1080, "d": "2024-01-05", "m": "cash", "ref": "", "n": "QB memo: cash payment January 5th, service month of January"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='wb.|bk.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('8c2da0197ab5d45b35c730491c442ff6','f8436c54073d210e33ff59e1519c8f79','920e47cce765790085c6f1eac215bd91')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Wb.', 'Bk.', '1901-01-01', 'wb.|bk.|1901-01-01', 'discharged', v_llc, '2023-11-01', '2024-04-17',
          'Former resident, created from the QuickBooks legacy import. move-in date not in QuickBooks: set to 11/01/2023, the first billed month (inferred; QB customer and first invoice created 10/24/2023); moved out 04/17/2024 per the QB customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2023-11-01', '2024-04-17', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in date not in QuickBooks: set to 11/01/2023, the first billed month (inferred; QB customer and first invoice created 10/24/2023); moved out 04/17/2024 per the QB customer notes.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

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

QB customers 39 (Mastercare) and 40 (resident portion, deleted): moved out 04/17/24; rate $7,000 = MasterCare $5,920 + resident $1,080 per month. MasterCare invoices recorded as MasterCare Long-Term (QB says only "Mastercare"). QB note 2/1/24 on the resident account: do not send invoices to the resident or accept payments from him until further notice. QB wrote off the four resident invoices February - May 2024 ($4,320.00) to Allowance for Bad Debts on 05/24/2024 (memo "FORGIVEN"). Every MasterCare invoice is paid. Voided $0.00 invoices 1151041 and 1151047 and a voided $0.00 payment are not imported.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 12 or (v_out->>'inv_total')::numeric <> 39434.67 or (v_out->>'pay_total')::numeric <> 35114.67
     or (v_out->>'inv_wo')::numeric <> 4320.0 or (v_out->>'inv_wo_count')::int <> 4 or (v_out->>'line_total')::numeric <> 39434.67 or (v_out->>'line_count')::int <> 12 or (v_out->>'pay_count')::int <> 8
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Wb.Bk. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Wb.Bk. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B05';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'a892a9fd-f062-55d6-8cfa-84e09430bca8';
  v_stay uuid := '8fbb093c-4d9c-5f3d-9af4-3d64b2451680';
  v_note uuid := '69327dac-f94a-5c2d-a4e9-5be6666c0c5f';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 88 and 187';
  j_prof jsonb := '[{"pk": "ALTA", "pa": "8698a730-1084-448c-bad4-2a028c3495b8", "pn": "Alta", "pt": "alta", "bt": "long_term", "rate": 4601.93, "s": "2024-01-01", "e": "2024-05-09", "rt": "monthly", "id": "6de81bdf-df3c-5ee0-b99c-c44b94b8cd88", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 88 and 187). Alta; monthly rate 4,601.93. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"leg": "1151075", "num": "1151075-DF", "dt": "2024-01-31", "due": "2024-03-01", "ps": "2024-01-01", "pe": "2024-01-31", "tot": 4601.93, "paid": 4601.93, "wo": 0.0, "st": "paid", "qid": "512", "pk": "ALTA", "pa": "8698a730-1084-448c-bad4-2a028c3495b8", "cu": "b4189122-dab4-4409-b26e-f930b5ad468d", "ln": "QB invoice 1151075 (id 512), billed to Alta. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,075)."}, {"leg": "1151076", "num": "1151076-DF", "dt": "2024-02-29", "due": "2024-03-30", "ps": "2024-02-01", "pe": "2024-02-29", "tot": 4601.93, "paid": 4601.93, "wo": 0.0, "st": "paid", "qid": "513", "pk": "ALTA", "pa": "8698a730-1084-448c-bad4-2a028c3495b8", "cu": "b4189122-dab4-4409-b26e-f930b5ad468d", "ln": "QB invoice 1151076 (id 513), billed to Alta. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,076)."}, {"leg": "1151084", "num": "1151084-DF", "dt": "2024-03-31", "due": "2024-04-30", "ps": "2024-03-01", "pe": "2024-03-31", "tot": 4601.93, "paid": 4601.93, "wo": 0.0, "st": "paid", "qid": "935", "pk": "ALTA", "pa": "8698a730-1084-448c-bad4-2a028c3495b8", "cu": "b4189122-dab4-4409-b26e-f930b5ad468d", "ln": "QB invoice 1151084 (id 935), billed to Alta. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,084)."}, {"leg": "1151094", "num": "1151094-DF", "dt": "2024-04-30", "due": "2024-05-30", "ps": "2024-04-01", "pe": "2024-04-30", "tot": 4601.93, "paid": 4601.93, "wo": 0.0, "st": "paid", "qid": "1002", "pk": "ALTA", "pa": "8698a730-1084-448c-bad4-2a028c3495b8", "cu": "b4189122-dab4-4409-b26e-f930b5ad468d", "ln": "QB invoice 1151094 (id 1002), billed to Alta. Period April 2024 is inferred: QuickBooks bills May 1-9 separately on 1151105. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,094)."}, {"leg": "1151105", "num": "1151105-DF", "dt": "2024-06-07", "due": "2024-07-07", "ps": "2024-05-01", "pe": "2024-05-09", "tot": 1469.01, "paid": 1469.01, "wo": 0.0, "st": "paid", "qid": "1161", "pk": "ALTA", "pa": "8698a730-1084-448c-bad4-2a028c3495b8", "cu": "b4189122-dab4-4409-b26e-f930b5ad468d", "ln": "QB invoice 1151105 (id 1161), billed to Alta. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,105)."}]'::jsonb;
  j_line jsonb := '[{"num": "1151075-DF", "d": "Private Room - With Level of Care - Jan 2024 (Alta portion)", "ct": "room_and_board", "q": 1, "u": 4601.93, "a": 4601.93, "ps": "2024-01-01", "pe": "2024-01-31"}, {"num": "1151076-DF", "d": "Private Room - With Level of Care - Feb 2024 (Alta portion)", "ct": "room_and_board", "q": 1, "u": 4601.93, "a": 4601.93, "ps": "2024-02-01", "pe": "2024-02-29"}, {"num": "1151084-DF", "d": "Private Room - With Level of Care - Mar 2024 (Alta portion)", "ct": "room_and_board", "q": 1, "u": 4601.93, "a": 4601.93, "ps": "2024-03-01", "pe": "2024-03-31"}, {"num": "1151094-DF", "d": "Private Room - With Level of Care - Apr 2024 (Alta portion; QB line says \"With level of care - May\"; period inferred)", "ct": "room_and_board", "q": 1, "u": 4601.93, "a": 4601.93, "ps": "2024-04-01", "pe": "2024-04-30"}, {"num": "1151105-DF", "d": "Private Room - With Level of Care - May 1-9, 2024 (Alta portion; QB \"service for May\")", "ct": "room_and_board", "q": 1, "u": 1469.01, "a": 1469.01, "ps": "2024-05-01", "pe": "2024-05-09"}]'::jsonb;
  j_pay jsonb := '[{"qb": "518", "num": "1151075-DF", "a": 4601.93, "d": "2024-02-20", "m": "other", "ref": "", "n": "no payment method in QuickBooks; recorded straight to Checking in QuickBooks"}, {"qb": "892", "num": "1151076-DF", "a": 4601.93, "d": "2024-03-12", "m": "other", "ref": "", "n": "no payment method in QuickBooks; recorded straight to Checking in QuickBooks"}, {"qb": "975", "num": "1151084-DF", "a": 4601.93, "d": "2024-04-09", "m": "other", "ref": "", "n": "no payment method in QuickBooks; recorded straight to Checking in QuickBooks"}, {"qb": "1051", "num": "1151094-DF", "a": 4601.93, "d": "2024-05-07", "m": "other", "ref": "", "n": "no payment method in QuickBooks; recorded straight to Checking in QuickBooks"}, {"qb": "1187", "num": "1151105-DF", "a": 1469.01, "d": "2024-06-18", "m": "other", "ref": "", "n": "no payment method in QuickBooks; recorded straight to Checking in QuickBooks"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='df.|fr.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('321562ae74091ec31207849d1ecc97bf','8e6c5d421d5002f17c387a202c1af6fe','fc50dd81498d85f9faa704caf823e716','7c261ad976deebcec80cfa144b6ac49c')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('8698a730-1084-448c-bad4-2a028c3495b8')) <> 1 or (select count(*) from accounting_customer where id in ('b4189122-dab4-4409-b26e-f930b5ad468d')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Df.', 'Fr.', '1901-01-01', 'df.|fr.|1901-01-01', 'discharged', v_llc, '2024-01-01', '2024-05-09',
          'Former resident, created from the QuickBooks legacy import. move-in date not in QuickBooks for Villa Natomas: set to 01/01/2024, the first billed month (inferred; QB notes say she transferred from another care home "the 9th", month not given); moved out May 9th per the QB customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-01-01', '2024-05-09', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in date not in QuickBooks for Villa Natomas: set to 01/01/2024, the first billed month (inferred; QB notes say she transferred from another care home "the 9th", month not given); moved out May 9th per the QB customer notes.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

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

QB customers 88 (Alta) and 187 (private portion): transferred from another care home ("Abounding Love" per QB; original admission 02/01/23); total rate $6,000, Alta portion $4,675.18 (billed $4,601.93 a month); moved out May 9th (2024). Every Alta invoice is paid by Alta. The private portion was never billed in QB (only voided invoices 1151107 and 1151114, not imported). An ACRC deposit of $4,675.18 on 01/17/2024 is not linked to any invoice in QB (recorded to a deleted transfer account) and is not imported.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 19876.73 or (v_out->>'pay_total')::numeric <> 19876.73
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'line_total')::numeric <> 19876.73 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Df.Fr. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Df.Fr. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B05';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'fe583ddd-9744-5ffd-94cd-5dfb0e3c783c';
  v_stay uuid := 'cc58e5ee-339c-5fe7-a36e-99d615816c99';
  v_note uuid := '3718b31d-38d6-5ca9-a065-a63217896603';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 172 and 173';
  j_prof jsonb := '[{"pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 13510, "s": "2024-04-12", "e": "2024-05-11", "rt": "monthly", "id": "24d760fa-5b4b-5b13-bfd4-c8e54e60a854", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 172 and 173). Kaiser; monthly rate 13,510.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"leg": "1151088", "num": "1151088-SS", "dt": "2024-05-12", "due": "2024-06-11", "ps": "2024-04-12", "pe": "2024-05-11", "tot": 13510.0, "paid": 13510.0, "wo": 0.0, "st": "paid", "qid": "979", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 1151088 (id 979), billed to Kaiser. QuickBooks records the payment (05/06/2024) before the invoice date. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,088)."}]'::jsonb;
  j_line jsonb := '[{"num": "1151088-SS", "d": "Private Room - With Level of Care - Apr 12 - May 11, 2024 (Kaiser; QB 30 days x $450.33, period inferred from the admission date)", "ct": "room_and_board", "q": 1, "u": 13510, "a": 13510, "ps": "2024-04-12", "pe": "2024-05-11"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1049", "num": "1151088-SS", "a": 13510, "d": "2024-05-06", "m": "other", "ref": "", "n": "no payment method in QuickBooks; recorded straight to Checking in QuickBooks"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='sv.|sc.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('41ddd893b92a2e44636272d4e28aa1f4','2442cbf4696135a834a8c4e898fb212b','e4d7b464feab10004945df362dd4210c')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a')) <> 1 or (select count(*) from accounting_customer where id in ('71c5d3b9-dbe0-4558-933e-50aaeca8dcb0')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Sv.', 'Sc.', '1901-01-01', 'sv.|sc.|1901-01-01', 'discharged', v_llc, '2024-04-12', '2024-05-10',
          'Former resident, created from the QuickBooks legacy import. move-in 04/12/2024 per the QB customer notes; last billed day 05/10/2024 (QB resident invoice May 1-10, held for the accountant) - discharge date inferred from billing.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-04-12', '2024-05-10', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 04/12/2024 per the QB customer notes; last billed day 05/10/2024 (QB resident invoice May 1-10, held for the accountant) - discharge date inferred from billing.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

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

QB customers 172 (Self) and 173 (Kaiser): date of admission 04/12/24, long term; rate $15,000 a month or $500 a day = Kaiser $13,510 (or all inclusive $500 a day) + private $1,490 (self). The Kaiser invoice (memo "ADJUST IF LEAVES BEFORE LOA") is paid by Kaiser. Not imported (held for the accountant): the two self-pay invoices 1151086 (April 12-30, $943.67) and 1151087 (May 1-10, $480.65), cleared in QB by a $1,424.32 credit memo on 02/26/2025 "adjust balance for deletion" (QB notes: removed for clean up purposes).',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 13510.0 or (v_out->>'pay_total')::numeric <> 13510.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'line_total')::numeric <> 13510.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Sv.Sc. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Sv.Sc. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B05';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '6da76f84-53bb-5ee6-8c64-81ad41c474e2';
  v_stay uuid := '8d03ed65-a32f-5231-af17-b7746112b31f';
  v_note uuid := '3307f273-cc3b-52fa-9eba-ace317945419';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 170';
  j_prof jsonb := '[{"pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 500, "s": "2024-03-28", "e": "2024-04-03", "rt": "daily", "id": "7b6c31a2-5d0b-5e02-b444-ba764d798bc7", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 170). Kaiser; daily rate 500.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"leg": "1151082", "num": "1151082-LC", "dt": "2024-04-30", "due": "2024-05-30", "ps": "2024-03-28", "pe": "2024-04-03", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "933", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 1151082 (id 933), billed to Kaiser. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,082)."}]'::jsonb;
  j_line jsonb := '[{"num": "1151082-LC", "d": "Private Room - With Level of Care - Mar 28 - Apr 3, 2024 (Kaiser; 7 days x $500.00)", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2024-03-28", "pe": "2024-04-03"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1151", "num": "1151082-LC", "a": 3500, "d": "2024-05-31", "m": "other", "ref": "", "n": "no payment method in QuickBooks; recorded straight to Checking in QuickBooks"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='lc.|cv.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('bbf8871e51b87de76826e2d25e13e1b8','76125e32b8867be0d08ec7bf28ba7156','986450c5df23df19ef7953253e2b9556')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a')) <> 1 or (select count(*) from accounting_customer where id in ('71c5d3b9-dbe0-4558-933e-50aaeca8dcb0')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Lc.', 'Cv.', '1901-01-01', 'lc.|cv.|1901-01-01', 'deceased', v_llc, '2024-03-28', '2024-04-03',
          'Former resident, created from the QuickBooks legacy import. move-in 03/28/2024 (respite) and passed away 04/03/2024 per the QB customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-03-28', '2024-04-03', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 03/28/2024 (respite) and passed away 04/03/2024 per the QB customer notes.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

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

QB customer 170 (Kaiser): date of admission 03/28/24, respite; Kaiser $500 a day; passed away 04/03/2024. One QB invoice (7 days x $500.00), paid by Kaiser.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 3500.0 or (v_out->>'pay_total')::numeric <> 3500.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'line_total')::numeric <> 3500.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Lc.Cv. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Lc.Cv. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B05';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'd9ac85c6-3614-549d-b909-7e29b9010cab';
  v_stay uuid := 'f8fec47d-35fd-5578-8108-030e927b076d';
  v_note uuid := '7b938b83-7c5e-5db2-96f4-d9cee80fd168';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 181';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 8000, "s": "2024-05-04", "e": "2024-06-30", "rt": "monthly", "id": "cf979cb3-1430-576c-baad-23f16f5103ca", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 181). Private Pay (Full); monthly rate 8,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"leg": "1151096", "num": "1151096-KM", "dt": "2024-05-03", "due": "2024-05-06", "ps": "2024-05-04", "pe": "2024-05-31", "tot": 8240.0, "paid": 8240.0, "wo": 0.0, "st": "paid", "qid": "1032", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151096 (id 1032), billed to Private Pay (Full). Period inferred. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,096)."}, {"leg": "1151102", "num": "1151102-KM", "dt": "2024-05-20", "due": "2024-06-01", "ps": "2024-06-01", "pe": "2024-06-30", "tot": 8000.0, "paid": 8000.0, "wo": 0.0, "st": "paid", "qid": "1121", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151102 (id 1121), billed to Private Pay (Full). Billed and paid for June although QuickBooks says the resident moved 05/21/2024. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,102)."}]'::jsonb;
  j_line jsonb := '[{"num": "1151096-KM", "d": "Private Room - With Level of Care - QB \"DEPOSIT - To be applied to following service month\" (period inferred as May 4-31, 2024)", "ct": "room_and_board", "q": 1, "u": 8000, "a": 8000, "ps": "2024-05-04", "pe": "2024-05-31"}, {"num": "1151096-KM", "d": "Online payment fee 3% passthrough (QB line)", "ct": "other", "q": 1, "u": 240, "a": 240, "ps": "2024-05-04", "pe": "2024-05-31"}, {"num": "1151102-KM", "d": "Private Room - With Level of Care - Jun 2024", "ct": "room_and_board", "q": 1, "u": 8000, "a": 8000, "ps": "2024-06-01", "pe": "2024-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1033", "num": "1151096-KM", "a": 8240, "d": "2024-05-03", "m": "credit_card", "ref": "04695D", "n": "QuickBooks Payments (credit card) payment; reference = QuickBooks Payment ID"}, {"qb": "1124", "num": "1151102-KM", "a": 8000, "d": "2024-05-27", "m": "ach", "ref": "538-447", "n": "QuickBooks Payments (bank transfer) payment; reference = QuickBooks Payment ID"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='kc.|mc.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('959ddefdc974f384507a19d7783e9e1e','f3ccc0e3b8fa41ab3c8280bdb69243c5','7e1c0c42c0e3df38f214376c9c133bea','b46bd9143560b0f83b65224b8e2dd54c','f3214cd533a8ccb84a91b40f4387c93c')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Kc.', 'Mc.', '1901-01-01', 'kc.|mc.|1901-01-01', 'discharged', v_llc, '2024-05-04', '2024-05-21',
          'Former resident, created from the QuickBooks legacy import. admission 05/04/2024 and moved 05/21/2024 per the QB customer record; QB billed through June 2024.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-05-04', '2024-05-21', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). admission 05/04/2024 and moved 05/21/2024 per the QB customer record; QB billed through June 2024.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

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

QB customer 181 (deleted): admission date 5/4/2024; rate $8,000, private room; QB billing address says "Moved 5/21/2024". QB invoice 1151096 is described as a deposit to be applied to the following service month, plus a 3% online-payment fee passed through. June 2024 was billed and paid after the move. Voided invoices 1151106, 1151113 and 1151119 are not imported.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 16240.0 or (v_out->>'pay_total')::numeric <> 16240.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'line_total')::numeric <> 16240.0 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Kc.Mc. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Kc.Mc. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B05';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'fc8f9bd4-c3dc-5b55-8c22-95a621f1d915';
  v_stay uuid := 'abd107b4-03f2-50d9-a793-793eb9551490';
  v_note uuid := 'f297771d-32d7-520a-86c4-b390700cbf17';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 200';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 5000, "s": "2024-08-19", "e": "2024-11-30", "rt": "monthly", "id": "9e7cb008-81f9-506f-9286-78fab57d6ec6", "n": "Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 200). Private Pay (Full); monthly rate 5,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"leg": "1151122", "num": "1151122-DL", "dt": "2024-08-20", "due": "2024-09-10", "ps": "2024-08-19", "pe": "2024-08-31", "tot": 2096.77, "paid": 2096.77, "wo": 0.0, "st": "paid", "qid": "1332", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151122 (id 1332), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,122)."}, {"leg": "1151123", "num": "1151123-DL", "dt": "2024-08-20", "due": "2024-08-20", "ps": "2024-09-01", "pe": "2024-09-30", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "1333", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151123 (id 1333), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,123)."}, {"leg": "1151126", "num": "1151126-DL", "dt": "2024-09-20", "due": "2024-10-10", "ps": "2024-10-01", "pe": "2024-10-31", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "1382", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151126 (id 1382), billed to Private Pay (Full). Period October 2024 is inferred. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,126)."}, {"leg": "1151129", "num": "1151129-DL", "dt": "2024-10-08", "due": "2024-10-18", "ps": "2024-11-01", "pe": "2024-11-30", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "1458", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1151129 (id 1458), billed to Private Pay (Full). Period November 2024 is inferred: QuickBooks says \"For September\", but September is billed on 1151123 and this invoice is dated 10/08/2024. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,151,129)."}]'::jsonb;
  j_line jsonb := '[{"num": "1151122-DL", "d": "Private Room - With Level of Care - Aug 19-31, 2024 prorated (13/31 x $5,000.00)", "ct": "room_and_board", "q": 1, "u": 2096.77, "a": 2096.77, "ps": "2024-08-19", "pe": "2024-08-31"}, {"num": "1151123-DL", "d": "Private Room - With Level of Care - Sep 2024", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2024-09-01", "pe": "2024-09-30"}, {"num": "1151126-DL", "d": "Private Room - With Level of Care - Oct 2024 (period inferred)", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2024-10-01", "pe": "2024-10-31"}, {"num": "1151129-DL", "d": "Private Room - With Level of Care - Nov 2024 (period inferred; QB line says \"For September\")", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2024-11-01", "pe": "2024-11-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1334", "num": "1151122-DL", "a": 500, "d": "2024-08-20", "m": "check", "ref": "2077", "n": "Same check number 2077 as QB payment 1387 on the same day"}, {"qb": "1376", "num": "1151122-DL", "a": 1596.77, "d": "2024-09-17", "m": "check", "ref": "859309331", "n": ""}, {"qb": "1387", "num": "1151123-DL", "a": 500, "d": "2024-08-20", "m": "check", "ref": "2077", "n": "Same check number 2077 as QB payment 1334 on the same day"}, {"qb": "1386", "num": "1151123-DL", "a": 4500, "d": "2024-08-27", "m": "check", "ref": "2078", "n": ""}, {"qb": "1451", "num": "1151126-DL", "a": 5000, "d": "2024-09-27", "m": "check", "ref": "861195891", "n": ""}, {"qb": "1539", "num": "1151129-DL", "a": 5000, "d": "2024-11-04", "m": "check", "ref": "864626081", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='dg.|lg.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('8bdfecc99bb358ac127be7cb2e0e0716','0acb222109c40378545458aa6722bd0c','92468eae03a82b79536b37f5766c970b')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Dg.', 'Lg.', '1901-01-01', 'dg.|lg.|1901-01-01', 'deceased', v_llc, '2024-08-19', '2024-11-22',
          'Former resident, created from the QuickBooks legacy import. move-in 08/19/2024 and passed away 11/22/2024 per the QB customer notes.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-08-19', '2024-11-22', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 08/19/2024 and passed away 11/22/2024 per the QB customer notes.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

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

QB customer 200: date of admission 08/19/24; rate $5,000, private; passed away 11/22/2024. QB records two $500.00 payments with the same check number 2077 on 08/20/2024 (one on each of the first two invoices). Voided invoices 1151132, 1151136, 1151137 and 1151154 are not imported.',v_llc,false,'app_manager');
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
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 17096.77 or (v_out->>'pay_total')::numeric <> 17096.77
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'line_total')::numeric <> 17096.77 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Dg.Lg. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Dg.Lg. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
