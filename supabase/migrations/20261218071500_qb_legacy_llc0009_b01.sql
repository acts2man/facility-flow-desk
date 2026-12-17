-- QuickBooks legacy import, Loving Legacy (CRM LLC-0009, home #30): six former residents who are in QuickBooks but not in
-- the CRM. Batch QB-LEGACY-2026-12-LLC0009-P3-B01. Migration version stamp: set at merge time (later than the live ledger max).
-- Each is a new INACTIVE legacy resident (placeholder initials; real names are filled afterwards by one exact-id update,
-- so they never appear in this public repository; 1901-01-01 stands in for the date of birth), stay history #1 (not
-- current), ended profiles (one per payer QuickBooks billed; never billed by the CRM), one internal note with the
-- QuickBooks customer notes (no names or contact details), and the QuickBooks invoices and payments:
--   Dd.Al.: 4 invoices $10,750.00 (4 lines), 3 payment rows $8,274.19, write-offs $2,475.81, 1 profile(s), open balance $0.00.
--   Jy.Cs.: 3 invoices $9,400.00 (3 lines), 3 payment rows $9,400.00, 1 profile(s), open balance $0.00.
--   Kn.Rs.: 3 invoices $17,580.09 (4 lines), 3 payment rows $17,580.09, 1 profile(s), open balance $0.00.
--   Mn.Dr.: 8 invoices $19,313.11 (8 lines), 8 payment rows $19,313.11, 2 profile(s), open balance $0.00.
--   Lv.Cn.: 4 invoices $16,216.00 (4 lines), 4 payment rows $16,216.00, 1 profile(s), open balance $0.00.
--   Pa.Hn.: 2 invoices $5,051.75 (2 lines), 2 payment rows $5,051.75, 1 profile(s), open balance $0.00.
-- Payers: existing ones only (Private Pay Full, Private Pay Resident's Portion, Kaiser, MasterCare Recuperative).
-- Held for review (not imported): one $4,700.00 invoice dated after the move-out and the one payment that pays it.
-- Left out: voided and $0.00 invoices, voided $0.00 payments, one voided $0.00 credit memo. No old unpaid MasterCare
-- invoice exists in this batch. A QuickBooks "bad debt" credit memo is imported as write-offs on the two invoices it closed.
-- Due dates are QuickBooks's own due dates. QuickBooks invoice numbers repeat across the company files, so each CRM number
-- carries the initials. Nothing here bills, schedules or emails. No assignment, bed or occupancy row. Each block is guarded
-- and all-or-nothing: an existing id, name fingerprint, invoice number (bare, legacy or any suffix, in any company, commas and
-- spaces ignored), QuickBooks payment id, same reference and date, a missing payer, or any post-check mismatch rolls that
-- block back with a WARNING (never fails the deploy; re-running writes nothing). Proof: local Postgres 16
-- (b01/migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0009-P3-B01';
  v_llc text := 'LLC-0009';
  v_fac uuid := 'a07a6cff-9439-43a0-a963-086afda53c75';
  v_res uuid := '15f70fc5-56c6-55b9-9a86-303b41acb1cf';
  v_stay uuid := '6fa0af59-d5ed-54ff-8097-bc6872759f10';
  v_note uuid := '3cce4678-250a-5cea-b0ef-80848e6ec382';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Loving Legacy QB customer 2';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4500, "s": "2025-02-05", "e": "2025-04-15", "rt": "monthly", "id": "4636d51c-2a06-5d8d-acce-c907793a42b4", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, QB customer 2). Private Pay (Full); monthly rate 4,500.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1001", "num": "1001-DA", "dt": "2025-02-06", "due": "2025-02-06", "ps": "2025-02-05", "pe": "2025-02-28", "tot": 500.0, "paid": 500.0, "wo": 0.0, "st": "paid", "qid": "2", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1001 (id 2), billed to Private Pay (Full). QB memo \"Deposit for bed hold\". With invoice 1007 it makes February ($4,500). Paid in full in QuickBooks."}, {"lf": false, "leg": "1007", "num": "1007-DA", "dt": "2025-02-28", "due": "2025-02-28", "ps": "2025-02-05", "pe": "2025-02-28", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "14", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1007 (id 14), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "1008", "num": "1008-DA", "dt": "2025-02-28", "due": "2025-03-10", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 4000.0, "paid": 3774.19, "wo": 225.81, "st": "paid", "qid": "15", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1008 (id 15), billed to Private Pay (Full). Written off: QB credit memo 218 (2026-04-24), line \"bad debt\", applied by a $0.00 payment."}, {"lf": false, "leg": "1017", "num": "1017-DA", "dt": "2025-03-20", "due": "2025-04-10", "ps": "2025-04-01", "pe": "2025-04-15", "tot": 2250.0, "paid": 0.0, "wo": 2250.0, "st": "write_off", "qid": "57", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1017 (id 57), billed to Private Pay (Full). Written off: QB credit memo 218 (2026-04-24), line \"bad debt\", applied by a $0.00 payment."}]'::jsonb;
  j_line jsonb := '[{"num": "1001-DA", "d": "Deposit for bed hold, applied to February 2025 (QB line \"Deposit for Feb.\")", "ct": "room_and_board", "q": 1, "u": 500, "a": 500, "ps": "2025-02-05", "pe": "2025-02-28"}, {"num": "1007-DA", "d": "Balance for February 2025", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2025-02-05", "pe": "2025-02-28"}, {"num": "1008-DA", "d": "Private Room With Level of Care - March 2025 (QB \"Prorated for March\")", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2025-03-01", "pe": "2025-03-31"}, {"num": "1017-DA", "d": "Private Room With Level of Care - Apr 1-15, 2025 prorated, final billing (15 days x 150.00)", "ct": "room_and_board", "q": 1, "u": 2250, "a": 2250, "ps": "2025-04-01", "pe": "2025-04-15"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3", "num": "1001-DA", "a": 500, "d": "2025-02-06", "m": "check", "ref": "1402", "n": "QB deposited it to the account \"Cash (deleted)\"; no bank deposit of it is in QB."}, {"qb": "6", "num": "1007-DA", "a": 4000, "d": "2025-02-06", "m": "check", "ref": "1400", "n": "QB deposited it to the account \"Cash (deleted)\"; no bank deposit of it is in QB."}, {"qb": "27", "num": "1008-DA", "a": 3774.19, "d": "2025-03-11", "m": "check", "ref": "0000995210", "n": ""}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='dd.|al.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('fb324b7ff130449bb49bf2a1d37c0cfa')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas and spaces ignored): the full CRM number, the bare QB number, a legacy number equal to
  -- either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(replace(coalesce(a.number,''),',',''),' ','') in (x.num, x.leg) or replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ','') in (x.leg, x.num)
                    or split_part(replace(replace(coalesce(a.number,''),',',''),' ',''),'-',1) = x.leg or split_part(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'-',1) = x.leg) and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1007-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1007-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1008-AS' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1008-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1009-ME' and a.resident_id='36f4240c-cb6a-4774-9528-a8c6419d233a') and not (a.number='1009-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1010-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1010-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1010-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1010-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1015-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1015-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1015-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1017-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1017-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1017-PF' and a.resident_id='a6012d79-c46d-4cdb-836d-457de431fb65') and not (a.number='1019-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1019-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1020-AS' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1020-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1020-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1022-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1022-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1022-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1033-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1033-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='11200309-HS' and a.resident_id='f61036e3-3d25-4429-b103-681521d4961b'))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Dd.', 'Al.', '1901-01-01', 'dd.|al.|1901-01-01', 'discharged', v_llc, '2025-02-05', '2025-04-15',
          'Former resident, created from the QuickBooks legacy import. Moved in 2025-02-05, moved out 2025-04-15 (QuickBooks customer notes).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-02-05', '2025-04-15', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, home #30 Loving Legacy Senior Care (8216 Cotton Ball Way)). Moved in 2025-02-05, moved out 2025-04-15 (QuickBooks customer notes).');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

