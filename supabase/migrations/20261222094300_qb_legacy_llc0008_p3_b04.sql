-- QuickBooks legacy import, Love and Serenity Home Care (CRM LLC-0008): twelve former residents who are in QuickBooks but
-- not in the CRM. Batch QB-LEGACY-2026-12-LLC0008-P3-B04. Migration version stamp: 20261222094300.
-- Apply after batches B03, B02 and B01 of this company (the proof applies them first).
-- Each is a new INACTIVE legacy resident (placeholder initials; real names are filled afterwards by one exact-id update,
-- so they never appear in this public repository; 1901-01-01 stands in for the date of birth), stay history #1 (not
-- current, recorded at home #2, the company's only home in the CRM), one ended profile per payer (never billed by the CRM),
-- one internal note with the QuickBooks customer notes (no names or contact details), and the QuickBooks invoices and payments:
--   Cn.Cf.: 5 invoices $17,582.76 (6 lines), 8 payment rows $17,582.76, 1 profile(s), home #2 Love and Serenity II, open balance $0.00.
--   Ce.Mt.: 6 invoices $28,709.68 (6 lines), 6 payment rows $28,709.68, 1 profile(s), home #2 Love and Serenity II, open balance $0.00.
--   Wx.Ph.: 4 invoices $18,177.42 (4 lines), 4 payment rows $18,177.42, 1 profile(s), home #2 Love and Serenity II, open balance $0.00.
--   El.Rg.: 5 invoices $15,586.69 (6 lines), 7 payment rows $15,586.69, 1 profile(s), home #2 Love and Serenity II, open balance $0.00.
--   Ea.Bd.: 4 invoices $11,656.00 (4 lines), 4 payment rows $11,656.00, 1 profile(s), home #2 Love and Serenity II, open balance $0.00.
--   Bd.Wx.: 2 invoices $1,046.31 (5 lines), 2 payment rows $1,046.31, 1 profile(s), home #2 Love and Serenity II, open balance $0.00.
--   Rn.Lb.: 1 invoices $1,650.00 (7 lines), 1 payment rows $1,650.00, 1 profile(s), home #2 Love and Serenity II, open balance $0.00.
--   Rd.Or.: 1 invoices $2,333.33 (1 lines), 1 payment rows $2,333.33, 1 profile(s), home #2 Love and Serenity II, open balance $0.00.
--   Dn.Fz.: 2 invoices $7,000.00 (2 lines), 2 payment rows $7,000.00, 1 profile(s), home #2 Love and Serenity II, open balance $0.00.
--   Lz.Gc.: 3 invoices $5,032.14 (7 lines), 3 payment rows $5,032.14, 1 profile(s), home #2 Love and Serenity II, open balance $0.00.
--   Lo.Jh.: 1 invoices $1,818.63 (1 lines), 1 payment rows $1,818.63, 1 profile(s), home #2 Love and Serenity II, open balance $0.00.
--   Tk.Sf.: 1 invoices $2,020.70 (1 lines), 1 payment rows $2,020.70, 1 profile(s), home #2 Love and Serenity II, open balance $0.00.
-- Payers: existing Private Pay (Full), Private Pay (Resident's Portion), MasterCare Long-Term, MasterCare Recuperative and
-- Kaiser; no payer is created. Every imported invoice was paid in QuickBooks; nothing old and unpaid is imported.
-- Held for review (not imported): three invoices of one person (July to September 2024) with the two payments on them and the
-- 6,906.67 credit memo that cleared the rest; one 322.58 "clearing overpayment" invoice with that part of its payment.
-- Left out: $0.00, voided and deletion-credit-memo-cancelled invoices, four people whose QuickBooks billing is all $0.00,
-- cancelled, or catch-up entries for homes of other companies, and bank deposits QuickBooks coded straight to income.
-- Due dates are QuickBooks's own due dates. No late fee is imported. Nothing here bills, schedules or emails. No assignment,
-- bed or occupancy row. Each block is guarded and all-or-nothing: an existing id, name fingerprint, invoice number (bare,
-- legacy or any suffix, in any company; commas, spaces and leading zeros ignored), QuickBooks payment id, same reference and
-- date, a missing payer, or any post-check mismatch rolls that block back with a WARNING (never fails the deploy; re-running
-- writes nothing). Proof: local Postgres 16 (b04/migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-P3-B04';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_res uuid := 'ad94d573-9aa2-5b49-b586-554e0ccb24c6';
  v_stay uuid := '73972d12-6a0e-5c78-a0ab-86347bac7ef0';
  v_note uuid := '6b3b10ac-7496-5cad-9112-b953a39d84a0';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-22 | Love and Serenity QB customer 208';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3800, "s": "2024-02-08", "e": "2024-06-30", "rt": "monthly", "id": "83d8c120-37e8-5c8d-a2aa-818c9b612fe6", "n": "Historical profile from QuickBooks legacy import (Love and Serenity Home Care, QB customer 208). Private Pay (Full); monthly rate 3,800.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1200025(8)", "num": "1200025(8)-CC", "dt": "2024-02-29", "due": "2024-03-10", "ps": "2024-02-08", "pe": "2024-02-29", "tot": 2382.76, "paid": 2382.76, "wo": 0.0, "st": "paid", "qid": "1511", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1200025(8) (id 1511), billed to Private Pay (Full). QB invoice dated 2024-02-29 for February. Paid in full in QuickBooks."}, {"lf": false, "leg": "1200025(7)", "num": "1200025(7)-CC", "dt": "2024-02-29", "due": "2024-02-29", "ps": "2024-03-01", "pe": "2024-03-31", "tot": 3800.0, "paid": 3800.0, "wo": 0.0, "st": "paid", "qid": "1510", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1200025(7) (id 1510), billed to Private Pay (Full). Paid in full in QuickBooks."}, {"lf": false, "leg": "819326", "num": "819326-CC", "dt": "2024-04-16", "due": "2024-04-23", "ps": "2024-04-01", "pe": "2024-04-30", "tot": 3800.0, "paid": 3800.0, "wo": 0.0, "st": "paid", "qid": "1657", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 819326 (id 1657), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (819,326)."}, {"lf": false, "leg": "819340", "num": "819340-CC", "dt": "2024-04-23", "due": "2024-05-10", "ps": "2024-05-01", "pe": "2024-05-31", "tot": 3800.0, "paid": 3800.0, "wo": 0.0, "st": "paid", "qid": "1750", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 819340 (id 1750), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (819,340)."}, {"lf": false, "leg": "1000027(13)", "num": "1000027(13)-CC", "dt": "2024-05-20", "due": "2024-05-30", "ps": "2024-06-01", "pe": "2024-06-30", "tot": 3800.0, "paid": 3800.0, "wo": 0.0, "st": "paid", "qid": "1812", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1000027(13) (id 1812), billed to Private Pay (Full). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1200025(8)-CC", "d": "Room - February 8-29, 2024 prorated (22 days)", "ct": "room_and_board", "q": 1, "u": 2882.76, "a": 2882.76, "ps": "2024-02-08", "pe": "2024-02-29"}, {"num": "1200025(8)-CC", "d": "Deposit applied (QB line \"Deposit\", sales receipt 01200061)", "ct": "credit", "q": 1, "u": -500, "a": -500, "ps": "2024-02-08", "pe": "2024-02-29"}, {"num": "1200025(7)-CC", "d": "Room - March 2024", "ct": "room_and_board", "q": 1, "u": 3800, "a": 3800, "ps": "2024-03-01", "pe": "2024-03-31"}, {"num": "819326-CC", "d": "Room - April 2024", "ct": "room_and_board", "q": 1, "u": 3800, "a": 3800, "ps": "2024-04-01", "pe": "2024-04-30"}, {"num": "819340-CC", "d": "Room - May 2024", "ct": "room_and_board", "q": 1, "u": 3800, "a": 3800, "ps": "2024-05-01", "pe": "2024-05-31"}, {"num": "1000027(13)-CC", "d": "Room - June 2024", "ct": "room_and_board", "q": 1, "u": 3800, "a": 3800, "ps": "2024-06-01", "pe": "2024-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1541", "num": "1200025(8)-CC", "a": 2382.76, "d": "2024-03-11", "m": "check", "ref": "3006", "n": ""}, {"qb": "1485", "num": "1200025(7)-CC", "a": 800, "d": "2024-02-21", "m": "other", "ref": "16570", "n": "Money order (QB memo \"Money order picked up by Jose\")."}, {"qb": "1486", "num": "1200025(7)-CC", "a": 1000, "d": "2024-02-21", "m": "other", "ref": "16567", "n": "Money order."}, {"qb": "1487", "num": "1200025(7)-CC", "a": 1000, "d": "2024-02-21", "m": "other", "ref": "16568", "n": "Money order."}, {"qb": "1488", "num": "1200025(7)-CC", "a": 1000, "d": "2024-02-21", "m": "other", "ref": "16569", "n": "Money order."}, {"qb": "1789", "num": "819326-CC", "a": 3800, "d": "2024-05-15", "m": "check", "ref": "108081657", "n": "3,800.00 of a 7,600.00 payment, QB memo \"For service month of April and May\"."}, {"qb": "1789", "num": "819340-CC", "a": 3800, "d": "2024-05-15", "m": "check", "ref": "108081657", "n": "3,800.00 of a 7,600.00 payment, QB memo \"For service month of April and May\"."}, {"qb": "1878", "num": "1000027(13)-CC", "a": 3800, "d": "2024-06-12", "m": "check", "ref": "541", "n": "QB memo \"Admin handed in late\"."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='cn.|cf.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('5b36c202eccc0d8fc343a913085845e7','cc192eae159e9287c56ed5016fd417e0')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg) and not (a.number='819326-JS' and a.resident_id='2454bfc6-15e4-40f6-ab9a-a8a7ca47fa63') and not (a.number='1186044-SM' and a.resident_id='2a0c8317-c50c-4042-897c-0edf5478ec89') and not (a.number='1200033-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200038-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200043-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='01200032-LS' and a.resident_id='b40afad4-bbdc-57a7-980d-436ddc66a7f5')
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Cn.', 'Cf.', '1901-01-01', 'cn.|cf.|1901-01-01', 'discharged', v_llc, '2024-02-08', '2024-09-19',
          'Former resident, created from the QuickBooks legacy import. Admitted 2024-02-08 (QuickBooks customer notes); moved out about 2024-09-19 (QuickBooks billed September 1-19 prorated); imported billing ends 2024-06-30 because July to September 2024 are held for review.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-02-08', '2024-09-19', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, home #2 Love and Serenity II (5942 Park Village Street)). Admitted 2024-02-08 (QuickBooks customer notes); moved out about 2024-09-19 (QuickBooks billed September 1-19 prorated); imported billing ends 2024-06-30 because July to September 2024 are held for review.');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

Date of admission 2/8/2024. Rate $3,800. QuickBooks notes: "As of 07/2024 can only afford $1500" and "$6,906.67 removed for cleaning up the books". A $500.00 deposit (QB sales receipt 01200061, 2/15/2024) was applied as a -500.00 line on the February 2024 invoice. Held for review (not imported): QB invoices 100037 (July 2024, 3,800.00), 100052 (August 2024, 3,800.00) and 100070 (September 1-19 2024, 2,406.67 plus a 100.00 late fee), with QB payments 2095 (2,200.00) and 2153 (1,000.00) and QB credit memo 2774 (6,906.67, "adjust balance for deletion") that cleared the rest.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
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
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 17582.76 or (v_out->>'pay_total')::numeric <> 17582.76
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 17582.76 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 8
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 5}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Cn.Cf. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Cn.Cf. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-P3-B04';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_res uuid := '727e2976-e30c-5afb-b2a2-f65dd5ed6eac';
  v_stay uuid := '14fcfc9d-998f-5ff5-b6fd-168c4900521a';
  v_note uuid := 'd68102d9-be2d-5873-99cb-1640dd004671';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-22 | Love and Serenity QB customer 141';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 5000, "s": "2023-08-09", "e": "2024-01-31", "rt": "monthly", "id": "5cafc8af-a53c-5218-aa56-8533bb3459c0", "n": "Historical profile from QuickBooks legacy import (Love and Serenity Home Care, QB customer 141). Private Pay (Full); monthly rate 5,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1200033", "num": "1200033-CM", "dt": "2023-09-14", "due": "2023-09-28", "ps": "2023-08-09", "pe": "2023-09-08", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "844", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1200033 (id 844), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,200,033)."}, {"lf": false, "leg": "1186013", "num": "1186013-CM", "dt": "2023-09-22", "due": "2023-10-10", "ps": "2023-09-09", "pe": "2023-10-08", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "946", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1186013 (id 946), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,186,013)."}, {"lf": false, "leg": "1186044", "num": "1186044-CM", "dt": "2023-11-21", "due": "2023-12-10", "ps": "2023-10-09", "pe": "2023-11-08", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "1038", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1186044 (id 1038), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,186,044)."}, {"lf": false, "leg": "1000025", "num": "1000025-CM", "dt": "2023-12-13", "due": "2023-12-28", "ps": "2023-11-09", "pe": "2023-12-08", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "1082", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1000025 (id 1082), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,000,025)."}, {"lf": false, "leg": "1200032", "num": "1200032-CM", "dt": "2023-12-31", "due": "2024-01-30", "ps": "2023-12-09", "pe": "2023-12-31", "tot": 3709.68, "paid": 3709.68, "wo": 0.0, "st": "paid", "qid": "843", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1200032 (id 843), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,200,032)."}, {"lf": false, "leg": "01200043", "num": "01200043-CM", "dt": "2024-01-05", "due": "2024-01-19", "ps": "2024-01-01", "pe": "2024-01-31", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "1328", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 01200043 (id 1328), billed to Private Pay (Full). QuickBooks billed the full month; moved out 1/23/2024. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,200,043)."}]'::jsonb;
  j_line jsonb := '[{"num": "1200033-CM", "d": "Room - August 9 to September 8, 2023 (period inferred)", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2023-08-09", "pe": "2023-09-08"}, {"num": "1186013-CM", "d": "Room - September 9 to October 8, 2023 (period inferred)", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2023-09-09", "pe": "2023-10-08"}, {"num": "1186044-CM", "d": "Room - October 9 to November 8, 2023 (period inferred)", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2023-10-09", "pe": "2023-11-08"}, {"num": "1000025-CM", "d": "Room - November 9 to December 8, 2023 (QB text \"11/13 to 12/13\")", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2023-11-09", "pe": "2023-12-08"}, {"num": "1200032-CM", "d": "Room - December 9-31, 2023 prorated (23/31 x 5,000)", "ct": "room_and_board", "q": 1, "u": 3709.68, "a": 3709.68, "ps": "2023-12-09", "pe": "2023-12-31"}, {"num": "01200043-CM", "d": "Room - January 2024", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2024-01-01", "pe": "2024-01-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1055", "num": "1200033-CM", "a": 5000, "d": "2023-11-02", "m": "check", "ref": "5059, 5142", "n": "5,000.00 of a 10,000.00 payment (QB check numbers 5059, 5142)."}, {"qb": "1055", "num": "1186044-CM", "a": 5000, "d": "2023-11-02", "m": "check", "ref": "5059, 5142", "n": "5,000.00 of a 10,000.00 payment (QB check numbers 5059, 5142)."}, {"qb": "1078", "num": "1186013-CM", "a": 5000, "d": "2023-11-20", "m": "check", "ref": "5188", "n": ""}, {"qb": "1262", "num": "1000025-CM", "a": 5000, "d": "2023-12-18", "m": "check", "ref": "5273", "n": "QB memo \"Ref 1000025\"."}, {"qb": "1362", "num": "01200043-CM", "a": 5000, "d": "2024-01-16", "m": "check", "ref": "4813519", "n": "QB memo \"This check was from the county - not ASC\"."}, {"qb": "1603", "num": "1200032-CM", "a": 3709.68, "d": "2024-03-28", "m": "check", "ref": "4815555", "n": ""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='ce.|mt.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('946073a6622edf390d34ced975b664c7','00b533713bf4bc53f7ddce62aae2578f')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg) and not (a.number='819326-JS' and a.resident_id='2454bfc6-15e4-40f6-ab9a-a8a7ca47fa63') and not (a.number='1186044-SM' and a.resident_id='2a0c8317-c50c-4042-897c-0edf5478ec89') and not (a.number='1200033-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200038-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200043-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='01200032-LS' and a.resident_id='b40afad4-bbdc-57a7-980d-436ddc66a7f5')
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Ce.', 'Mt.', '1901-01-01', 'ce.|mt.|1901-01-01', 'discharged', v_llc, '2023-08-09', '2024-01-23',
          'Former resident, created from the QuickBooks legacy import. Private pay from 2023-08-09 and moved out 2024-01-23 (QuickBooks customer notes); QuickBooks billed through 2024-01-31.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2023-08-09', '2024-01-23', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, home #2 Love and Serenity II (5942 Park Village Street)). Private pay from 2023-08-09 and moved out 2024-01-23 (QuickBooks customer notes); QuickBooks billed through 2024-01-31.');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

Private pay from 8/9/2023 (QuickBooks customer marked "ASC", A Senior Connection). Moved out 1/23/2024. Rate $5,000. QuickBooks notes say Home III, Shaw River Way (no such home in the CRM; recorded at home #2). QuickBooks invoices carry no service period except 1000025 ("11/13 to 12/13") and 1200032 ("Prorated Dec 12/09/23-12/31/23"); the CRM periods are monthly cycles from 8/9 in invoice order (inferred). The January 2024 payment came from the county, not the family (QB memo).',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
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
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 28709.68 or (v_out->>'pay_total')::numeric <> 28709.68
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 28709.68 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 6}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Ce.Mt. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Ce.Mt. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-P3-B04';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_res uuid := '836bfafe-a6d3-545d-8607-949c811838c3';
  v_stay uuid := '30163fc6-6ba7-5486-ba82-87aaac3486fa';
  v_note uuid := '68afca36-1669-5654-9d50-22b9a1fee2b2';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-22 | Love and Serenity QB customer 146';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 5000, "s": "2023-10-11", "e": "2024-01-29", "rt": "monthly", "id": "56984460-5780-5cf9-969b-aca846d13c66", "n": "Historical profile from QuickBooks legacy import (Love and Serenity Home Care, QB customer 146). Private Pay (Full); monthly rate 5,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1186043", "num": "1186043-WP", "dt": "2023-10-22", "due": "2023-11-10", "ps": "2023-10-11", "pe": "2023-10-31", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "1037", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1186043 (id 1037), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,186,043)."}, {"lf": false, "leg": "1186033", "num": "1186033-WP", "dt": "2023-09-30", "due": "2023-10-30", "ps": "2023-11-01", "pe": "2023-11-30", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "1010", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1186033 (id 1010), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,186,033)."}, {"lf": false, "leg": "1000023", "num": "1000023-WP", "dt": "2023-11-21", "due": "2023-12-10", "ps": "2023-12-01", "pe": "2023-12-31", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "1080", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1000023 (id 1080), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,000,023)."}, {"lf": false, "leg": "01200031", "num": "01200031-WP", "dt": "2023-12-20", "due": "2024-01-01", "ps": "2024-01-01", "pe": "2024-01-29", "tot": 4677.42, "paid": 4677.42, "wo": 0.0, "st": "paid", "qid": "1246", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 01200031 (id 1246), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,200,031)."}]'::jsonb;
  j_line jsonb := '[{"num": "1186043-WP", "d": "Room - October 11-31, 2023 prorated (21 days)", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2023-10-11", "pe": "2023-10-31"}, {"num": "1186033-WP", "d": "Room - November 2023 (period inferred; QB invoice has no period)", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2023-11-01", "pe": "2023-11-30"}, {"num": "1000023-WP", "d": "Room - December 2023", "ct": "room_and_board", "q": 1, "u": 5000, "a": 5000, "ps": "2023-12-01", "pe": "2023-12-31"}, {"num": "01200031-WP", "d": "Room - January 1-29, 2024 prorated", "ct": "room_and_board", "q": 1, "u": 4677.42, "a": 4677.42, "ps": "2024-01-01", "pe": "2024-01-29"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1031", "num": "1186033-WP", "a": 5000, "d": "2023-10-18", "m": "check", "ref": "3849, 3850", "n": "Two checks (QB numbers 3850, 3849)."}, {"qb": "1065", "num": "1186043-WP", "a": 3500, "d": "2023-11-13", "m": "check", "ref": "3856", "n": ""}, {"qb": "1281", "num": "1000023-WP", "a": 5000, "d": "2023-12-29", "m": "check", "ref": "3858", "n": "QB memo \"Dec\"."}, {"qb": "1282", "num": "01200031-WP", "a": 4677.42, "d": "2023-12-29", "m": "check", "ref": "3859", "n": "4,677.42 of a 5,000.00 check; QB applied the other 322.58 to clearing invoice 100149 (held)."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='wx.|ph.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('07835c0ed747761b0fa5e4b1c440c674','bfd9c18106c5b66e5df6edbf6325d4e8')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg) and not (a.number='819326-JS' and a.resident_id='2454bfc6-15e4-40f6-ab9a-a8a7ca47fa63') and not (a.number='1186044-SM' and a.resident_id='2a0c8317-c50c-4042-897c-0edf5478ec89') and not (a.number='1200033-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200038-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200043-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='01200032-LS' and a.resident_id='b40afad4-bbdc-57a7-980d-436ddc66a7f5')
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Wx.', 'Ph.', '1901-01-01', 'wx.|ph.|1901-01-01', 'deceased', v_llc, '2023-10-11', '2024-01-29',
          'Former resident, created from the QuickBooks legacy import. Admitted 2023-10-11 and passed away 2024-01-29 (QuickBooks customer notes).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2023-10-11', '2024-01-29', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, home #2 Love and Serenity II (5942 Park Village Street)). Admitted 2023-10-11 and passed away 2024-01-29 (QuickBooks customer notes).');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

Date of admission 10/11/2023. Passed away 1/29/2024. Rate $5,000, Home 2. QB invoice 1186033 is dated 9/30/2023 with no period; recorded as November 2023 (inferred: the other invoices cover October, December and January). Held for review (not imported): QB invoice 100149 (322.58, "clearing overpayment") with the 322.58 part of QB payment 1282.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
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
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 18177.42 or (v_out->>'pay_total')::numeric <> 18177.42
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 18177.42 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Wx.Ph. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Wx.Ph. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-P3-B04';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_res uuid := '05e431bc-e458-51f5-a671-f12acbf14bac';
  v_stay uuid := 'bd7c2621-bb7f-5d40-b33e-cf9dfc20ff3b';
  v_note uuid := '8b4db07a-76e0-5066-b3e2-c0a241490e9c';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-22 | Love and Serenity QB customer 263';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3800, "s": "2024-09-24", "e": "2025-01-31", "rt": "monthly", "id": "4aa3ace5-2f49-55b3-a57f-bd29f8def00b", "n": "Historical profile from QuickBooks legacy import (Love and Serenity Home Care, QB customer 263). Private Pay (Full); monthly rate 3,800.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100097", "num": "100097-EO", "dt": "2024-09-24", "due": "2024-10-10", "ps": "2024-09-24", "pe": "2024-09-30", "tot": 886.69, "paid": 886.69, "wo": 0.0, "st": "paid", "qid": "2194", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100097 (id 2194), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (100,097)."}, {"lf": false, "leg": "100096", "num": "100096-EO", "dt": "2024-09-24", "due": "2024-10-07", "ps": "2024-10-01", "pe": "2024-10-31", "tot": 3800.0, "paid": 3800.0, "wo": 0.0, "st": "paid", "qid": "2192", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100096 (id 2192), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (100,096)."}, {"lf": false, "leg": "100108", "num": "100108-EO", "dt": "2024-10-17", "due": "2024-10-30", "ps": "2024-11-01", "pe": "2024-11-30", "tot": 3800.0, "paid": 3800.0, "wo": 0.0, "st": "paid", "qid": "2221", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100108 (id 2221), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (100,108)."}, {"lf": false, "leg": "100131", "num": "100131-EO", "dt": "2024-11-18", "due": "2024-12-10", "ps": "2024-12-01", "pe": "2024-12-31", "tot": 3800.0, "paid": 3800.0, "wo": 0.0, "st": "paid", "qid": "2286", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100131 (id 2286), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (100,131)."}, {"lf": false, "leg": "100144", "num": "100144-EO", "dt": "2024-12-18", "due": "2025-01-01", "ps": "2025-01-01", "pe": "2025-01-31", "tot": 3300.0, "paid": 3300.0, "wo": 0.0, "st": "paid", "qid": "2576", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100144 (id 2576), billed to Private Pay (Full). QB billed all of January 2025; the resident passed away 1/26/2025. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,144)."}]'::jsonb;
  j_line jsonb := '[{"num": "100097-EO", "d": "Room - September 24-30, 2024 prorated (7 x 126.67)", "ct": "room_and_board", "q": 1, "u": 886.69, "a": 886.69, "ps": "2024-09-24", "pe": "2024-09-30"}, {"num": "100096-EO", "d": "Room - October 2024", "ct": "room_and_board", "q": 1, "u": 3800, "a": 3800, "ps": "2024-10-01", "pe": "2024-10-31"}, {"num": "100108-EO", "d": "Room - November 2024", "ct": "room_and_board", "q": 1, "u": 3800, "a": 3800, "ps": "2024-11-01", "pe": "2024-11-30"}, {"num": "100131-EO", "d": "Room - December 2024", "ct": "room_and_board", "q": 1, "u": 3800, "a": 3800, "ps": "2024-12-01", "pe": "2024-12-31"}, {"num": "100144-EO", "d": "Room - January 2025", "ct": "room_and_board", "q": 1, "u": 3800, "a": 3800, "ps": "2025-01-01", "pe": "2025-01-31"}, {"num": "100144-EO", "d": "Credit from deposit (QB line)", "ct": "credit", "q": 1, "u": -500, "a": -500, "ps": "2025-01-01", "pe": "2025-01-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2193", "num": "100096-EO", "a": 3800, "d": "2024-09-24", "m": "check", "ref": "", "n": "3,800.00 of a 4,000.00 payment; QB applied the other 200.00 to invoice 100097."}, {"qb": "2193", "num": "100097-EO", "a": 200, "d": "2024-09-24", "m": "check", "ref": "", "n": "200.00 of a 4,000.00 payment."}, {"qb": "2580", "num": "100097-EO", "a": 300, "d": "2024-09-24", "m": "other", "ref": "", "n": "QB shows no method; entered in QB on 12/23/2024."}, {"qb": "2581", "num": "100097-EO", "a": 386.69, "d": "2024-09-24", "m": "other", "ref": "", "n": "QB shows no method; entered in QB on 12/23/2024."}, {"qb": "2252", "num": "100108-EO", "a": 3800, "d": "2024-10-22", "m": "check", "ref": "", "n": ""}, {"qb": "2586", "num": "100131-EO", "a": 3800, "d": "2024-12-26", "m": "check", "ref": "1760", "n": "QB memo \"PIF with Check # 1760\"."}, {"qb": "2599", "num": "100144-EO", "a": 3300, "d": "2025-01-09", "m": "other", "ref": "", "n": "QB shows no method."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='el.|rg.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('3f586f4d70652ce6e020aff71e3b2947')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg) and not (a.number='819326-JS' and a.resident_id='2454bfc6-15e4-40f6-ab9a-a8a7ca47fa63') and not (a.number='1186044-SM' and a.resident_id='2a0c8317-c50c-4042-897c-0edf5478ec89') and not (a.number='1200033-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200038-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200043-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='01200032-LS' and a.resident_id='b40afad4-bbdc-57a7-980d-436ddc66a7f5')
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'El.', 'Rg.', '1901-01-01', 'el.|rg.|1901-01-01', 'deceased', v_llc, '2024-09-24', '2025-01-26',
          'Former resident, created from the QuickBooks legacy import. Admitted 2024-09-24 and passed away 2025-01-26 (QuickBooks customer notes); QuickBooks billed through 2025-01-31.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-09-24', '2025-01-26', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, home #2 Love and Serenity II (5942 Park Village Street)). Admitted 2024-09-24 and passed away 2025-01-26 (QuickBooks customer notes); QuickBooks billed through 2025-01-31.');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

Date of admission 9/24/2024. Passed away 1/26/2025. Rate $3,800, Home 2. The January 2025 invoice carries a -500.00 "Credit from Deposit" line; QuickBooks has no record of the deposit itself. QB payments 2580 and 2581 (dated 9/24/2024) were entered in QuickBooks on 12/23/2024. Two QuickBooks bank deposits (3,212.43 "XX1760" and 3,300.00 "XX6902") were coded straight to income and are not imported.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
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
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 15586.69 or (v_out->>'pay_total')::numeric <> 15586.69
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 15586.69 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 5}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import El.Rg. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import El.Rg. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-P3-B04';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_res uuid := 'ac71a4d0-a1bf-5621-b514-58906ef06b5b';
  v_stay uuid := 'b6a69411-dd0a-5752-b76a-c3f2e05bcb25';
  v_note uuid := '05688aee-49e6-569e-b2e1-73f9f3ea4c4e';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-22 | Love and Serenity QB customer 129';
  j_prof jsonb := '[{"pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 3800, "s": "2023-05-23", "e": "2023-08-23", "rt": "monthly", "id": "2f492d7e-5b55-5af8-a2bb-80755fabc8c3", "n": "Historical profile from QuickBooks legacy import (Love and Serenity Home Care, QB customer 129). Kaiser; monthly rate 3,800.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "496,018", "num": "496018-EB", "dt": "2023-05-23", "due": "2023-06-22", "ps": "2023-05-23", "pe": "2023-05-31", "tot": 1143.0, "paid": 1143.0, "wo": 0.0, "st": "paid", "qid": "569", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 496,018 (id 569), billed to Kaiser. Paid in full in QuickBooks."}, {"lf": false, "leg": "496,032", "num": "496032-EB", "dt": "2023-06-12", "due": "2023-07-12", "ps": "2023-06-01", "pe": "2023-06-30", "tot": 3800.0, "paid": 3800.0, "wo": 0.0, "st": "paid", "qid": "612", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 496,032 (id 612), billed to Kaiser. Paid in full in QuickBooks."}, {"lf": false, "leg": "496,033", "num": "496033-EB", "dt": "2023-06-12", "due": "2023-07-12", "ps": "2023-07-01", "pe": "2023-07-31", "tot": 3800.0, "paid": 3800.0, "wo": 0.0, "st": "paid", "qid": "613", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 496,033 (id 613), billed to Kaiser. Paid in full in QuickBooks."}, {"lf": false, "leg": "93349", "num": "93349-EB", "dt": "2023-08-07", "due": "2023-09-06", "ps": "2023-08-01", "pe": "2023-08-23", "tot": 2913.0, "paid": 2913.0, "wo": 0.0, "st": "paid", "qid": "710", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 93349 (id 710), billed to Kaiser. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "496018-EB", "d": "Room - May 23-31, 2023 prorated (9 days)", "ct": "room_and_board", "q": 1, "u": 1143, "a": 1143, "ps": "2023-05-23", "pe": "2023-05-31"}, {"num": "496032-EB", "d": "Room - June 2023", "ct": "room_and_board", "q": 1, "u": 3800, "a": 3800, "ps": "2023-06-01", "pe": "2023-06-30"}, {"num": "496033-EB", "d": "Room - July 2023", "ct": "room_and_board", "q": 1, "u": 3800, "a": 3800, "ps": "2023-07-01", "pe": "2023-07-31"}, {"num": "93349-EB", "d": "Room - August 1-23, 2023 prorated (23 days)", "ct": "room_and_board", "q": 1, "u": 2913, "a": 2913, "ps": "2023-08-01", "pe": "2023-08-23"}]'::jsonb;
  j_pay jsonb := '[{"qb": "870", "num": "496018-EB", "a": 1143, "d": "2023-07-31", "m": "other", "ref": "", "n": "QB shows no method."}, {"qb": "871", "num": "496032-EB", "a": 3800, "d": "2023-09-13", "m": "other", "ref": "", "n": "QB shows no method."}, {"qb": "872", "num": "496033-EB", "a": 3800, "d": "2023-09-13", "m": "other", "ref": "", "n": "QB shows no method."}, {"qb": "950", "num": "93349-EB", "a": 2913, "d": "2023-09-29", "m": "ach", "ref": "", "n": "QB payment method id 4."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='ea.|bd.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('2d270af504e4c8c7b0767a7e609c886c')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a')) <> 1 or (select count(*) from accounting_customer where id in ('71c5d3b9-dbe0-4558-933e-50aaeca8dcb0')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg) and not (a.number='819326-JS' and a.resident_id='2454bfc6-15e4-40f6-ab9a-a8a7ca47fa63') and not (a.number='1186044-SM' and a.resident_id='2a0c8317-c50c-4042-897c-0edf5478ec89') and not (a.number='1200033-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200038-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200043-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='01200032-LS' and a.resident_id='b40afad4-bbdc-57a7-980d-436ddc66a7f5')
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Ea.', 'Bd.', '1901-01-01', 'ea.|bd.|1901-01-01', 'discharged', v_llc, '2023-05-23', '2023-08-23',
          'Former resident, created from the QuickBooks legacy import. Admitted 2023-05-23 under Kaiser and left 2023-08-23 (QuickBooks customer notes and invoices).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2023-05-23', '2023-08-23', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, home #2 Love and Serenity II (5942 Park Village Street)). Admitted 2023-05-23 under Kaiser and left 2023-08-23 (QuickBooks customer notes and invoices).');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

