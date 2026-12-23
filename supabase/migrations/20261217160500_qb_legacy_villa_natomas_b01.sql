-- QuickBooks legacy import, Villa Natomas Elderly Care (CRM LLC-0011, home #19): five former residents who are in
-- QuickBooks but not in the CRM. Batch QB-LEGACY-2026-12-LLC0011-P3-B01.
-- Each is a new INACTIVE legacy resident (placeholder initials; real names are filled afterwards by one exact-id update,
-- so they never appear in this public repository; no DOB in QuickBooks, so 1901-01-01 stays), stay history #1 at home #19,
-- one ended Private Pay (Full) profile, and the QuickBooks invoices and payments:
--   C.M.: 4 invoices $14,250.00 (4 lines), 4 payment rows $14,250.00, open balance $0.00.
--   Y.S.: 5 invoices $21,000.00 (5 lines), 5 payment rows $21,000.00, open balance $0.00.
--   J.A.: 2 invoices $4,340.00 (2 lines), 2 payment rows $4,340.00, open balance $0.00.
--   K.O.S.: 24 invoices $81,074.82 (30 lines), 24 payment rows $81,074.82, open balance $0.00.
--   H.G.: 13 invoices $88,505.24 (13 lines), 11 payment rows $76,533.24, write-offs $11,972.00, open balance $0.00.
-- Left out: three $0.00 invoices; two former residents whose only invoices were cleared by QuickBooks "adjust balance for
-- deletion" credit memos (held for the accountant). Two invoices of H.G. are recorded as write-offs (QuickBooks wrote them
-- off to Allowance for Bad Debts); no cash is recorded for them.
-- Nothing here bills, schedules or emails. No assignment, bed or occupancy row. Each block is guarded and all-or-nothing:
-- any existing id, name fingerprint, invoice number or QuickBooks payment id, or any post-check mismatch, rolls that block
-- back with a WARNING (never fails the deploy; re-running writes nothing). Proof: local Postgres 16 runs (b01/migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B01';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '8d1adbc4-6800-54fd-8355-27ffe002ec14';
  v_stay uuid := 'f829cba1-640c-533a-876c-d87129f341fb';
  v_bp uuid := 'e5c8c744-4fe7-5b9c-8df7-98eb450c9e8e';
  v_pa uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';
  v_cu uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 2';
  j_inv jsonb := '[{"leg": "60001", "num": "60001-CM", "dt": "2021-01-21", "due": "2021-02-01", "ps": "2021-02-01", "pe": "2021-02-28", "tot": 4500, "paid": 4500, "wo": 0, "st": "paid", "qid": "2", "lf": false, "ln": "QB invoice 60001 (id 2). Paid in full in QuickBooks."}, {"leg": "60002", "num": "60002-CM", "dt": "2021-02-20", "due": "2021-03-01", "ps": "2021-03-01", "pe": "2021-03-31", "tot": 4500, "paid": 4500, "wo": 0, "st": "paid", "qid": "3", "lf": false, "ln": "QB invoice 60002 (id 3). Paid in full in QuickBooks."}, {"leg": "60006", "num": "60006-CM", "dt": "2021-03-20", "due": "2021-04-01", "ps": "2021-04-01", "pe": "2021-04-30", "tot": 4500, "paid": 4500, "wo": 0, "st": "paid", "qid": "7", "lf": false, "ln": "QB invoice 60006 (id 7). Paid in full in QuickBooks."}, {"leg": "60012", "num": "60012-CM", "dt": "2021-04-17", "due": "2021-05-01", "ps": "2021-05-01", "pe": "2021-05-05", "tot": 750, "paid": 750, "wo": 0, "st": "paid", "qid": "13", "lf": false, "ln": "QB invoice 60012 (id 13). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"leg": "60001", "d": "Private Room - With Level of Care - Feb 1-28, 2021", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2021-02-01", "pe": "2021-02-28"}, {"leg": "60002", "d": "Private Room - With Level of Care - Mar 1-31, 2021", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2021-03-01", "pe": "2021-03-31"}, {"leg": "60006", "d": "Private Room - With Level of Care - Apr 1-30, 2021", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2021-04-01", "pe": "2021-04-30"}, {"leg": "60012", "d": "Private Room - With Level of Care - May 1-5, 2021 (prorated; discharged 05/05/2021 per QB invoice note)", "ct": "room_and_board", "q": 1, "u": 750, "a": 750, "ps": "2021-05-01", "pe": "2021-05-05"}]'::jsonb;
  j_pay jsonb := '[{"qb": "398", "leg": "60001", "a": 4500, "d": "2021-05-01", "m": "other", "ref": "", "n": "One QuickBooks payment of $14,250.00 dated 05/01/2021 to Undeposited Funds, applied to 4 invoices; QuickBooks records no payment method; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "398", "leg": "60002", "a": 4500, "d": "2021-05-01", "m": "other", "ref": "", "n": "One QuickBooks payment of $14,250.00 dated 05/01/2021 to Undeposited Funds, applied to 4 invoices; QuickBooks records no payment method; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "398", "leg": "60006", "a": 4500, "d": "2021-05-01", "m": "other", "ref": "", "n": "One QuickBooks payment of $14,250.00 dated 05/01/2021 to Undeposited Funds, applied to 4 invoices; QuickBooks records no payment method; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "398", "leg": "60012", "a": 750, "d": "2021-05-01", "m": "other", "ref": "", "n": "One QuickBooks payment of $14,250.00 dated 05/01/2021 to Undeposited Funds, applied to 4 invoices; QuickBooks records no payment method; entered in QuickBooks 10/18/2023 (catch-up entry)"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='c.|m.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('e8ba6a6ff3c2dfe280056b44d45a3ac5')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'C.', 'M.', '1901-01-01', 'c.|m.|1901-01-01', 'discharged', v_llc, '2021-02-01', '2021-05-05',
          'Former resident, created from the QuickBooks legacy import. move-in 02/01/2021 = first billed day (QB invoice 60001, Feb 1-28 2021); discharged 05/05/2021 per the note on QB invoice 60012.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2021-02-01', '2021-05-05', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 02/01/2021 = first billed day (QB invoice 60001, Feb 1-28 2021); discharged 05/05/2021 per the note on QB invoice 60012.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Full Private Pay)', 'private_pay_full_private_pay', 'private_pay', 'monthly', 4500, 'net_15', '2021-02-01', '2021-05-05', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 2). Private pay; monthly rate 4,500.00. Never billed by the CRM.');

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
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 14250 or (v_out->>'pay_total')::numeric <> 14250
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'line_total')::numeric <> 14250 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import C.M. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import C.M. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B01';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'ce64c34b-d841-59d2-a02e-eaa1ab8adfc5';
  v_stay uuid := 'c94b9dca-da50-5db5-839c-2e25b655b4ce';
  v_bp uuid := '9ebb9aa7-1b35-5201-b190-c96c8f42f9d1';
  v_pa uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';
  v_cu uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 3';
  j_inv jsonb := '[{"leg": "60003", "num": "60003-YS", "dt": "2021-02-20", "due": "2021-03-01", "ps": "2021-02-09", "pe": "2021-02-28", "tot": 3000, "paid": 3000, "wo": 0, "st": "paid", "qid": "4", "lf": false, "ln": "QB invoice 60003 (id 4). Paid in full in QuickBooks."}, {"leg": "60004", "num": "60004-YS", "dt": "2021-02-20", "due": "2021-03-01", "ps": "2021-03-01", "pe": "2021-03-31", "tot": 4500, "paid": 4500, "wo": 0, "st": "paid", "qid": "5", "lf": false, "ln": "QB invoice 60004 (id 5). Paid in full in QuickBooks."}, {"leg": "60007", "num": "60007-YS", "dt": "2021-03-20", "due": "2021-04-01", "ps": "2021-04-01", "pe": "2021-04-30", "tot": 4500, "paid": 4500, "wo": 0, "st": "paid", "qid": "8", "lf": false, "ln": "QB invoice 60007 (id 8). Paid in full in QuickBooks."}, {"leg": "60013", "num": "60013-YS", "dt": "2021-04-17", "due": "2021-05-01", "ps": "2021-05-01", "pe": "2021-05-31", "tot": 4500, "paid": 4500, "wo": 0, "st": "paid", "qid": "14", "lf": false, "ln": "QB invoice 60013 (id 14). Paid in full in QuickBooks."}, {"leg": "60015", "num": "60015-YS", "dt": "2021-05-20", "due": "2021-06-01", "ps": "2021-06-01", "pe": "2021-06-30", "tot": 4500, "paid": 4500, "wo": 0, "st": "paid", "qid": "16", "lf": false, "ln": "QB invoice 60015 (id 16). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"leg": "60003", "d": "Shared Room - With Level of Care - Feb 9-28, 2021 (prorated)", "ct": "room_and_board", "q": 1, "u": 3000, "a": 3000, "ps": "2021-02-09", "pe": "2021-02-28"}, {"leg": "60004", "d": "Shared Room - With Level of Care - Mar 1-31, 2021", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2021-03-01", "pe": "2021-03-31"}, {"leg": "60007", "d": "Shared Room - With Level of Care - Apr 1-30, 2021", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2021-04-01", "pe": "2021-04-30"}, {"leg": "60013", "d": "Shared Room - With Level of Care - May 1-31, 2021", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2021-05-01", "pe": "2021-05-31"}, {"leg": "60015", "d": "Private Room - With Level of Care - Jun 1-30, 2021", "ct": "room_and_board", "q": 1, "u": 4500, "a": 4500, "ps": "2021-06-01", "pe": "2021-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "440", "leg": "60003", "a": 3000, "d": "2021-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $21,000.00 dated 12/31/2021 to Undeposited Funds (QB memo: up to date according to sheets 2021), applied to 5 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "440", "leg": "60004", "a": 4500, "d": "2021-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $21,000.00 dated 12/31/2021 to Undeposited Funds (QB memo: up to date according to sheets 2021), applied to 5 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "440", "leg": "60007", "a": 4500, "d": "2021-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $21,000.00 dated 12/31/2021 to Undeposited Funds (QB memo: up to date according to sheets 2021), applied to 5 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "440", "leg": "60013", "a": 4500, "d": "2021-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $21,000.00 dated 12/31/2021 to Undeposited Funds (QB memo: up to date according to sheets 2021), applied to 5 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "440", "leg": "60015", "a": 4500, "d": "2021-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $21,000.00 dated 12/31/2021 to Undeposited Funds (QB memo: up to date according to sheets 2021), applied to 5 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='y.|s.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('c909a630b04416a4fadeee103ac635d5')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Y.', 'S.', '1901-01-01', 'y.|s.|1901-01-01', 'discharged', v_llc, '2021-02-09', '2021-06-30',
          'Former resident, created from the QuickBooks legacy import. move-in 02/09/2021 per QB invoice 60003 (prorated Feb 9-28 2021); last billed day 06/30/2021 (QB invoice 60015) - discharge date inferred from billing.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2021-02-09', '2021-06-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 02/09/2021 per QB invoice 60003 (prorated Feb 9-28 2021); last billed day 06/30/2021 (QB invoice 60015) - discharge date inferred from billing.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Full Private Pay)', 'private_pay_full_private_pay', 'private_pay', 'monthly', 4500, 'net_15', '2021-02-09', '2021-06-30', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 3). Private pay; monthly rate 4,500.00. Never billed by the CRM.');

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
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 21000 or (v_out->>'pay_total')::numeric <> 21000
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'line_total')::numeric <> 21000 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Y.S. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Y.S. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B01';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := '67d38429-2b95-530e-b4e3-1cb3767afc31';
  v_stay uuid := 'e20e7cd4-62e5-55d4-8b08-b6fea81acc78';
  v_bp uuid := '6fb1c581-7ae4-55ff-8eec-839e82b4a6ec';
  v_pa uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';
  v_cu uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 6';
  j_inv jsonb := '[{"leg": "60010", "num": "60010-JA", "dt": "2021-03-20", "due": "2021-04-01", "ps": "2021-02-01", "pe": "2021-02-28", "tot": 2660, "paid": 2660, "wo": 0, "st": "paid", "qid": "11", "lf": false, "ln": "QB invoice 60010 (id 11). Paid in full in QuickBooks."}, {"leg": "60011", "num": "60011-JA", "dt": "2021-03-20", "due": "2021-04-01", "ps": "2021-03-01", "pe": "2021-03-31", "tot": 1680, "paid": 1680, "wo": 0, "st": "paid", "qid": "12", "lf": false, "ln": "QB invoice 60011 (id 12). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"leg": "60010", "d": "Shared Room - Feb 2021 (QB memo: Feb; amount as billed, days not stated)", "ct": "room_and_board", "q": 1, "u": 2660, "a": 2660, "ps": "2021-02-01", "pe": "2021-02-28"}, {"leg": "60011", "d": "Shared Room - Mar 2021 (QB memo: March; amount as billed, days not stated)", "ct": "room_and_board", "q": 1, "u": 1680, "a": 1680, "ps": "2021-03-01", "pe": "2021-03-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "444", "leg": "60010", "a": 2660, "d": "2021-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $4,340.00 dated 12/31/2021 to Undeposited Funds (QB memo: up to date according to 2021 sheets), applied to 2 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}, {"qb": "444", "leg": "60011", "a": 1680, "d": "2021-12-31", "m": "other", "ref": "", "n": "One QuickBooks payment of $4,340.00 dated 12/31/2021 to Undeposited Funds (QB memo: up to date according to 2021 sheets), applied to 2 invoices; no payment method; entered in QuickBooks 12/07/2023 (catch-up entry)"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='j.|a.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('76d111a73d0438d31a219fa6778199b9')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'J.', 'A.', '1901-01-01', 'j.|a.|1901-01-01', 'discharged', v_llc, '2021-02-01', '2021-03-31',
          'Former resident, created from the QuickBooks legacy import. stay dates INFERRED from the two QuickBooks invoices (memo Feb and March 2021, amounts are partial months, exact days not recorded).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2021-02-01', '2021-03-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). stay dates INFERRED from the two QuickBooks invoices (memo Feb and March 2021, amounts are partial months, exact days not recorded).');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Full Private Pay)', 'private_pay_full_private_pay', 'private_pay', 'monthly', null, 'net_15', '2021-02-01', '2021-03-31', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 6). Private pay; no fixed monthly rate in QuickBooks (two partial-month invoices). Never billed by the CRM.');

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
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 4340 or (v_out->>'pay_total')::numeric <> 4340
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'line_total')::numeric <> 4340 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import J.A. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import J.A. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B01';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'ce61cb68-0ffd-5549-ab1c-78fdf00ce88b';
  v_stay uuid := '896c578d-1ea9-5d1c-8a34-d10ddbab98c2';
  v_bp uuid := '2c5c3c34-6040-5c56-84f9-846de0fc516d';
  v_pa uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';
  v_cu uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 4';
  j_inv jsonb := '[{"leg": "60008", "num": "60008-KOS", "dt": "2021-03-20", "due": "2021-04-01", "ps": "2021-04-01", "pe": "2021-04-30", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "9", "lf": false, "ln": "QB invoice 60008 (id 9). Paid in full in QuickBooks."}, {"leg": "60014", "num": "60014-KOS", "dt": "2021-04-17", "due": "2021-05-01", "ps": "2021-05-01", "pe": "2021-05-31", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "15", "lf": false, "ln": "QB invoice 60014 (id 15). Paid in full in QuickBooks."}, {"leg": "60016", "num": "60016-KOS", "dt": "2021-05-20", "due": "2021-06-01", "ps": "2021-06-01", "pe": "2021-06-30", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "17", "lf": false, "ln": "QB invoice 60016 (id 17). Paid in full in QuickBooks."}, {"leg": "60030", "num": "60030-KOS", "dt": "2021-06-20", "due": "2021-07-01", "ps": "2021-07-01", "pe": "2021-07-31", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "31", "lf": false, "ln": "QB invoice 60030 (id 31). Paid in full in QuickBooks. QB memo says June 1-31, 2021; June is QB invoice 60016, so the period is taken as July 2021."}, {"leg": "60035", "num": "60035-KOS", "dt": "2021-07-20", "due": "2021-08-01", "ps": "2021-08-01", "pe": "2021-08-31", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "36", "lf": false, "ln": "QB invoice 60035 (id 36). Paid in full in QuickBooks."}, {"leg": "1000000", "num": "1000000-KOS", "dt": "2021-08-20", "due": "2021-09-01", "ps": "2021-09-01", "pe": "2021-09-30", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "49", "lf": false, "ln": "QB invoice 1000000 (id 49). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,000,000)."}, {"leg": "1000001", "num": "1000001-KOS", "dt": "2021-09-22", "due": "2021-10-01", "ps": "2021-10-01", "pe": "2021-10-31", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "65", "lf": false, "ln": "QB invoice 1000001 (id 65). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,000,001)."}, {"leg": "1000002", "num": "1000002-KOS", "dt": "2021-10-22", "due": "2021-11-01", "ps": "2021-11-01", "pe": "2021-11-30", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "78", "lf": false, "ln": "QB invoice 1000002 (id 78). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,000,002)."}, {"leg": "1000003", "num": "1000003-KOS", "dt": "2021-11-24", "due": "2021-12-24", "ps": "2021-12-01", "pe": "2021-12-31", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "101", "lf": false, "ln": "QB invoice 1000003 (id 101). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,000,003)."}, {"leg": "269000", "num": "269000-KOS", "dt": "2021-12-26", "due": "2022-01-01", "ps": "2022-01-01", "pe": "2022-01-31", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "116", "lf": false, "ln": "QB invoice 269000 (id 116). Paid in full in QuickBooks. QuickBooks shows the number with commas (269,000)."}, {"leg": "269001", "num": "269001-KOS", "dt": "2022-01-20", "due": "2022-02-01", "ps": "2022-02-01", "pe": "2022-02-28", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "129", "lf": false, "ln": "QB invoice 269001 (id 129). Paid in full in QuickBooks. QuickBooks shows the number with commas (269,001)."}, {"leg": "269002", "num": "269002-KOS", "dt": "2022-02-22", "due": "2022-03-01", "ps": "2022-03-01", "pe": "2022-03-31", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "144", "lf": false, "ln": "QB invoice 269002 (id 144). Paid in full in QuickBooks. QuickBooks shows the number with commas (269,002)."}, {"leg": "269003", "num": "269003-KOS", "dt": "2022-03-22", "due": "2022-04-01", "ps": "2022-04-01", "pe": "2022-04-30", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "160", "lf": false, "ln": "QB invoice 269003 (id 160). Paid in full in QuickBooks. QuickBooks shows the number with commas (269,003)."}, {"leg": "269004", "num": "269004-KOS", "dt": "2022-04-22", "due": "2022-05-01", "ps": "2022-05-01", "pe": "2022-05-31", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "173", "lf": false, "ln": "QB invoice 269004 (id 173). Paid in full in QuickBooks. QuickBooks shows the number with commas (269,004)."}, {"leg": "269005", "num": "269005-KOS", "dt": "2022-05-26", "due": "2022-06-01", "ps": "2022-06-01", "pe": "2022-06-30", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "183", "lf": false, "ln": "QB invoice 269005 (id 183). Paid in full in QuickBooks. QuickBooks shows the number with commas (269,005)."}, {"leg": "269006", "num": "269006-KOS", "dt": "2022-06-26", "due": "2022-07-01", "ps": "2022-07-01", "pe": "2022-07-31", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "193", "lf": false, "ln": "QB invoice 269006 (id 193). Paid in full in QuickBooks. QuickBooks shows the number with commas (269,006)."}, {"leg": "269007", "num": "269007-KOS", "dt": "2022-07-26", "due": "2022-08-01", "ps": "2022-08-01", "pe": "2022-08-31", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "200", "lf": false, "ln": "QB invoice 269007 (id 200). Paid in full in QuickBooks. QuickBooks shows the number with commas (269,007)."}, {"leg": "269008", "num": "269008-KOS", "dt": "2022-08-24", "due": "2022-09-01", "ps": "2022-09-01", "pe": "2022-09-30", "tot": 3507.96, "paid": 3507.96, "wo": 0, "st": "paid", "qid": "204", "lf": false, "ln": "QB invoice 269008 (id 204). Paid in full in QuickBooks. QuickBooks shows the number with commas (269,008)."}, {"leg": "269010", "num": "269010-KOS", "dt": "2022-10-23", "due": "2022-11-01", "ps": "2022-11-01", "pe": "2022-11-30", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "211", "lf": false, "ln": "QB invoice 269010 (id 211). Paid in full in QuickBooks. QuickBooks shows the number with commas (269,010)."}, {"leg": "269011", "num": "269011-KOS", "dt": "2022-11-17", "due": "2022-12-01", "ps": "2022-12-01", "pe": "2022-12-31", "tot": 3500, "paid": 3500, "wo": 0, "st": "paid", "qid": "215", "lf": false, "ln": "QB invoice 269011 (id 215). Paid in full in QuickBooks. QuickBooks shows the number with commas (269,011)."}, {"leg": "269012", "num": "269012-KOS", "dt": "2022-12-15", "due": "2023-01-01", "ps": "2023-01-01", "pe": "2023-01-31", "tot": 3600, "paid": 3600, "wo": 0, "st": "paid", "qid": "228", "lf": true, "ln": "QB invoice 269012 (id 228). Paid in full in QuickBooks. QuickBooks shows the number with commas (269,012)."}, {"leg": "269013", "num": "269013-KOS", "dt": "2023-01-20", "due": "2023-02-01", "ps": "2023-02-01", "pe": "2023-02-28", "tot": 3538.93, "paid": 3538.93, "wo": 0, "st": "paid", "qid": "244", "lf": false, "ln": "QB invoice 269013 (id 244). Paid in full in QuickBooks. QuickBooks shows the number with commas (269,013)."}, {"leg": "269014", "num": "269014-KOS", "dt": "2023-02-16", "due": "2023-03-01", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 3539, "paid": 3539, "wo": 0, "st": "paid", "qid": "252", "lf": false, "ln": "QB invoice 269014 (id 252). Paid in full in QuickBooks. QuickBooks shows the number with commas (269,014)."}, {"leg": "269015", "num": "269015-KOS", "dt": "2023-03-17", "due": "2023-04-01", "ps": "2023-04-01", "pe": "2023-04-03", "tot": 388.93, "paid": 388.93, "wo": 0, "st": "paid", "qid": "259", "lf": false, "ln": "QB invoice 269015 (id 259). Paid in full in QuickBooks. QuickBooks shows the number with commas (269,015)."}]'::jsonb;
  j_line jsonb := '[{"leg": "60008", "d": "Private Room - With Level of Care - Apr 1-30, 2021", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2021-04-01", "pe": "2021-04-30"}, {"leg": "60014", "d": "Private Room - With Level of Care - May 1-31, 2021", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2021-05-01", "pe": "2021-05-31"}, {"leg": "60016", "d": "Private Room - With Level of Care - Jun 1-30, 2021", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2021-06-01", "pe": "2021-06-30"}, {"leg": "60030", "d": "Private Room - With Level of Care - Jul 1-31, 2021 (QB memo says \"June 1-31, 2021\"; June is already QB invoice 60016, so this is July)", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2021-07-01", "pe": "2021-07-31"}, {"leg": "60035", "d": "Private Room - With Level of Care - Aug 1-31, 2021", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2021-08-01", "pe": "2021-08-31"}, {"leg": "1000000", "d": "Private Room - With Level of Care - Sep 1-30, 2021", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2021-09-01", "pe": "2021-09-30"}, {"leg": "1000001", "d": "Private Room - With Level of Care - Oct 1-31, 2021", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2021-10-01", "pe": "2021-10-31"}, {"leg": "1000002", "d": "Private Room - With Level of Care - Nov 1-30, 2021", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2021-11-01", "pe": "2021-11-30"}, {"leg": "1000003", "d": "Private Room - With Level of Care - Dec 1-31, 2021", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2021-12-01", "pe": "2021-12-31"}, {"leg": "269000", "d": "Private Room - With Level of Care - Jan 1-31, 2022", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2022-01-01", "pe": "2022-01-31"}, {"leg": "269001", "d": "Private Room - With Level of Care - Feb 1-28, 2022", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2022-02-01", "pe": "2022-02-28"}, {"leg": "269002", "d": "Private Room - With Level of Care - Mar 1-31, 2022", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2022-03-01", "pe": "2022-03-31"}, {"leg": "269003", "d": "Private Room - With Level of Care - Apr 1-30, 2022", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2022-04-01", "pe": "2022-04-30"}, {"leg": "269004", "d": "Private Room - With Level of Care - May 1-31, 2022", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2022-05-01", "pe": "2022-05-31"}, {"leg": "269005", "d": "Private Room - With Level of Care - Jun 1-30, 2022", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2022-06-01", "pe": "2022-06-30"}, {"leg": "269006", "d": "Private Room - With Level of Care - Jul 1-31, 2022", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2022-07-01", "pe": "2022-07-31"}, {"leg": "269007", "d": "Private Room - With Level of Care - Aug 1-31, 2022", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2022-08-01", "pe": "2022-08-31"}, {"leg": "269008", "d": "Private Room - With Level of Care - Sep 1-30, 2022", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2022-09-01", "pe": "2022-09-30"}, {"leg": "269008", "d": "Medication Co-pay (QB line)", "ct": "prescription_copay", "q": 1, "u": 7.96, "a": 7.96, "ps": "2022-09-01", "pe": "2022-09-30"}, {"leg": "269010", "d": "Private Room - With Level of Care - Nov 1-30, 2022", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2022-11-01", "pe": "2022-11-30"}, {"leg": "269011", "d": "Private Room - With Level of Care - Dec 1-31, 2022", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2022-12-01", "pe": "2022-12-31"}, {"leg": "269012", "d": "Private Room - With Level of Care - Jan 1-31, 2023", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2023-01-01", "pe": "2023-01-31"}, {"leg": "269012", "d": "Late payment fee (QB line)", "ct": "manual_charge", "q": 1, "u": 100, "a": 100, "ps": "2023-01-01", "pe": "2023-01-31"}, {"leg": "269013", "d": "Private Room - With Level of Care - Feb 1-28, 2023", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2023-02-01", "pe": "2023-02-28"}, {"leg": "269013", "d": "Pull-ups (QB line)", "ct": "other", "q": 1, "u": 26.93, "a": 26.93, "ps": "2023-02-01", "pe": "2023-02-28"}, {"leg": "269013", "d": "Co pay (QB line)", "ct": "prescription_copay", "q": 1, "u": 12, "a": 12, "ps": "2023-02-01", "pe": "2023-02-28"}, {"leg": "269014", "d": "Private Room - With Level of Care - Mar 1-31, 2023", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2023-03-01", "pe": "2023-03-31"}, {"leg": "269014", "d": "Unpaid portion from QB invoice 269,013 (QB line, as billed)", "ct": "other", "q": 1, "u": 39, "a": 39, "ps": "2023-03-01", "pe": "2023-03-31"}, {"leg": "269015", "d": "Private Room - With Level of Care - Apr 1-3, 2023 (prorated, last billed days)", "ct": "room_and_board", "q": 1, "u": 350, "a": 350, "ps": "2023-04-01", "pe": "2023-04-03"}, {"leg": "269015", "d": "Amount owed from February (QB line, as billed)", "ct": "other", "q": 1, "u": 38.93, "a": 38.93, "ps": "2023-04-01", "pe": "2023-04-03"}]'::jsonb;
  j_pay jsonb := '[{"qb": "397", "leg": "60008", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "60014", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "60016", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "60030", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "60035", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "1000000", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "1000001", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "1000002", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "1000003", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "269000", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "269001", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "269002", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "269003", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "269004", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "269005", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "269006", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "269007", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "269008", "a": 3507.96, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "269010", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "269011", "a": 3500, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "269012", "a": 3600, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "269013", "a": 3538.93, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "269014", "a": 3539, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}, {"qb": "397", "leg": "269015", "a": 388.93, "d": "2023-04-01", "m": "check", "ref": "", "n": "One QuickBooks check payment of $81,074.82 dated 04/01/2023 to Undeposited Funds, applied to 24 invoices; no check number recorded; entered in QuickBooks 10/18/2023 (catch-up entry)"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='k.o.|s.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('8d6e6461f497008ce5cf0287a984684c','ba9c48c5636bbf45030000ddaa64b979','90dbaefda03b8aa7c1ca3f94b1840032','f24923cec7a8b4491443543be9707756','51251ed28189cab84182349dd18e112d')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'K.O.', 'S.', '1901-01-01', 'k.o.|s.|1901-01-01', 'discharged', v_llc, '2021-04-01', '2023-04-03',
          'Former resident, created from the QuickBooks legacy import. first billed day 04/01/2021 (QB invoice 60008) and last billed day 04/03/2023 (QB invoice 269,015, Apr 1-3 2023) - stay dates inferred from billing; QuickBooks lists her under Retired Accounts.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2021-04-01', '2023-04-03', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). first billed day 04/01/2021 (QB invoice 60008) and last billed day 04/03/2023 (QB invoice 269,015, Apr 1-3 2023) - stay dates inferred from billing; QuickBooks lists her under Retired Accounts.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Full Private Pay)', 'private_pay_full_private_pay', 'private_pay', 'monthly', 3500, 'net_15', '2021-04-01', '2023-04-03', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 4). Private pay; monthly rate 3,500.00. Never billed by the CRM.');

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
  if (v_out->>'inv_count')::int <> 24 or (v_out->>'inv_total')::numeric <> 81074.82 or (v_out->>'pay_total')::numeric <> 81074.82
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'line_total')::numeric <> 81074.82 or (v_out->>'line_count')::int <> 30 or (v_out->>'pay_count')::int <> 24
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import K.O.S. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import K.O.S. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0011-P3-B01';
  v_llc text := 'LLC-0011';
  v_fac uuid := 'f2f884b9-b5cd-47d3-aa70-04e5ab50284f';
  v_res uuid := 'e186d3ac-8e23-5a82-a1f4-94d04f8555a4';
  v_stay uuid := '8bee1513-6b63-5abd-b158-bcaae60a7212';
  v_bp uuid := 'b32ad53f-52b6-5236-b3fc-ca1e35ab41fb';
  v_pa uuid := '4c9964f7-ab4c-4dd0-be7d-dc6208a7d629';
  v_cu uuid := '7cab6557-29e6-4925-8565-04dc07ee9558';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Villa Natomas Elderly Care QB customer 7';
  j_inv jsonb := '[{"leg": "60017", "num": "60017-HG", "dt": "2021-05-20", "due": "2021-06-01", "ps": "2021-05-10", "pe": "2021-05-31", "tot": 4972, "paid": 0, "wo": 4972, "st": "write_off", "qid": "18", "lf": false, "ln": "QB invoice 60017 (id 18). Written off in QuickBooks 12/07/2023 to Allowance for Bad Debts (QB payment 434, $11,972.00 over QB invoices 60017 and 60027); no cash received."}, {"leg": "60027", "num": "60027-HG", "dt": "2021-06-20", "due": "2021-07-01", "ps": "2021-07-01", "pe": "2021-07-31", "tot": 7000, "paid": 0, "wo": 7000, "st": "write_off", "qid": "28", "lf": false, "ln": "QB invoice 60027 (id 28). Written off in QuickBooks 12/07/2023 to Allowance for Bad Debts (QB payment 434, $11,972.00 over QB invoices 60017 and 60027); no cash received."}, {"leg": "1100000", "num": "1100000-HG", "dt": "2021-08-20", "due": "2021-09-01", "ps": "2021-09-01", "pe": "2021-09-30", "tot": 7000, "paid": 7000, "wo": 0, "st": "paid", "qid": "50", "lf": false, "ln": "QB invoice 1100000 (id 50). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,100,000)."}, {"leg": "1100001", "num": "1100001-HG", "dt": "2021-09-22", "due": "2021-10-01", "ps": "2021-10-01", "pe": "2021-10-31", "tot": 7000, "paid": 7000, "wo": 0, "st": "paid", "qid": "66", "lf": false, "ln": "QB invoice 1100001 (id 66). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,100,001)."}, {"leg": "1100002", "num": "1100002-HG", "dt": "2021-10-22", "due": "2021-11-01", "ps": "2021-11-01", "pe": "2021-11-30", "tot": 7000, "paid": 7000, "wo": 0, "st": "paid", "qid": "79", "lf": false, "ln": "QB invoice 1100002 (id 79). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,100,002)."}, {"leg": "1100003", "num": "1100003-HG", "dt": "2021-11-24", "due": "2021-12-24", "ps": "2021-12-01", "pe": "2021-12-31", "tot": 7000, "paid": 7000, "wo": 0, "st": "paid", "qid": "102", "lf": false, "ln": "QB invoice 1100003 (id 102). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,100,003)."}, {"leg": "270000", "num": "270000-HG", "dt": "2021-12-26", "due": "2022-01-01", "ps": "2022-01-01", "pe": "2022-01-31", "tot": 7000, "paid": 7000, "wo": 0, "st": "paid", "qid": "117", "lf": false, "ln": "QB invoice 270000 (id 117). Paid in full in QuickBooks. QuickBooks shows the number with commas (270,000)."}, {"leg": "270001", "num": "270001-HG", "dt": "2022-01-20", "due": "2022-02-01", "ps": "2022-02-01", "pe": "2022-02-28", "tot": 7000, "paid": 7000, "wo": 0, "st": "paid", "qid": "130", "lf": false, "ln": "QB invoice 270001 (id 130). Paid in full in QuickBooks. QuickBooks shows the number with commas (270,001)."}, {"leg": "270002", "num": "270002-HG", "dt": "2022-02-22", "due": "2022-03-01", "ps": "2022-03-01", "pe": "2022-03-31", "tot": 7000, "paid": 7000, "wo": 0, "st": "paid", "qid": "145", "lf": false, "ln": "QB invoice 270002 (id 145). Paid in full in QuickBooks. QuickBooks shows the number with commas (270,002)."}, {"leg": "270003", "num": "270003-HG", "dt": "2022-03-22", "due": "2022-04-01", "ps": "2022-04-01", "pe": "2022-04-30", "tot": 7000, "paid": 7000, "wo": 0, "st": "paid", "qid": "161", "lf": false, "ln": "QB invoice 270003 (id 161). Paid in full in QuickBooks. QuickBooks shows the number with commas (270,003)."}, {"leg": "270004", "num": "270004-HG", "dt": "2022-04-22", "due": "2022-05-01", "ps": "2022-05-01", "pe": "2022-05-31", "tot": 7000, "paid": 7000, "wo": 0, "st": "paid", "qid": "174", "lf": false, "ln": "QB invoice 270004 (id 174). Paid in full in QuickBooks. QuickBooks shows the number with commas (270,004)."}, {"leg": "270005", "num": "270005-HG", "dt": "2022-05-26", "due": "2022-06-01", "ps": "2022-06-01", "pe": "2022-06-30", "tot": 7000, "paid": 7000, "wo": 0, "st": "paid", "qid": "184", "lf": false, "ln": "QB invoice 270005 (id 184). Paid in full in QuickBooks. QuickBooks shows the number with commas (270,005)."}, {"leg": "270006", "num": "270006-HG", "dt": "2022-06-26", "due": "2022-07-01", "ps": "2022-07-01", "pe": "2022-07-28", "tot": 6533.24, "paid": 6533.24, "wo": 0, "st": "paid", "qid": "194", "lf": false, "ln": "QB invoice 270006 (id 194). Paid in full in QuickBooks. QuickBooks shows the number with commas (270,006)."}]'::jsonb;
  j_line jsonb := '[{"leg": "60017", "d": "Private Room - With Level of Care - May 10-31, 2021 (prorated)", "ct": "room_and_board", "q": 1, "u": 4972, "a": 4972, "ps": "2021-05-10", "pe": "2021-05-31"}, {"leg": "60027", "d": "Private Room - With Level of Care - Jul 1-31, 2021", "ct": "room_and_board", "q": 1, "u": 7000, "a": 7000, "ps": "2021-07-01", "pe": "2021-07-31"}, {"leg": "1100000", "d": "Private Room - With Level of Care - Sep 1-30, 2021", "ct": "room_and_board", "q": 1, "u": 7000, "a": 7000, "ps": "2021-09-01", "pe": "2021-09-30"}, {"leg": "1100001", "d": "Private Room - With Level of Care - Oct 1-31, 2021", "ct": "room_and_board", "q": 1, "u": 7000, "a": 7000, "ps": "2021-10-01", "pe": "2021-10-31"}, {"leg": "1100002", "d": "Private Room - With Level of Care - Nov 1-30, 2021", "ct": "room_and_board", "q": 1, "u": 7000, "a": 7000, "ps": "2021-11-01", "pe": "2021-11-30"}, {"leg": "1100003", "d": "Private Room - With Level of Care - Dec 1-31, 2021", "ct": "room_and_board", "q": 1, "u": 7000, "a": 7000, "ps": "2021-12-01", "pe": "2021-12-31"}, {"leg": "270000", "d": "Private Room - With Level of Care - Jan 1-31, 2022", "ct": "room_and_board", "q": 1, "u": 7000, "a": 7000, "ps": "2022-01-01", "pe": "2022-01-31"}, {"leg": "270001", "d": "Private Room - With Level of Care - Feb 1-28, 2022", "ct": "room_and_board", "q": 1, "u": 7000, "a": 7000, "ps": "2022-02-01", "pe": "2022-02-28"}, {"leg": "270002", "d": "Private Room - With Level of Care - Mar 1-31, 2022", "ct": "room_and_board", "q": 1, "u": 7000, "a": 7000, "ps": "2022-03-01", "pe": "2022-03-31"}, {"leg": "270003", "d": "Private Room - With Level of Care - Apr 1-30, 2022", "ct": "room_and_board", "q": 1, "u": 7000, "a": 7000, "ps": "2022-04-01", "pe": "2022-04-30"}, {"leg": "270004", "d": "Private Room - With Level of Care - May 1-31, 2022", "ct": "room_and_board", "q": 1, "u": 7000, "a": 7000, "ps": "2022-05-01", "pe": "2022-05-31"}, {"leg": "270005", "d": "Private Room - With Level of Care - Jun 1-30, 2022", "ct": "room_and_board", "q": 1, "u": 7000, "a": 7000, "ps": "2022-06-01", "pe": "2022-06-30"}, {"leg": "270006", "d": "Private Room - With Level of Care - Jul 1-28, 2022 (last billed days)", "ct": "room_and_board", "q": 1, "u": 6533.24, "a": 6533.24, "ps": "2022-07-01", "pe": "2022-07-28"}]'::jsonb;
  j_pay jsonb := '[{"qb": "57", "leg": "1100000", "a": 7000, "d": "2021-09-07", "m": "ach", "ref": "app9e679", "n": "QuickBooks Payments (bank) payment, deposited to checking by the QuickBooks Payments deposit; reference = QuickBooks Payment ID"}, {"qb": "72", "leg": "1100001", "a": 7000, "d": "2021-10-05", "m": "ach", "ref": "apssphfr", "n": "QuickBooks Payments (bank) payment, deposited to checking by the QuickBooks Payments deposit; reference = QuickBooks Payment ID"}, {"qb": "91", "leg": "1100002", "a": 7000, "d": "2021-11-05", "m": "ach", "ref": "apwj3cu9", "n": "QuickBooks Payments (bank) payment, deposited to checking by the QuickBooks Payments deposit; reference = QuickBooks Payment ID"}, {"qb": "110", "leg": "1100003", "a": 7000, "d": "2021-12-04", "m": "ach", "ref": "aq035ywf", "n": "QuickBooks Payments (bank) payment, deposited to checking by the QuickBooks Payments deposit; reference = QuickBooks Payment ID"}, {"qb": "123", "leg": "270000", "a": 7000, "d": "2022-01-10", "m": "ach", "ref": "aq45m247", "n": "QuickBooks Payments (bank) payment, deposited to checking by the QuickBooks Payments deposit; reference = QuickBooks Payment ID"}, {"qb": "139", "leg": "270001", "a": 7000, "d": "2022-02-08", "m": "ach", "ref": "712-081", "n": "QuickBooks Payments (bank) payment, deposited to checking by the QuickBooks Payments deposit; reference = QuickBooks Payment ID"}, {"qb": "155", "leg": "270002", "a": 7000, "d": "2022-03-06", "m": "ach", "ref": "480-311", "n": "QuickBooks Payments (bank) payment, deposited to checking by the QuickBooks Payments deposit; reference = QuickBooks Payment ID"}, {"qb": "168", "leg": "270003", "a": 7000, "d": "2022-04-03", "m": "ach", "ref": "147-031", "n": "QuickBooks Payments (bank) payment, deposited to checking by the QuickBooks Payments deposit; reference = QuickBooks Payment ID"}, {"qb": "180", "leg": "270004", "a": 7000, "d": "2022-05-10", "m": "ach", "ref": "019-021", "n": "QuickBooks Payments (bank) payment, deposited to checking by the QuickBooks Payments deposit; reference = QuickBooks Payment ID"}, {"qb": "190", "leg": "270005", "a": 7000, "d": "2022-06-08", "m": "ach", "ref": "098-651", "n": "QuickBooks Payments (bank) payment, deposited to checking by the QuickBooks Payments deposit; reference = QuickBooks Payment ID"}, {"qb": "433", "leg": "270006", "a": 6533.24, "d": "2023-12-07", "m": "other", "ref": "", "n": "QuickBooks payment dated 12/07/2023 to Undeposited Funds, entered the same day as the bad-debt write-off; no method and no matching bank deposit found in QuickBooks (flagged in REPORT)"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='h.|g.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('d17093654d99623caee93ad6e7baf102')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x where a.status<>'void' and (replace(a.number,',','') = x.num or (a.llc_id=v_llc and (replace(a.number,',','') = x.leg or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg,x.num))))) then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'H.', 'G.', '1901-01-01', 'h.|g.|1901-01-01', 'discharged', v_llc, '2021-05-10', '2022-07-28',
          'Former resident, created from the QuickBooks legacy import. move-in 05/10/2021 per QB invoice 60017 (prorated May 10-31 2021); last billed day 07/28/2022 (QB invoice 270,006, July 1-28 2022) - discharge date inferred from billing. June and August 2021 have $0.00 invoices in QuickBooks (60018, 60033), left out.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2021-05-10', '2022-07-28', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Villa Natomas Elderly Care, CRM LLC-0011, home #19, the only Villa Natomas home). move-in 05/10/2021 per QB invoice 60017 (prorated May 10-31 2021); last billed day 07/28/2022 (QB invoice 270,006, July 1-28 2022) - discharge date inferred from billing. June and August 2021 have $0.00 invoices in QuickBooks (60018, 60033), left out.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
  values (v_bp, v_res, v_pa, 'Private Pay (Full Private Pay)', 'private_pay_full_private_pay', 'private_pay', 'monthly', 7000, 'net_15', '2021-05-10', '2022-07-28', 'ended', false, false, true, now(), 'Historical profile from QuickBooks legacy import (Villa Natomas Elderly Care, QB customer 7). Private pay; monthly rate 7,000.00. Never billed by the CRM.');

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
  if (v_out->>'inv_count')::int <> 13 or (v_out->>'inv_total')::numeric <> 88505.24 or (v_out->>'pay_total')::numeric <> 76533.24
     or (v_out->>'inv_wo')::numeric <> 11972 or (v_out->>'line_total')::numeric <> 88505.24 or (v_out->>'line_count')::int <> 13 or (v_out->>'pay_count')::int <> 11
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 0 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import H.G. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import H.G. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