Date of admission 2/5/2025. Moved out April 15. Monthly rate $4,500. Home not named in QuickBooks; recorded at home #30.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id
                          join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
                          join payer_alias pa on pa.id=a.payer_alias_id
                          where i.resident_id=v_res and i.import_batch_id=v_batch and case when pa.canonical like 'private_pay%' then 'private_pay' else coalesce(pa.canonical,pa.id::text) end = case when pi.canonical like 'private_pay%' then 'private_pay' else coalesce(pi.canonical,pi.id::text) end
                            and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]')),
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
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 10750.0 or (v_out->>'pay_total')::numeric <> 8274.19
     or (v_out->>'inv_wo')::numeric <> 2475.81 or (v_out->>'inv_wo_count')::int <> 1 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 10750.0 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Dd.Al. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Dd.Al. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0009-P3-B01';
  v_llc text := 'LLC-0009';
  v_fac uuid := 'a07a6cff-9439-43a0-a963-086afda53c75';
  v_res uuid := 'c3081db4-87f5-5613-b9f4-6544b114834d';
  v_stay uuid := '71d3d9e2-b3ba-5139-ba0e-723bbe9265fe';
  v_note uuid := 'b9d493b3-7028-56b1-86eb-1800417d0dd8';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Loving Legacy QB customer 3';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4700, "s": "2025-03-01", "e": "2025-04-30", "rt": "monthly", "id": "dac4a7b2-5d14-5359-9d41-6f3d3157491a", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, QB customer 3). Private Pay (Full); monthly rate 4,700.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1002", "num": "1002-JC", "dt": "2025-02-06", "due": "2025-02-06", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 500.0, "paid": 500.0, "wo": 0.0, "st": "paid", "qid": "4", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1002 (id 4), billed to Private Pay (Full). QB memo \"Deposit for Bed Hold\". With invoice 1009 it makes March ($4,700). Paid in full in QuickBooks."}, {"lf": false, "leg": "1009", "num": "1009-JC", "dt": "2025-03-04", "due": "2025-04-03", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 4200.0, "paid": 4200.0, "wo": 0.0, "st": "paid", "qid": "16", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1009 (id 16), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "1019", "num": "1019-JC", "dt": "2025-03-20", "due": "2025-04-10", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 4700.0, "paid": 4700.0, "wo": 0.0, "st": "paid", "qid": "59", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1019 (id 59), billed to Private Pay (Full). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1002-JC", "d": "Deposit for bed hold, applied to March 2025", "ct": "room_and_board", "q": 1, "u": 500, "a": 500, "ps": "2025-03-01", "pe": "2025-03-31"}, {"num": "1009-JC", "d": "Shared Room With Level of Care - March 2025, less deposit", "ct": "room_and_board", "q": 1, "u": 4200, "a": 4200, "ps": "2025-03-01", "pe": "2025-03-31"}, {"num": "1019-JC", "d": "Shared Room With Level of Care - April 2025", "ct": "room_and_board", "q": 1, "u": 4700, "a": 4700, "ps": "2025-04-01", "pe": "2025-04-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "5", "num": "1002-JC", "a": 500, "d": "2025-02-06", "m": "other", "ref": "", "n": "Zelle (QB memo \"Zelle\", QB method Credit Card). QB deposited it to the account \"Cash (deleted)\"; no bank deposit of it is in QB."}, {"qb": "17", "num": "1009-JC", "a": 4200, "d": "2025-03-04", "m": "check", "ref": "3234", "n": "QB deposited it to the account \"Cash (deleted)\"; no bank deposit of it is in QB."}, {"qb": "64", "num": "1019-JC", "a": 4700, "d": "2025-04-11", "m": "check", "ref": "3192", "n": "QB deposited it to the account \"Cash (deleted)\"; no bank deposit of it is in QB."}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='jy.|cs.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('232c2aacad203de89670466f18ba37dc','e7a8f88923eb6e2979ce1321372cdc90','d3dfc3d8dee1f7697dfb0c4923ac38d4','d5187ffab498913c99da2669e7ad1206')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas and spaces ignored): the full CRM number, the bare QB number, a legacy number equal to
  -- either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(replace(coalesce(a.number,''),',',''),' ','') in (x.num, x.leg) or replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ','') in (x.leg, x.num)
                    or split_part(replace(replace(coalesce(a.number,''),',',''),' ',''),'-',1) = x.leg or split_part(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'-',1) = x.leg) and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1007-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1007-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1008-AS' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1008-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1009-ME' and a.resident_id='36f4240c-cb6a-4774-9528-a8c6419d233a') and not (a.number='1009-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1010-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1010-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1010-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1010-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1015-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1015-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1015-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1017-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1017-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1017-PF' and a.resident_id='a6012d79-c46d-4cdb-836d-457de431fb65') and not (a.number='1019-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1019-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1020-AS' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1020-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1020-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1022-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1022-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1022-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1033-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1033-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='11200309-HS' and a.resident_id='f61036e3-3d25-4429-b103-681521d4961b'))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Jy.', 'Cs.', '1901-01-01', 'jy.|cs.|1901-01-01', 'discharged', v_llc, '2025-03-01', '2025-04-25',
          'Former resident, created from the QuickBooks legacy import. Moved in 2025-03-01, moved out 2025-04-25 (QuickBooks customer notes).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-03-01', '2025-04-25', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, home #30 Loving Legacy Senior Care (8216 Cotton Ball Way)). Moved in 2025-03-01, moved out 2025-04-25 (QuickBooks customer notes).');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