Kaiser placement, date of admission 5/23/2023 (bed held from 5/16). Rate $3,800. QuickBooks notes: Kaiser pays in full for only 3 months, then to a shelter. QuickBooks notes say Home 3 (no such home in the CRM; recorded at home #2).',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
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
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 11656.0 or (v_out->>'pay_total')::numeric <> 11656.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 11656.0 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"2d94da69-57c0-42bd-a873-bae3f88a132a": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Ea.Bd. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Ea.Bd. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-P3-B04';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_res uuid := 'b3eac6eb-e5d6-5a38-82f7-817d3cf69ebf';
  v_stay uuid := '951b1fbd-0b8e-5c4f-a868-870441c3c833';
  v_note uuid := '0041d9e8-23a3-5729-baec-e9a98cf80d53';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-22 | Love and Serenity QB customer 266';
  j_prof jsonb := '[{"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 786.55, "s": "2024-09-23", "e": "2024-10-31", "rt": "monthly", "id": "b5efed67-a44d-5fd3-a453-f7849b1c88b2", "n": "Historical profile from QuickBooks legacy import (Love and Serenity Home Care, QB customer 266). Private Pay (Resident''s Portion); monthly rate 786.55. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100106", "num": "100106-BW", "dt": "2024-10-10", "due": "2024-10-23", "ps": "2024-09-23", "pe": "2024-09-30", "tot": 224.76, "paid": 224.76, "wo": 0.0, "st": "paid", "qid": "2209", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100106 (id 2209), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks. QuickBooks shows the number with commas (100,106)."}, {"lf": false, "leg": "100107", "num": "100107-BW", "dt": "2024-10-11", "due": "2024-10-24", "ps": "2024-10-01", "pe": "2024-10-31", "tot": 821.55, "paid": 821.55, "wo": 0.0, "st": "paid", "qid": "2211", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100107 (id 2211), billed to Private Pay (Resident''s Portion). Paid in full in QuickBooks. QuickBooks shows the number with commas (100,107)."}]'::jsonb;
  j_line jsonb := '[{"num": "100106-BW", "d": "Resident portion - September 23-30, 2024 prorated (8 x 26.22)", "ct": "room_and_board", "q": 1, "u": 209.76, "a": 209.76, "ps": "2024-09-23", "pe": "2024-09-30"}, {"num": "100106-BW", "d": "Bank fee - ACH (QB line)", "ct": "other", "q": 1, "u": 15, "a": 15, "ps": "2024-09-23", "pe": "2024-09-30"}, {"num": "100107-BW", "d": "Resident portion - October 2024", "ct": "room_and_board", "q": 1, "u": 786.55, "a": 786.55, "ps": "2024-10-01", "pe": "2024-10-31"}, {"num": "100107-BW", "d": "Amount requested from client (QB line \"$20 REQUESTED FROM CLIENT\")", "ct": "other", "q": 1, "u": 20, "a": 20, "ps": "2024-10-01", "pe": "2024-10-31"}, {"num": "100107-BW", "d": "Online bank fee (QB line)", "ct": "other", "q": 1, "u": 15, "a": 15, "ps": "2024-10-01", "pe": "2024-10-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2212", "num": "100107-BW", "a": 821.55, "d": "2024-10-11", "m": "ach", "ref": "114-617", "n": "QuickBooks Payments, payment ID 114-617; deposited with QB payment 2213 as one 1,046.31 Chase deposit on 10/19/2024."}, {"qb": "2213", "num": "100106-BW", "a": 224.76, "d": "2024-10-11", "m": "ach", "ref": "121-067", "n": "QuickBooks Payments, payment ID 121-067; deposited with QB payment 2212 as one 1,046.31 Chase deposit on 10/19/2024."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='bd.|wx.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('045af311517a76b8be0d5801c22e8d4c','2583201218674452318b045ac0a254ac')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 1 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg) and not (a.number='819326-JS' and a.resident_id='2454bfc6-15e4-40f6-ab9a-a8a7ca47fa63') and not (a.number='1186044-SM' and a.resident_id='2a0c8317-c50c-4042-897c-0edf5478ec89') and not (a.number='1200033-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200038-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200043-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='01200032-LS' and a.resident_id='b40afad4-bbdc-57a7-980d-436ddc66a7f5')
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Bd.', 'Wx.', '1901-01-01', 'bd.|wx.|1901-01-01', 'discharged', v_llc, '2024-09-23', '2024-10-31',
          'Former resident, created from the QuickBooks legacy import. Admitted 2024-09-23 (QuickBooks customer notes); last billed day 2024-10-31 (no move-out date in QuickBooks).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-09-23', '2024-10-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, home #2 Love and Serenity II (5942 Park Village Street)). Admitted 2024-09-23 (QuickBooks customer notes); last billed day 2024-10-31 (no move-out date in QuickBooks).');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