Date of admission 3/1/2025. Moved out 4/25/25. Rate $4,700 including incontinence supply. Home not named in QuickBooks; recorded at home #30. QuickBooks invoice 1027 ($4,700, dated 4/20/2025, no period) and its payment are held for review.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id
                          join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
                          join payer_alias pa on pa.id=a.payer_alias_id
                          where i.resident_id=v_res and i.import_batch_id=v_batch and case when pa.canonical like 'private_pay%' then 'private_pay' else coalesce(pa.canonical,pa.id::text) end = case when pi.canonical like 'private_pay%' then 'private_pay' else coalesce(pi.canonical,pi.id::text) end
                            and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]')),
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
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 9400.0 or (v_out->>'pay_total')::numeric <> 9400.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 9400.0 or (v_out->>'line_count')::int <> 3 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Jy.Cs. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Jy.Cs. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0009-P3-B01';
  v_llc text := 'LLC-0009';
  v_fac uuid := 'a07a6cff-9439-43a0-a963-086afda53c75';
  v_res uuid := 'd9ad5fd8-53fb-5121-ab93-c211b1909e41';
  v_stay uuid := 'dde94f15-05b6-58de-b6f7-c3cedc26b3ed';
  v_note uuid := '7b8a8e88-25dc-5c3f-82c8-45ac3050d4c1';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Loving Legacy QB customer 18';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-06-06", "e": "2025-08-31", "rt": "daily", "id": "b4028a26-35e3-5bb3-89f4-ab1231abbeef", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, QB customer 18). MasterCare Recuperative; daily rate 202.07. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "9221007", "num": "9221007-KR", "dt": "2025-06-16", "due": "2025-08-15", "ps": "2025-06-06", "pe": "2025-06-30", "tot": 5051.75, "paid": 5051.75, "wo": 0.0, "st": "paid", "qid": "131", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 9221007 (id 131), billed to MasterCare Recuperative. Paid in full in QuickBooks."}, {"lf": false, "leg": "9221020", "num": "9221020-KR", "dt": "2025-07-09", "due": "2025-08-08", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 6264.17, "paid": 6264.17, "wo": 0.0, "st": "paid", "qid": "249", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 9221020 (id 249), billed to MasterCare Recuperative. QB memo reads \"07/01/25-06/15/25\" (typo); the line is 31 days of July. Paid in full in QuickBooks."}, {"lf": false, "leg": "9221055", "num": "9221055-KR", "dt": "2025-08-22", "due": "2025-09-21", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 6264.17, "paid": 6264.17, "wo": 0.0, "st": "paid", "qid": "320", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 9221055 (id 320), billed to MasterCare Recuperative. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "9221007-KR", "d": "MasterCare Recuperative 06/06-06/15/2025, 10 days x 202.07", "ct": "room_and_board", "q": 1, "u": 2020.7, "a": 2020.7, "ps": "2025-06-06", "pe": "2025-06-15"}, {"num": "9221007-KR", "d": "MasterCare Recuperative 06/16-06/30/2025, 15 days x 202.07", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-16", "pe": "2025-06-30"}, {"num": "9221020-KR", "d": "MasterCare Recuperative 07/01-07/31/2025, 31 days x 202.07", "ct": "room_and_board", "q": 1, "u": 6264.17, "a": 6264.17, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "9221055-KR", "d": "MasterCare Recuperative 08/01-08/31/2025, 31 days x 202.07", "ct": "room_and_board", "q": 1, "u": 6264.17, "a": 6264.17, "ps": "2025-08-01", "pe": "2025-08-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "305", "num": "9221007-KR", "a": 5051.75, "d": "2025-08-18", "m": "ach", "ref": "", "n": ""}, {"qb": "881", "num": "9221020-KR", "a": 6264.17, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposited it to \"Cash & Cash Equivalents\" (memo \"Paid into acct. 4996\"), entered as a 2026-01-16 catch-up; no other QB record of this payment exists."}, {"qb": "882", "num": "9221055-KR", "a": 6264.17, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposited it to \"Cash & Cash Equivalents\" (memo \"Paid into acct. 4996\"), entered as a 2026-01-16 catch-up; no other QB record of this payment exists."}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='kn.|rs.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('fac3c6911fe3031d250317567664855a')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas and spaces ignored): the full CRM number, the bare QB number, a legacy number equal to
  -- either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(replace(coalesce(a.number,''),',',''),' ','') in (x.num, x.leg) or replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ','') in (x.leg, x.num)
                    or split_part(replace(replace(coalesce(a.number,''),',',''),' ',''),'-',1) = x.leg or split_part(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'-',1) = x.leg) and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1007-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1007-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1008-AS' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1008-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1009-ME' and a.resident_id='36f4240c-cb6a-4774-9528-a8c6419d233a') and not (a.number='1009-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1010-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1010-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1010-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1010-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1015-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1015-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1015-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1017-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1017-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1017-PF' and a.resident_id='a6012d79-c46d-4cdb-836d-457de431fb65') and not (a.number='1019-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1019-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1020-AS' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1020-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1020-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1022-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1022-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1022-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1033-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1033-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='11200309-HS' and a.resident_id='f61036e3-3d25-4429-b103-681521d4961b'))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Kn.', 'Rs.', '1901-01-01', 'kn.|rs.|1901-01-01', 'discharged', v_llc, '2025-06-06', '2025-08-31',
          'Former resident, created from the QuickBooks legacy import. Moved in 2025-06-06; last billed day 2025-08-31 (no move-out date in QuickBooks).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-06-06', '2025-08-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, home #30 Loving Legacy Senior Care (8216 Cotton Ball Way)). Moved in 2025-06-06; last billed day 2025-08-31 (no move-out date in QuickBooks).');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