Date of admission 9/23/2024. Resident''s portion only, $786.55 per month, private room. QuickBooks invoices after October 2024 were voided. Paid through QuickBooks Payments (bank fee lines kept as billed).',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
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
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 1046.31 or (v_out->>'pay_total')::numeric <> 1046.31
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 1046.31 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"8b9b9573-03e5-488f-80c8-a750ce08d6f2": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Bd.Wx. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Bd.Wx. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-P3-B04';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_res uuid := 'b1705e50-6ee3-5b94-8b0a-7a9d4e041535';
  v_stay uuid := 'c0fed4f6-90cc-55dd-8a1b-18c4c75e524e';
  v_note uuid := 'b0849540-8018-53e4-8dc8-a93f79f53461';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-22 | Love and Serenity QB customer 20';
  j_prof jsonb := '[{"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 1650, "s": "2022-10-13", "e": "2022-10-19", "rt": "monthly", "id": "ba597131-241e-538e-9fde-1bc6ae27640a", "n": "Historical profile from QuickBooks legacy import (Love and Serenity Home Care, QB customer 20). MasterCare Long-Term; monthly rate 1,650.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "492000", "num": "492000-RL", "dt": "2022-12-20", "due": "2023-01-01", "ps": "2022-10-13", "pe": "2022-10-19", "tot": 1650.0, "paid": 1650.0, "wo": 0.0, "st": "paid", "qid": "51", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 492000 (id 51), billed to MasterCare Long-Term. Paid in full in QuickBooks. QuickBooks shows the number with commas (492,000)."}]'::jsonb;
  j_line jsonb := '[{"num": "492000-RL", "d": "One-to-one caregiver - 10/13/2022, 5 h x $25", "ct": "care_service", "q": 1, "u": 125, "a": 125, "ps": "2022-10-13", "pe": "2022-10-19"}, {"num": "492000-RL", "d": "One-to-one caregiver - 10/14/2022, 12 h x $25", "ct": "care_service", "q": 1, "u": 300, "a": 300, "ps": "2022-10-13", "pe": "2022-10-19"}, {"num": "492000-RL", "d": "One-to-one caregiver - 10/15/2022, 8 h x $25", "ct": "care_service", "q": 1, "u": 200, "a": 200, "ps": "2022-10-13", "pe": "2022-10-19"}, {"num": "492000-RL", "d": "One-to-one caregiver - 10/16/2022, 5 h x $25", "ct": "care_service", "q": 1, "u": 125, "a": 125, "ps": "2022-10-13", "pe": "2022-10-19"}, {"num": "492000-RL", "d": "One-to-one caregiver - 10/17/2022, 12 h x $25", "ct": "care_service", "q": 1, "u": 300, "a": 300, "ps": "2022-10-13", "pe": "2022-10-19"}, {"num": "492000-RL", "d": "One-to-one caregiver - 10/18/2022, 12 h x $25", "ct": "care_service", "q": 1, "u": 300, "a": 300, "ps": "2022-10-13", "pe": "2022-10-19"}, {"num": "492000-RL", "d": "One-to-one caregiver - 10/19/2022, 12 h x $25", "ct": "care_service", "q": 1, "u": 300, "a": 300, "ps": "2022-10-13", "pe": "2022-10-19"}]'::jsonb;
  j_pay jsonb := '[{"qb": "554", "num": "492000-RL", "a": 1650, "d": "2023-06-01", "m": "check", "ref": "", "n": "QB shows no check number."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='rn.|lb.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('502e4ef3187956b7da1023ab4170ad0d','ecd315978ddec99d9dfe4b278dc48a45','53f2a255f9aa83266ac348eeb644e668','e18d4d77fb952c78d1fcfc54d80232aa')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b')) <> 1 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg) and not (a.number='819326-JS' and a.resident_id='2454bfc6-15e4-40f6-ab9a-a8a7ca47fa63') and not (a.number='1186044-SM' and a.resident_id='2a0c8317-c50c-4042-897c-0edf5478ec89') and not (a.number='1200033-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200038-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200043-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='01200032-LS' and a.resident_id='b40afad4-bbdc-57a7-980d-436ddc66a7f5')
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Rn.', 'Lb.', '1901-01-01', 'rn.|lb.|1901-01-01', 'discharged', v_llc, '2022-10-13', '2022-10-19',
          'Former resident, created from the QuickBooks legacy import. QuickBooks billed one-to-one caregiver hours 2022-10-13 to 2022-10-19 only; no admission or move-out date in QuickBooks.', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2022-10-13', '2022-10-19', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, home #2 Love and Serenity II (5942 Park Village Street)). QuickBooks billed one-to-one caregiver hours 2022-10-13 to 2022-10-19 only; no admission or move-out date in QuickBooks.');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

One QuickBooks invoice only: one-to-one caregiver hours 10/13-10/19/2022 at $25 per hour (66 hours), billed to the MasterCare office address. Recorded under MasterCare Long-Term; the profile rate is the invoice total, not a monthly rate. Home not stated in QuickBooks (recorded at home #2).',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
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
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 1650.0 or (v_out->>'pay_total')::numeric <> 1650.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 1650.0 or (v_out->>'line_count')::int <> 7 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Rn.Lb. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Rn.Lb. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-P3-B04';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_res uuid := 'a7d7aef1-590f-5f2a-9342-32391b39b2c4';
  v_stay uuid := '99cdd863-d484-5d1e-b52a-e4052fe376e3';
  v_note uuid := 'd4eeeb63-8e34-5d6b-a2ea-47fb757110a5';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-22 | Love and Serenity QB customer 125';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3500, "s": "2023-05-12", "e": "2023-05-31", "rt": "monthly", "id": "251ba54c-48af-5bff-a841-b80bd094c544", "n": "Historical profile from QuickBooks legacy import (Love and Serenity Home Care, QB customer 125). Private Pay (Full); monthly rate 3,500.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "496,017", "num": "496017-RO", "dt": "2023-05-16", "due": "2023-06-10", "ps": "2023-05-12", "pe": "2023-05-31", "tot": 2333.33, "paid": 2333.33, "wo": 0.0, "st": "paid", "qid": "529", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 496,017 (id 529), billed to Private Pay (Full). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "496017-RO", "d": "Room - May 12-31, 2023 prorated (20 days)", "ct": "room_and_board", "q": 1, "u": 2333.33, "a": 2333.33, "ps": "2023-05-12", "pe": "2023-05-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "629", "num": "496017-RO", "a": 2333.33, "d": "2023-06-20", "m": "other", "ref": "", "n": "QB shows no method."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='rd.|or.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('1f94bf586969f5d950f2b8ebb2639db6','5ed8be4953bee1bf7e201b4e4b68d70d')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg) and not (a.number='819326-JS' and a.resident_id='2454bfc6-15e4-40f6-ab9a-a8a7ca47fa63') and not (a.number='1186044-SM' and a.resident_id='2a0c8317-c50c-4042-897c-0edf5478ec89') and not (a.number='1200033-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200038-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200043-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='01200032-LS' and a.resident_id='b40afad4-bbdc-57a7-980d-436ddc66a7f5')
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Rd.', 'Or.', '1901-01-01', 'rd.|or.|1901-01-01', 'discharged', v_llc, '2023-05-12', '2023-05-31',
          'Former resident, created from the QuickBooks legacy import. Admitted 2023-05-12 (QuickBooks customer notes); last billed day 2023-05-31 (later QuickBooks invoices are $0.00 or voided).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2023-05-12', '2023-05-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, home #2 Love and Serenity II (5942 Park Village Street)). Admitted 2023-05-12 (QuickBooks customer notes); last billed day 2023-05-31 (later QuickBooks invoices are $0.00 or voided).');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