Start date 6/6/25. MasterCare Recuperative rate $202.07 per day. Home 30.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id
                          join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
                          join payer_alias pa on pa.id=a.payer_alias_id
                          where i.resident_id=v_res and i.import_batch_id=v_batch and case when pa.canonical like 'private_pay%' then 'private_pay' else coalesce(pa.canonical,pa.id::text) end = case when pi.canonical like 'private_pay%' then 'private_pay' else coalesce(pi.canonical,pi.id::text) end
                            and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]')),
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
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 17580.09 or (v_out->>'pay_total')::numeric <> 17580.09
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 17580.09 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Kn.Rs. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Kn.Rs. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0009-P3-B01';
  v_llc text := 'LLC-0009';
  v_fac uuid := 'a07a6cff-9439-43a0-a963-086afda53c75';
  v_res uuid := 'ac69591d-27a8-5150-b80a-65457c5ddceb';
  v_stay uuid := 'ab03e53a-3f42-5ab6-8000-52a65ad969d8';
  v_note uuid := 'dbc9cc75-f10a-5423-879a-f714ad83e8c0';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Loving Legacy QB customer 7 and 8';
  j_prof jsonb := '[{"pk": "KP", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 4163, "s": "2025-02-18", "e": "2025-05-27", "rt": "monthly", "id": "51bca0b7-4326-5b8d-9c01-f2dcc98a274f", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, QB customer 7 and 8). Kaiser; monthly rate 4,163.00. Never billed by the CRM."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1336.41, "s": "2025-02-18", "e": "2025-05-31", "rt": "monthly", "id": "bdc21137-3dca-5931-aa4d-85f5ee1d0a72", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, QB customer 7 and 8). Private Pay (Resident''s Portion); monthly rate 1,336.41. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "9221001", "num": "9221001-MD", "dt": "2025-06-11", "due": "2025-07-11", "ps": "2025-02-18", "pe": "2025-02-28", "tot": 1837.0, "paid": 1837.0, "wo": 0.0, "st": "paid", "qid": "125", "pk": "KP", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 9221001 (id 125), billed to Kaiser. QB dated this invoice 2025-06-11, after its payment (2025-05-15). Paid in full in QuickBooks."}, {"lf": false, "leg": "9221002", "num": "9221002-MD", "dt": "2025-04-30", "due": "2025-05-30", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 4663.59, "paid": 4663.59, "wo": 0.0, "st": "paid", "qid": "82", "pk": "KP", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 9221002 (id 82), billed to Kaiser. Paid in full in QuickBooks."}, {"lf": false, "leg": "9221003", "num": "9221003-MD", "dt": "2025-05-22", "due": "2025-06-21", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 4163.0, "paid": 4163.0, "wo": 0.0, "st": "paid", "qid": "120", "pk": "KP", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 9221003 (id 120), billed to Kaiser. Paid in full in QuickBooks."}, {"lf": false, "leg": "9221004", "num": "9221004-MD", "dt": "2025-05-15", "due": "2025-06-14", "ps": "2025-05-01", "pe": "2025-05-27", "tot": 4163.0, "paid": 4163.0, "wo": 0.0, "st": "paid", "qid": "128", "pk": "KP", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 9221004 (id 128), billed to Kaiser. Paid in full in QuickBooks."}, {"lf": false, "leg": "1005", "num": "1005-MD", "dt": "2025-02-18", "due": "2025-02-18", "ps": "2025-02-18", "pe": "2025-02-28", "tot": 477.29, "paid": 477.29, "wo": 0.0, "st": "paid", "qid": "11", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1005 (id 11), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "1010", "num": "1010-MD", "dt": "2025-03-04", "due": "2025-04-03", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 1336.41, "paid": 1336.41, "wo": 0.0, "st": "paid", "qid": "18", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1010 (id 18), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "1020", "num": "1020-MD", "dt": "2025-03-20", "due": "2025-04-10", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 1336.41, "paid": 1336.41, "wo": 0.0, "st": "paid", "qid": "62", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1020 (id 62), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}, {"lf": false, "leg": "1033", "num": "1033-MD", "dt": "2025-04-15", "due": "2025-05-15", "ps": "2025-05-01", "pe": "2025-05-31", "tot": 1336.41, "paid": 1336.41, "wo": 0.0, "st": "paid", "qid": "79", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1033 (id 79), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "9221001-MD", "d": "Kaiser 02/18-02/28/2025", "ct": "room_and_board", "q": 1, "u": 1837, "a": 1837, "ps": "2025-02-18", "pe": "2025-02-28"}, {"num": "9221002-MD", "d": "Kaiser 03/01-03/31/2025", "ct": "room_and_board", "q": 1, "u": 4663.59, "a": 4663.59, "ps": "2025-03-01", "pe": "2025-03-31"}, {"num": "9221003-MD", "d": "Kaiser 04/01-04/30/2025", "ct": "room_and_board", "q": 1, "u": 4163, "a": 4163, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "9221004-MD", "d": "Kaiser 05/01-05/27/2025, final billing", "ct": "room_and_board", "q": 1, "u": 4163, "a": 4163, "ps": "2025-05-01", "pe": "2025-05-27"}, {"num": "1005-MD", "d": "Resident''s portion - Feb 2025 prorated (10 x 47.7289)", "ct": "room_and_board", "q": 1, "u": 477.29, "a": 477.29, "ps": "2025-02-18", "pe": "2025-02-28"}, {"num": "1010-MD", "d": "Resident''s portion - March 2025", "ct": "room_and_board", "q": 1, "u": 1336.41, "a": 1336.41, "ps": "2025-03-01", "pe": "2025-03-31"}, {"num": "1020-MD", "d": "Resident''s portion - April 2025", "ct": "room_and_board", "q": 1, "u": 1336.41, "a": 1336.41, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "1033-MD", "d": "Resident''s portion - May 2025", "ct": "room_and_board", "q": 1, "u": 1336.41, "a": 1336.41, "ps": "2025-05-01", "pe": "2025-05-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "126", "num": "9221001-MD", "a": 1837, "d": "2025-05-15", "m": "other", "ref": "", "n": "QB shows no payment method."}, {"qb": "127", "num": "9221002-MD", "a": 4663.59, "d": "2025-05-15", "m": "ach", "ref": "", "n": ""}, {"qb": "148", "num": "9221003-MD", "a": 4163, "d": "2025-06-30", "m": "ach", "ref": "", "n": "One QB payment of 8,326.00 for two invoices."}, {"qb": "148", "num": "9221004-MD", "a": 4163, "d": "2025-06-30", "m": "ach", "ref": "", "n": "One QB payment of 8,326.00 for two invoices."}, {"qb": "12", "num": "1005-MD", "a": 477.29, "d": "2025-02-19", "m": "check", "ref": "5103", "n": ""}, {"qb": "19", "num": "1010-MD", "a": 1336.41, "d": "2025-03-04", "m": "check", "ref": "5104", "n": ""}, {"qb": "66", "num": "1020-MD", "a": 1336.41, "d": "2025-04-11", "m": "check", "ref": "5105", "n": ""}, {"qb": "115", "num": "1033-MD", "a": 1336.41, "d": "2025-05-13", "m": "check", "ref": "5106", "n": ""}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='mn.|dr.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('3f903622e6bfeb2b76f2872ef8943c6d')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','71c5d3b9-dbe0-4558-933e-50aaeca8dcb0')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas and spaces ignored): the full CRM number, the bare QB number, a legacy number equal to
  -- either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(replace(coalesce(a.number,''),',',''),' ','') in (x.num, x.leg) or replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ','') in (x.leg, x.num)
                    or split_part(replace(replace(coalesce(a.number,''),',',''),' ',''),'-',1) = x.leg or split_part(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'-',1) = x.leg) and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1007-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1007-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1008-AS' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1008-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1009-ME' and a.resident_id='36f4240c-cb6a-4774-9528-a8c6419d233a') and not (a.number='1009-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1010-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1010-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1010-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1010-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1015-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1015-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1015-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1017-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1017-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1017-PF' and a.resident_id='a6012d79-c46d-4cdb-836d-457de431fb65') and not (a.number='1019-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1019-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1020-AS' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1020-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1020-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1022-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1022-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1022-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1033-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1033-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='11200309-HS' and a.resident_id='f61036e3-3d25-4429-b103-681521d4961b'))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Mn.', 'Dr.', '1901-01-01', 'mn.|dr.|1901-01-01', 'deceased', v_llc, '2025-02-18', '2025-05-27',
          'Former resident, created from the QuickBooks legacy import. Moved in 2025-02-18, passed away 2025-05-27 (QuickBooks customer notes).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-02-18', '2025-05-27', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, home #30 Loving Legacy Senior Care (8216 Cotton Ball Way)). Moved in 2025-02-18, passed away 2025-05-27 (QuickBooks customer notes).');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