Date of admission 5/12/2023. Rate $3,500. QuickBooks notes say Home 3 (no such home in the CRM; recorded at home #2). Later QuickBooks invoices were $0.00 or voided and are not imported.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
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
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 2333.33 or (v_out->>'pay_total')::numeric <> 2333.33
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 2333.33 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Rd.Or. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Rd.Or. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-P3-B04';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_res uuid := '43c3d9eb-1350-5263-b1ff-43d33c5dec7b';
  v_stay uuid := '8badf4a0-2d2d-5834-95f2-c177742b99bd';
  v_note uuid := '0a70ccd0-8a03-5a58-a550-cd9c93489c5c';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-22 | Love and Serenity QB customer 149 (also 115, deleted)';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3500, "s": "2023-12-01", "e": "2024-01-31", "rt": "monthly", "id": "ea6982cf-b2b6-5ae6-90bd-21a97aa2b0f6", "n": "Historical profile from QuickBooks legacy import (Love and Serenity Home Care, QB customer 149 (also 115, deleted)). Private Pay (Full); monthly rate 3,500.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1000024", "num": "1000024-DF", "dt": "2023-11-21", "due": "2023-12-10", "ps": "2023-12-01", "pe": "2023-12-31", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "1081", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1000024 (id 1081), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,000,024)."}, {"lf": false, "leg": "01200038", "num": "01200038-DF", "dt": "2023-12-20", "due": "2024-01-10", "ps": "2024-01-01", "pe": "2024-01-31", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "1253", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 01200038 (id 1253), billed to Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (1,200,038)."}]'::jsonb;
  j_line jsonb := '[{"num": "1000024-DF", "d": "Shared room - December 2023", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2023-12-01", "pe": "2023-12-31"}, {"num": "01200038-DF", "d": "Shared room - January 2024", "ct": "room_and_board", "q": 1, "u": 3500, "a": 3500, "ps": "2024-01-01", "pe": "2024-01-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1157", "num": "1000024-DF", "a": 3500, "d": "2023-11-29", "m": "check", "ref": "1024", "n": ""}, {"qb": "1334", "num": "01200038-DF", "a": 3500, "d": "2024-01-08", "m": "check", "ref": "1026", "n": "QB memo \"Jan2024\"."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='dn.|fz.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('62352f547b678886dfd688cd550ca4e0','d91bb6426f5b1411dcbdb32d9fa16696','3797d64c3c7cd750f08bd4b9819f7bf2','fc88ccca7173296cf35fbc33f78ba68e')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg) and not (a.number='819326-JS' and a.resident_id='2454bfc6-15e4-40f6-ab9a-a8a7ca47fa63') and not (a.number='1186044-SM' and a.resident_id='2a0c8317-c50c-4042-897c-0edf5478ec89') and not (a.number='1200033-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200038-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200043-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='01200032-LS' and a.resident_id='b40afad4-bbdc-57a7-980d-436ddc66a7f5')
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Dn.', 'Fz.', '1901-01-01', 'dn.|fz.|1901-01-01', 'discharged', v_llc, '2023-12-01', '2024-01-31',
          'Former resident, created from the QuickBooks legacy import. Moved here from another home at the end of November 2023 (original admission 2021-10-22); hospitalized 2024-01-16, notice 2024-01-29; last billed day 2024-01-31 (QuickBooks customer notes).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2023-12-01', '2024-01-31', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, home #2 Love and Serenity II (5942 Park Village Street)). Moved here from another home at the end of November 2023 (original admission 2021-10-22); hospitalized 2024-01-16, notice 2024-01-29; last billed day 2024-01-31 (QuickBooks customer notes).');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

Moved here from the Love and Comfort home (Home 11) at the end of November 2023; original date of admission 10/22/2021. Rate $3,500, shared room. Hospitalized 1/16/2024, notice given 1/29/2024. QuickBooks had a second (deleted) customer record for her: its invoices were $0.00 and its one real invoice (244016, 3,755.00) was cancelled by a QuickBooks deletion credit memo; neither is imported. Later QuickBooks invoices were voided.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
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
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 7000.0 or (v_out->>'pay_total')::numeric <> 7000.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 7000.0 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Dn.Fz. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Dn.Fz. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-P3-B04';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_res uuid := 'd0048191-0c64-5819-becd-5fad34af996a';
  v_stay uuid := '17cd2f86-40db-5371-95fa-8730454dded7';
  v_note uuid := 'b6aec35c-3ff5-5e6b-9a78-662211951348';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-22 | Love and Serenity QB customer 238';
  j_prof jsonb := '[{"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 6000, "s": "2024-05-31", "e": "2024-07-31", "rt": "monthly", "id": "89435f17-7277-5cc4-bebf-ff0524b76a6b", "n": "Historical profile from QuickBooks legacy import (Love and Serenity Home Care, QB customer 238). MasterCare Long-Term; monthly rate 6,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "10021", "num": "10021-LG", "dt": "2024-05-31", "due": "2024-07-15", "ps": "2024-05-31", "pe": "2024-05-31", "tot": 96.78, "paid": 96.78, "wo": 0.0, "st": "paid", "qid": "1847", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 10021 (id 1847), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": false, "leg": "10022", "num": "10022-LG", "dt": "2024-05-20", "due": "2024-07-04", "ps": "2024-06-01", "pe": "2024-06-30", "tot": 1935.36, "paid": 1935.36, "wo": 0.0, "st": "paid", "qid": "1848", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 10022 (id 1848), billed to MasterCare Long-Term. Paid in full in QuickBooks."}, {"lf": false, "leg": "100041", "num": "100041-LG", "dt": "2024-06-20", "due": "2024-08-04", "ps": "2024-07-01", "pe": "2024-07-31", "tot": 3000.0, "paid": 3000.0, "wo": 0.0, "st": "paid", "qid": "1929", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 100041 (id 1929), billed to MasterCare Long-Term. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,041)."}]'::jsonb;
  j_line jsonb := '[{"num": "10021-LG", "d": "Room - May 31, 2024 (1 day)", "ct": "room_and_board", "q": 1, "u": 193.55, "a": 193.55, "ps": "2024-05-31", "pe": "2024-05-31"}, {"num": "10021-LG", "d": "Shared cost (QB line)", "ct": "credit", "q": 1, "u": -96.77, "a": -96.77, "ps": "2024-05-31", "pe": "2024-05-31"}, {"num": "10022-LG", "d": "Room - June 2024", "ct": "room_and_board", "q": 1, "u": 6000, "a": 6000, "ps": "2024-06-01", "pe": "2024-06-30"}, {"num": "10022-LG", "d": "Shared cost (QB line)", "ct": "credit", "q": 1, "u": -3000, "a": -3000, "ps": "2024-06-01", "pe": "2024-06-30"}, {"num": "10022-LG", "d": "Client copay (QB line)", "ct": "credit", "q": 1, "u": -1064.64, "a": -1064.64, "ps": "2024-06-01", "pe": "2024-06-30"}, {"num": "100041-LG", "d": "Room - July 2024", "ct": "room_and_board", "q": 1, "u": 6000, "a": 6000, "ps": "2024-07-01", "pe": "2024-07-31"}, {"num": "100041-LG", "d": "Shared cost (QB line)", "ct": "credit", "q": 1, "u": -3000, "a": -3000, "ps": "2024-07-01", "pe": "2024-07-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2160", "num": "10021-LG", "a": 96.78, "d": "2024-09-12", "m": "ach", "ref": "", "n": "QB payment method id 8."}, {"qb": "2159", "num": "10022-LG", "a": 1935.36, "d": "2024-09-12", "m": "ach", "ref": "", "n": "QB payment method id 8."}, {"qb": "2158", "num": "100041-LG", "a": 3000, "d": "2024-09-12", "m": "ach", "ref": "", "n": "QB payment method id 8."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='lz.|gc.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('9ae8989d7ac335a1aa38e88a661226ab','a75e3b05738904d8b3e8a75a15cdfd2d','56a29099b16257f0859f75964b907178')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b')) <> 1 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg) and not (a.number='819326-JS' and a.resident_id='2454bfc6-15e4-40f6-ab9a-a8a7ca47fa63') and not (a.number='1186044-SM' and a.resident_id='2a0c8317-c50c-4042-897c-0edf5478ec89') and not (a.number='1200033-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200038-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200043-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='01200032-LS' and a.resident_id='b40afad4-bbdc-57a7-980d-436ddc66a7f5')
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Lz.', 'Gc.', '1901-01-01', 'lz.|gc.|1901-01-01', 'discharged', v_llc, '2024-05-31', '2024-08-01',
          'Former resident, created from the QuickBooks legacy import. Admitted 2024-05-31 and moved out 2024-08-01 (QuickBooks customer notes).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2024-05-31', '2024-08-01', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, home #2 Love and Serenity II (5942 Park Village Street)). Admitted 2024-05-31 and moved out 2024-08-01 (QuickBooks customer notes).');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