Date of admission 2/18/2025. Passed away 5/27/25. Kaiser all-inclusive $6,000 per month; Kaiser share $4,163. Notes say Kaiser LOA for 2 months, then transition to ILS (no ILS billing exists in QuickBooks). Resident portion (private pay) $1,336.41 per month. Home not named in QuickBooks; recorded at home #30.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id
                          join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
                          join payer_alias pa on pa.id=a.payer_alias_id
                          where i.resident_id=v_res and i.import_batch_id=v_batch and case when pa.canonical like 'private_pay%' then 'private_pay' else coalesce(pa.canonical,pa.id::text) end = case when pi.canonical like 'private_pay%' then 'private_pay' else coalesce(pi.canonical,pi.id::text) end
                            and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]')),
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
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 8 or (v_out->>'inv_total')::numeric <> 19313.11 or (v_out->>'pay_total')::numeric <> 19313.11
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 19313.11 or (v_out->>'line_count')::int <> 8 or (v_out->>'pay_count')::int <> 8
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"2d94da69-57c0-42bd-a873-bae3f88a132a": 4, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Mn.Dr. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Mn.Dr. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0009-P3-B01';
  v_llc text := 'LLC-0009';
  v_fac uuid := 'a07a6cff-9439-43a0-a963-086afda53c75';
  v_res uuid := 'b324e74e-d614-54a1-b55a-41fb2601497f';
  v_stay uuid := '1a09485e-ee85-5411-862e-a410780dbb7e';
  v_note uuid := '6256ecfa-61c8-5f0c-93ce-ffd78987116c';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Loving Legacy QB customer 31';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2025-08-28", "e": "2025-11-15", "rt": "daily", "id": "910a8ddf-cc69-5793-a372-cb5573966501", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, QB customer 31). MasterCare Recuperative; daily rate 202.70. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "9221077", "num": "9221077-LC", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-08-28", "pe": "2025-09-30", "tot": 6891.8, "paid": 6891.8, "wo": 0.0, "st": "paid", "qid": "398", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 9221077 (id 398), billed to MasterCare Recuperative. Paid in full in QuickBooks."}, {"lf": false, "leg": "9221085", "num": "9221085-LC", "dt": "2025-10-16", "due": "2025-12-15", "ps": "2025-10-01", "pe": "2025-10-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "450", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 9221085 (id 450), billed to MasterCare Recuperative. Paid in full in QuickBooks."}, {"lf": false, "leg": "11200309", "num": "11200309-LC", "dt": "2025-10-31", "due": "2025-12-30", "ps": "2025-10-16", "pe": "2025-10-31", "tot": 3243.2, "paid": 3243.2, "wo": 0.0, "st": "paid", "qid": "735", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 11200309 (id 735), billed to MasterCare Recuperative. QB number 11200309 is also used by a different person in another company (LLC-0003); different QuickBooks file, different payment. Paid in full in QuickBooks."}, {"lf": false, "leg": "11200315", "num": "11200315-LC", "dt": "2025-11-15", "due": "2026-01-14", "ps": "2025-11-01", "pe": "2025-11-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "797", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 11200315 (id 797), billed to MasterCare Recuperative. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "9221077-LC", "d": "MasterCare Recuperative 08/28-09/30/2025, 34 days x 202.70", "ct": "room_and_board", "q": 1, "u": 6891.8, "a": 6891.8, "ps": "2025-08-28", "pe": "2025-09-30"}, {"num": "9221085-LC", "d": "MasterCare Recuperative 10/01-10/15/2025, 15 days x 202.70", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-10-01", "pe": "2025-10-15"}, {"num": "11200309-LC", "d": "MasterCare Recuperative 10/16-10/31/2025, 16 days x 202.70", "ct": "room_and_board", "q": 1, "u": 3243.2, "a": 3243.2, "ps": "2025-10-16", "pe": "2025-10-31"}, {"num": "11200315-LC", "d": "MasterCare Recuperative 11/01-11/15/2025, 15 days x 202.70", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-11-01", "pe": "2025-11-15"}]'::jsonb;
  j_pay jsonb := '[{"qb": "895", "num": "9221077-LC", "a": 6891.8, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposited it to \"Cash & Cash Equivalents\" (memo \"Paid into acct. 4996\"), entered as a 2026-01-16 catch-up; no other QB record of this payment exists."}, {"qb": "896", "num": "9221085-LC", "a": 3040.5, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposited it to \"Cash & Cash Equivalents\" (memo \"Paid into acct. 4996\"), entered as a 2026-01-16 catch-up; no other QB record of this payment exists."}, {"qb": "897", "num": "11200309-LC", "a": 3243.2, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposited it to \"Cash & Cash Equivalents\" (memo \"Paid into acct. 4996\"), entered as a 2026-01-16 catch-up; no other QB record of this payment exists."}, {"qb": "898", "num": "11200315-LC", "a": 3040.5, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposited it to \"Cash & Cash Equivalents\" (memo \"Paid into acct. 4996\"), entered as a 2026-01-16 catch-up; no other QB record of this payment exists."}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='lv.|cn.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('6a7823a4f1b0e0dbe6e2bf22c528d949','4ec5cd9590d52a0dfe5fe9901667dafb')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas and spaces ignored): the full CRM number, the bare QB number, a legacy number equal to
  -- either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(replace(coalesce(a.number,''),',',''),' ','') in (x.num, x.leg) or replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ','') in (x.leg, x.num)
                    or split_part(replace(replace(coalesce(a.number,''),',',''),' ',''),'-',1) = x.leg or split_part(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'-',1) = x.leg) and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1007-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1007-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1008-AS' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1008-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1009-ME' and a.resident_id='36f4240c-cb6a-4774-9528-a8c6419d233a') and not (a.number='1009-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1010-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1010-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1010-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1010-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1015-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1015-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1015-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1017-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1017-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1017-PF' and a.resident_id='a6012d79-c46d-4cdb-836d-457de431fb65') and not (a.number='1019-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1019-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1020-AS' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1020-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1020-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1022-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1022-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1022-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1033-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1033-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='11200309-HS' and a.resident_id='f61036e3-3d25-4429-b103-681521d4961b'))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Lv.', 'Cn.', '1901-01-01', 'lv.|cn.|1901-01-01', 'discharged', v_llc, '2025-08-26', '2025-11-15',
          'Former resident, created from the QuickBooks legacy import. Moved in 2025-08-26 (billing from 2025-08-28); last billed day 2025-11-15 (no move-out date in QuickBooks).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-08-26', '2025-11-15', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, home #30 Loving Legacy Senior Care (8216 Cotton Ball Way)). Moved in 2025-08-26 (billing from 2025-08-28); last billed day 2025-11-15 (no move-out date in QuickBooks).');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

Date of admission 08/26/2025. Recuperative authorization expires Nov 24, 2025. Home #30.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id
                          join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
                          join payer_alias pa on pa.id=a.payer_alias_id
                          where i.resident_id=v_res and i.import_batch_id=v_batch and case when pa.canonical like 'private_pay%' then 'private_pay' else coalesce(pa.canonical,pa.id::text) end = case when pi.canonical like 'private_pay%' then 'private_pay' else coalesce(pi.canonical,pi.id::text) end
                            and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]')),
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
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 16216.0 or (v_out->>'pay_total')::numeric <> 16216.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 16216.0 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Lv.Cn. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Lv.Cn. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0009-P3-B01';
  v_llc text := 'LLC-0009';
  v_fac uuid := 'a07a6cff-9439-43a0-a963-086afda53c75';
  v_res uuid := 'db0eaf34-d7d1-58d4-89ea-261c703f6684';
  v_stay uuid := 'ad2e7ddf-6749-57c5-bdff-8cc884049514';
  v_note uuid := '86b3a226-bd32-5d10-b55f-753c34326bef';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-17 | Loving Legacy QB customer 10';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-02-28", "e": "2025-03-24", "rt": "daily", "id": "7db909a1-785f-50c3-bcc1-bc74d6730387", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, QB customer 10). MasterCare Recuperative; daily rate 202.07. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1015", "num": "1015-PH", "dt": "2025-02-28", "due": "2025-03-15", "ps": "2025-02-28", "pe": "2025-03-15", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "55", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1015 (id 55), billed to MasterCare Recuperative. Paid in full in QuickBooks."}, {"lf": false, "leg": "1022", "num": "1022-PH", "dt": "2025-04-18", "due": "2025-05-18", "ps": "2025-03-16", "pe": "2025-03-24", "tot": 1818.63, "paid": 1818.63, "wo": 0.0, "st": "paid", "qid": "68", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 1022 (id 68), billed to MasterCare Recuperative. QB memo says 03/16-03/30; the line bills 03/16-03/24 (9 days). A voided QB credit memo carries the message \"Refunded to MC via Check\", but no refund is recorded in QB. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1015-PH", "d": "MasterCare Recuperative 02/28-03/15/2025, 16 days x 202.07", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-02-28", "pe": "2025-03-15"}, {"num": "1022-PH", "d": "MasterCare Recuperative 03/16-03/24/2025, 9 days x 202.07", "ct": "room_and_board", "q": 1, "u": 1818.63, "a": 1818.63, "ps": "2025-03-16", "pe": "2025-03-24"}]'::jsonb;
  j_pay jsonb := '[{"qb": "136", "num": "1015-PH", "a": 3233.12, "d": "2025-06-24", "m": "ach", "ref": "", "n": ""}, {"qb": "447", "num": "1022-PH", "a": 1818.63, "d": "2025-08-31", "m": "other", "ref": "", "n": "QB shows no payment method; entered in QB 2025-10-13."}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='pa.|hn.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('90f23b7cd8495e2ac20789ac5ba84d22','c5ef9ac5d1c9d51e6e9be38d35e314ea')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas and spaces ignored): the full CRM number, the bare QB number, a legacy number equal to
  -- either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(replace(coalesce(a.number,''),',',''),' ','') in (x.num, x.leg) or replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ','') in (x.leg, x.num)
                    or split_part(replace(replace(coalesce(a.number,''),',',''),' ',''),'-',1) = x.leg or split_part(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'-',1) = x.leg) and not (a.number='1001-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1001-DT' and a.resident_id='23219a48-c663-43a5-b7e6-1d9e6e2ce480') and not (a.number='1001-JR' and a.resident_id='2b10ee50-cd50-4ec2-9181-4732c5d96ddd') and not (a.number='1001-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1002-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1002-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1005-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1005-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1005-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1007-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1007-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1008-AS' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1008-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1009-ME' and a.resident_id='36f4240c-cb6a-4774-9528-a8c6419d233a') and not (a.number='1009-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1010-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1010-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1010-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1010-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1015-AH' and a.resident_id='b41f92c2-1af2-43ad-9b8e-242a356bbaa7') and not (a.number='1015-CP' and a.resident_id='7bd5457b-006d-4eb3-bf82-b3b711140070') and not (a.number='1015-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1017-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1017-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1017-PF' and a.resident_id='a6012d79-c46d-4cdb-836d-457de431fb65') and not (a.number='1019-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1019-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1020-AS' and a.resident_id='f4a8dcd6-0501-4553-8f2d-c220b176159b') and not (a.number='1020-MLS' and a.resident_id='46b13256-1fcc-4314-9219-fdd1c0ab12c5') and not (a.number='1020-MM' and a.resident_id='3ddc2731-99e2-4b2c-828c-c9ced6212630') and not (a.number='1022-CB' and a.resident_id='14481361-152a-4596-9a6c-a6eda99b4342') and not (a.number='1022-CP' and a.resident_id='6d5a09c3-b1ce-4586-9433-1ba299575627') and not (a.number='1022-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1033-GW' and a.resident_id='ce72e806-7db6-4139-b910-c99ba8673241') and not (a.number='1033-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='11200309-HS' and a.resident_id='f61036e3-3d25-4429-b103-681521d4961b'))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Pa.', 'Hn.', '1901-01-01', 'pa.|hn.|1901-01-01', 'discharged', v_llc, '2025-02-28', '2025-03-24',
          'Former resident, created from the QuickBooks legacy import. Moved in 2025-02-28, moved out 2025-03-24 (QuickBooks customer notes).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-02-28', '2025-03-24', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-17 from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, home #30 Loving Legacy Senior Care (8216 Cotton Ball Way)). Moved in 2025-02-28, moved out 2025-03-24 (QuickBooks customer notes).');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

Date of admission 02/28/2025. Moved out 3/24/25. Home not named in QuickBooks; recorded at home #30.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id
                          join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
                          join payer_alias pa on pa.id=a.payer_alias_id
                          where i.resident_id=v_res and i.import_batch_id=v_batch and case when pa.canonical like 'private_pay%' then 'private_pay' else coalesce(pa.canonical,pa.id::text) end = case when pi.canonical like 'private_pay%' then 'private_pay' else coalesce(pi.canonical,pi.id::text) end
                            and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]')),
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
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 5051.75 or (v_out->>'pay_total')::numeric <> 5051.75
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 5051.75 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Pa.Hn. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Pa.Hn. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