MasterCare Long-Term. Date of admission 5/31/2024, moved out 8/1/2024. Rate $6,000 less a shared cost of half and, for June, a client copay. QuickBooks notes say Home 3 (no such home in the CRM; recorded at home #2). Every invoice was paid by MasterCare; nothing is open.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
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
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 5032.14 or (v_out->>'pay_total')::numeric <> 5032.14
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 5032.14 or (v_out->>'line_count')::int <> 7 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Lz.Gc. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Lz.Gc. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-P3-B04';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_res uuid := 'bf635a23-98c9-5cb2-a92c-519afe3af8bc';
  v_stay uuid := '86f6ca25-f47a-5e83-9d08-f1e9ebc6b749';
  v_note uuid := 'c6c279d2-ff9a-5c88-93ac-609ef570adec';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-22 | Love and Serenity QB customer 289';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-07-15", "e": "2025-07-23", "rt": "daily", "id": "fe7e02f7-5e11-5b06-8770-5df741b2ba46", "n": "Historical profile from QuickBooks legacy import (Love and Serenity Home Care, QB customer 289). MasterCare Recuperative; daily rate 202.07. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100212", "num": "100212-LJ", "dt": "2025-07-17", "due": "2025-07-30", "ps": "2025-07-15", "pe": "2025-07-23", "tot": 1818.63, "paid": 1818.63, "wo": 0.0, "st": "paid", "qid": "3145", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100212 (id 3145), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,212)."}]'::jsonb;
  j_line jsonb := '[{"num": "100212-LJ", "d": "Recuperative care - July 15-23, 2025 (9 days x 202.07)", "ct": "room_and_board", "q": 1, "u": 1818.63, "a": 1818.63, "ps": "2025-07-15", "pe": "2025-07-23"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3904", "num": "100212-LJ", "a": 1818.63, "d": "2025-11-14", "m": "ach", "ref": "", "n": "QB payment method id 4; QB deposit account \"Cash & Cash Equivalents\"."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='lo.|jh.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('389be3ab8c8263139d6360f6ea4ec644')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg) and not (a.number='819326-JS' and a.resident_id='2454bfc6-15e4-40f6-ab9a-a8a7ca47fa63') and not (a.number='1186044-SM' and a.resident_id='2a0c8317-c50c-4042-897c-0edf5478ec89') and not (a.number='1200033-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200038-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200043-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='01200032-LS' and a.resident_id='b40afad4-bbdc-57a7-980d-436ddc66a7f5')
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Lo.', 'Jh.', '1901-01-01', 'lo.|jh.|1901-01-01', 'discharged', v_llc, '2025-07-15', '2025-07-23',
          'Former resident, created from the QuickBooks legacy import. MasterCare Recuperative stay 2025-07-15 to 2025-07-23 (QuickBooks invoice).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-07-15', '2025-07-23', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, home #2 Love and Serenity II (5942 Park Village Street)). MasterCare Recuperative stay 2025-07-15 to 2025-07-23 (QuickBooks invoice).');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

MasterCare Recuperative, 7/15-7/23/2025, $202.07 per day. QB payment 3904 sits in the QuickBooks account "Cash & Cash Equivalents"; QuickBooks also shows a bank deposit of the same amount on the same day in that account, coded to another customer (listed in the import report).',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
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
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 1818.63 or (v_out->>'pay_total')::numeric <> 1818.63
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 1818.63 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Lo.Jh. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Lo.Jh. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-P3-B04';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_res uuid := '3abfbb85-346a-565f-a0bf-8540c057f2a0';
  v_stay uuid := '82fb1a1f-dd85-5a70-be7a-69964d18b1b7';
  v_note uuid := '7aa6def6-856c-5628-bbdb-d58e5e55f451';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-22 | Love and Serenity QB customer 272';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-01-25", "e": "2025-02-04", "rt": "daily", "id": "a465eee6-9e58-5b1d-baf9-9cd2f4fa8fad", "n": "Historical profile from QuickBooks legacy import (Love and Serenity Home Care, QB customer 272). MasterCare Recuperative; daily rate 202.07. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100187", "num": "100187-TS", "dt": "2025-05-14", "due": "2025-05-27", "ps": "2025-01-25", "pe": "2025-02-04", "tot": 2020.7, "paid": 2020.7, "wo": 0.0, "st": "paid", "qid": "2986", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100187 (id 2986), billed to MasterCare Recuperative. Paid in full in QuickBooks. QuickBooks shows the number with commas (100,187)."}]'::jsonb;
  j_line jsonb := '[{"num": "100187-TS", "d": "Recuperative care - January 25 to February 4, 2025 (QB: 10 days x 202.07)", "ct": "room_and_board", "q": 1, "u": 2020.7, "a": 2020.7, "ps": "2025-01-25", "pe": "2025-02-04"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3007", "num": "100187-TS", "a": 2020.7, "d": "2025-06-09", "m": "other", "ref": "", "n": "QB shows no method."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='tk.|sf.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('1ca261bdcbf475e3a1297b7d568ea65d')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg) and not (a.number='819326-JS' and a.resident_id='2454bfc6-15e4-40f6-ab9a-a8a7ca47fa63') and not (a.number='1186044-SM' and a.resident_id='2a0c8317-c50c-4042-897c-0edf5478ec89') and not (a.number='1200033-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200038-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='1200043-KO' and a.resident_id='7713746a-2b3e-48ad-81dd-58ac21e58a2a') and not (a.number='01200032-LS' and a.resident_id='b40afad4-bbdc-57a7-980d-436ddc66a7f5')
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Tk.', 'Sf.', '1901-01-01', 'tk.|sf.|1901-01-01', 'deceased', v_llc, '2025-01-25', '2025-02-04',
          'Former resident, created from the QuickBooks legacy import. MasterCare Recuperative, admitted 2025-01-25 and passed away 2025-02-04 (QuickBooks customer notes).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2025-01-25', '2025-02-04', 'deceased', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, home #2 Love and Serenity II (5942 Park Village Street)). MasterCare Recuperative, admitted 2025-01-25 and passed away 2025-02-04 (QuickBooks customer notes).');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

MasterCare Recuperative, date of admission 1/25/2025, passed away 2/4/2025. QuickBooks billed 1/25-2/4/2025 as 10 days at $202.07 (invoice dated 5/14/2025).',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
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
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 2020.7 or (v_out->>'pay_total')::numeric <> 2020.7
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 2020.7 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Tk.Sf. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Tk.Sf. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
