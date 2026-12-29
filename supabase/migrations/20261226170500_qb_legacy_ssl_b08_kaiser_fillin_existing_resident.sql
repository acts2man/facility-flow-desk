-- Version 20261226170500 (later than live ledger max 20261226150300 and open PR stamps up to 20261226162100, read 2026-12-24).
-- QuickBooks legacy import, Sacramento Senior Living (CRM LLC-0010, home #24). Batch QB-LEGACY-2026-12-LLC0010-P3-B08, version 2.
-- Leadership decision 2026-12-24 (reverses the 2026-12-23 "separate person" decision): QuickBooks customer 145 (Kaiser) is the SAME person as the
-- existing CRM resident 4510880f (H.C.B., LLC-0010, active, stay and assignment at #24 from 2024-09-12). His name is NOT changed and no resident,
-- stay, assignment, bed or occupancy row is written or changed. Added to 4510880f only:
--   one ended Kaiser legacy profile (monthly $4,000.00, 2024-09-13..2024-12-31, billing_active false, recurring off), 3 invoices $12,000.00
--   (3 lines) at his #24 home (derived from his assignment chain), 3 Kaiser ACH payment rows $12,000.00, open balance $0.00, and one internal note.
-- Payer: existing Kaiser alias and Kaiser customer only; no payer is created.
-- HELD, not imported (accountant question): invoices 2171096 and 2171147, credit memos 241 and 272, QB payments 3754 and 3756 ($0.00).
-- Due dates are QuickBooks's own due dates.
-- Guards: resident 4510880f must exist in LLC-0010 with a stay and exactly one assignment at #24 covering 2024-09-13..2024-12-31; abort if he has ANY
-- profile or invoice overlapping 2024-09-13..2024-12-31. Invoice guard: the full CRM number, or the bare QuickBooks number (as a number, number
-- prefix, legacy number, or inside a prefixed / spaced / comma form), in ANY LLC and ANY status. Payment guard: any of the QB payment ids (trimmed)
-- already in LLC-0010, or the same id + amount + date in any LLC. Every pre-existing row of 4510880f (resident, stays, assignment, bed, profiles,
-- invoices, lines, payments, collection cases, notes) is fingerprinted before and after the inserts; any change rolls the block back.
-- Nothing here bills, schedules or emails. The block is all-or-nothing: any guard or post-check failure rolls it back with a WARNING
-- (never fails the deploy; re-running writes nothing). Apply batches B01 to B07 before this batch. Proof: local Postgres 16 (b08_HP_v2/DRYRUN.md).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B08';
  v_llc text := 'LLC-0010';
  v_res uuid := '4510880f-bef5-44f7-a3e2-bfb22ab78aa3';
  v_fac_expected uuid := '0df788e6-131c-4e3e-bbec-31ba29c43026';
  v_fac uuid;
  v_bp uuid := 'cdf1ade2-ab67-51f4-9389-9dfeab66f1db';
  v_note uuid := '0fac3d7a-1854-57b4-92e9-b9955e1d0132';
  v_s date := '2024-09-13'; v_e date := '2024-12-31';
  v_snap0 text; v_snap1 text; v_n0 int; v_st0 int; v_as0 int; v_bp0 int; v_in0 int; v_pa0 int; v_cc0 int; v_ce0 int;
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-24 | Sacramento Senior Living QB customer 145';
  j_prof jsonb := '[{"pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 4000.0, "s": "2024-09-13", "e": "2024-12-31", "rt": "monthly", "id": "cdf1ade2-ab67-51f4-9389-9dfeab66f1db", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, QB customer 145). In QuickBooks this is under a different customer name; linked to this resident by leadership decision 2026-12-24. Kaiser; monthly rate 4,000.00, 2024-09-13 to 2024-12-31. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "2171066", "num": "2171066-HPS", "dt": "2024-09-17", "due": "2024-09-30", "ps": "2024-09-13", "pe": "2024-09-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "1314", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 2171066 (id 1314), billed to Kaiser. In QuickBooks this is under a different customer name (QB customer 145); linked to this resident by leadership decision 2026-12-24. Period 09/13-09/30/2024 from the QB line description \"Prorated for Sep\" and the QuickBooks admission date. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,066)."}, {"lf": false, "leg": "2171097", "num": "2171097-HPS", "dt": "2024-10-31", "due": "2024-11-13", "ps": "2024-11-01", "pe": "2024-11-30", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "1528", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 2171097 (id 1528), billed to Kaiser. In QuickBooks this is under a different customer name (QB customer 145); linked to this resident by leadership decision 2026-12-24. Period Nov 2024 inferred: QB invoice 2171096 of the same date is \"Level of Care Oct.\" (held) and 2171102 is December. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,097)."}, {"lf": false, "leg": "2171102", "num": "2171102-HPS", "dt": "2024-11-20", "due": "2024-12-03", "ps": "2024-12-01", "pe": "2024-12-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "1585", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 2171102 (id 1585), billed to Kaiser. In QuickBooks this is under a different customer name (QB customer 145); linked to this resident by leadership decision 2026-12-24. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,102)."}]'::jsonb;
  j_line jsonb := '[{"num": "2171066-HPS", "d": "Private Room - Sep 13-30, 2024 (QB \"Prorated for Sep\", $4,000.00)", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-09-13", "pe": "2024-09-30"}, {"num": "2171097-HPS", "d": "Shared Room - Level of Care, Nov 2024 (QB \"Level of Care\", no month)", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-11-01", "pe": "2024-11-30"}, {"num": "2171102-HPS", "d": "Shared Room - With Level of Care for December 2024 (QB memo \"December\")", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-12-01", "pe": "2024-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1777", "num": "2171066-HPS", "a": 4000.0, "d": "2025-01-24", "m": "ach", "ref": "", "n": "Kaiser ACH deposit to WF Checking (x9419) (QuickBooks reference \"ACH\", payment method ACH); QB links this payment to invoice 2171066"}, {"qb": "1776", "num": "2171097-HPS", "a": 4000.0, "d": "2025-01-24", "m": "ach", "ref": "", "n": "Kaiser ACH deposit to WF Checking (x9419) (QuickBooks reference \"ACH\", payment method ACH); QB links this payment to invoice 2171097"}, {"qb": "1775", "num": "2171102-HPS", "a": 4000.0, "d": "2025-01-24", "m": "ach", "ref": "", "n": "Kaiser ACH deposit to WF Checking (x9419) (QuickBooks reference \"ACH\", payment method ACH); QB links this payment to invoice 2171102"}]'::jsonb;
begin
 begin
  -- the person: existing resident, LLC-0010, stay and assignment at #24 covering the Kaiser period
  if not exists (select 1 from resident where id=v_res and llc_id=v_llc and not coalesce(is_soft_deleted,false)) then raise exception 'ABORT resident 4510880f missing, soft-deleted or not in LLC-0010'; end if;
  if (select count(*) from assignment a join bed b on b.id=a.bed_id join room r on r.id=b.room_id join facility f on f.id=r.facility_id
      where a.resident_id=v_res and f.llc_id=v_llc and a.start_date<=v_s and coalesce(a.end_date,'9999-12-31')>=v_e) <> 1 then
    raise exception 'ABORT expected exactly one LLC-0010 assignment covering 2024-09-13..2024-12-31'; end if;
  select f.id into v_fac from assignment a join bed b on b.id=a.bed_id join room r on r.id=b.room_id join facility f on f.id=r.facility_id
   where a.resident_id=v_res and f.llc_id=v_llc and a.start_date<=v_s and coalesce(a.end_date,'9999-12-31')>=v_e;
  if v_fac is distinct from v_fac_expected then raise exception 'ABORT assignment chain does not lead to home #24 (got %)', v_fac; end if;
  if not exists (select 1 from resident_stay where resident_id=v_res and facility_id=v_fac and llc_id=v_llc and move_in_date<=v_s and coalesce(discharge_date,'9999-12-31')>=v_e) then
    raise exception 'ABORT no stay at #24 covering 2024-09-13..2024-12-31'; end if;
  -- no double billing: nothing of his already overlaps the Kaiser period (any payer, any status, soft-deleted included)
  if exists (select 1 from billing_profile where resident_id=v_res and start_date<=v_e and coalesce(end_date,'9999-12-31')>=v_s) then raise exception 'ABORT he already has a profile overlapping 2024-09-13..2024-12-31'; end if;
  if exists (select 1 from accounting_invoice where resident_id=v_res and coalesce(period_start,date)<=v_e and coalesce(period_end,period_start,date)>=v_s) then raise exception 'ABORT he already has an invoice overlapping 2024-09-13..2024-12-31'; end if;
  if (select count(*) from payer_alias where id='2d94da69-57c0-42bd-a873-bae3f88a132a') <> 1 or (select count(*) from accounting_customer where id='71c5d3b9-dbe0-4558-933e-50aaeca8dcb0') <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id=v_bp) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a suffixed number,
  -- inside a prefixed / spaced / comma form) or either as legacy_qb_invoice_number.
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

  -- fingerprint of every pre-existing row of 4510880f
  v_snap0 := (select md5(string_agg(t,'|' order by t)) from (
      select 'r'||to_jsonb(r)::text t from resident r where r.id=v_res
      union all select 's'||to_jsonb(s)::text from resident_stay s where s.resident_id=v_res
      union all select 'a'||to_jsonb(a)::text from assignment a where a.resident_id=v_res
      union all select 'd'||to_jsonb(b)::text from bed b where b.id in (select bed_id from assignment where resident_id=v_res)
      union all select 'b'||to_jsonb(b)::text from billing_profile b where b.resident_id=v_res and b.id<>v_bp
      union all select 'i'||to_jsonb(i)::text from accounting_invoice i where i.resident_id=v_res and i.import_batch_id is distinct from v_batch
      union all select 'l'||to_jsonb(l)::text from invoice_line_item l where l.invoice_id in (select id from accounting_invoice where resident_id=v_res and import_batch_id is distinct from v_batch)
      union all select 'p'||to_jsonb(p)::text from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch
      union all select 'c'||to_jsonb(c)::text from collection_case c where c.resident_id=v_res
      union all select 'n'||to_jsonb(n)::text from resident_note n where n.resident_id=v_res and n.id<>v_note) z);
  select count(*) into v_n0 from resident_note where resident_id=v_res;
  select count(*) into v_st0 from resident_stay where resident_id=v_res;
  select count(*) into v_as0 from assignment where resident_id=v_res;
  select count(*) into v_bp0 from billing_profile where resident_id=v_res;
  select count(*) into v_in0 from accounting_invoice where resident_id=v_res;
  select count(*) into v_pa0 from accounting_payment where resident_id=v_res;
  select count(*) into v_cc0 from collection_case; select count(*) into v_ce0 from collection_effort;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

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
  insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','QuickBooks Kaiser billing (Sep-Dec 2024) imported to this profile (QuickBooks legacy import, 12/24/2026). In QuickBooks it is under a different customer name: the QuickBooks customer record for Kaiser (customer 145). Linked by leadership decision because of the likely connection: same first and middle name, QuickBooks admission 9/13/2024 one day after this move-in, Kaiser coverage ended before MasterCare billing began. QuickBooks customer notes: Kaiser rate $4,000.00 a month; 2-month LOA expiring 11/12/2024, LOA extension 01/13/2025 (placement agent name left out here). Imported: three Kaiser invoices (September 2024 "Prorated for Sep", the "Level of Care" invoice of 10/31/2024 imported as November 2024, and December 2024), each paid by its own Kaiser ACH payment on 01/24/2025 (QB payments 1777, 1776, 1775). NOT imported, held for the accountant: invoice 2171096 ("Level of Care Oct.", $4,000.00, 10/31/2024) cleared by credit memo 272 ($3,969.98) and $30.02 of QB payment 3754; invoice 2171147 ("Shell", $30.02, 02/14/2025) cleared by credit memo 241 ($30.02); QB payment 3754 ($30.02, 04/24/2026) and the $0.00 QB payment 3756. QuickBooks bills nothing for January-April 2025; the CRM''s MasterCare billing starts 04/28/2025.',v_llc,false,'app_manager');

  v_snap1 := (select md5(string_agg(t,'|' order by t)) from (
      select 'r'||to_jsonb(r)::text t from resident r where r.id=v_res
      union all select 's'||to_jsonb(s)::text from resident_stay s where s.resident_id=v_res
      union all select 'a'||to_jsonb(a)::text from assignment a where a.resident_id=v_res
      union all select 'd'||to_jsonb(b)::text from bed b where b.id in (select bed_id from assignment where resident_id=v_res)
      union all select 'b'||to_jsonb(b)::text from billing_profile b where b.resident_id=v_res and b.id<>v_bp
      union all select 'i'||to_jsonb(i)::text from accounting_invoice i where i.resident_id=v_res and i.import_batch_id is distinct from v_batch
      union all select 'l'||to_jsonb(l)::text from invoice_line_item l where l.invoice_id in (select id from accounting_invoice where resident_id=v_res and import_batch_id is distinct from v_batch)
      union all select 'p'||to_jsonb(p)::text from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch
      union all select 'c'||to_jsonb(c)::text from collection_case c where c.resident_id=v_res
      union all select 'n'||to_jsonb(n)::text from resident_note n where n.resident_id=v_res and n.id<>v_note) z);
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'preexisting_rows_unchanged', v_snap0 = v_snap1,
    'facility', v_fac,
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res) - v_st0,
    'assignments', (select count(*) from assignment where resident_id=v_res) - v_as0,
    'profiles_new', (select count(*) from billing_profile where resident_id=v_res) - v_bp0,
    'profile', (select jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount,rate_type,is_legacy_import) from billing_profile where id=v_bp),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer,fac]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id),facility_id) order by date,number) from accounting_invoice where import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where import_batch_id=v_batch),
    'inv_new_for_resident', (select count(*) from accounting_invoice where resident_id=v_res) - v_in0,
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where import_batch_id=v_batch),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where import_batch_id=v_batch),
    'inv_late_fee_count', (select count(*) from accounting_invoice where import_batch_id=v_batch and late_fee_applied),
    'inv_not_his', (select count(*) from accounting_invoice where import_batch_id=v_batch and (resident_id<>v_res or llc_id<>v_llc or facility_id<>v_fac or billing_profile_id<>v_bp)),
    'inv_outside_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.import_batch_id=v_batch and (i.payer_alias_id<>b.payer_alias_id or i.period_start<b.start_date or i.period_end>b.end_date)),
    'identity_fail', (select count(*) from accounting_invoice where import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id) from accounting_payment p where import_batch_id=v_batch),
    'pay_count', (select count(*) from accounting_payment where import_batch_id=v_batch),
    'pay_new_for_resident', (select count(*) from accounting_payment where resident_id=v_res) - v_pa0,
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where import_batch_id=v_batch),
    'pay_cascaded', (select count(*) from accounting_payment c where c.cascaded_from_payment_id in (select id from accounting_payment where import_batch_id=v_batch))
                    + (select count(*) from accounting_payment where import_batch_id=v_batch and coalesce(cascade_reduced,false)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id or p.resident_id<>v_res or p.facility_id<>v_fac)),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes_new', (select count(*) from resident_note where resident_id=v_res) - v_n0,
    'collection_rows_new', (select count(*) from collection_case) - v_cc0 + (select count(*) from collection_effort) - v_ce0,
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if not (v_out->>'preexisting_rows_unchanged')::boolean
     or (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_new_for_resident')::int <> 3 or (v_out->>'inv_total')::numeric <> 12000.0 or (v_out->>'inv_balance')::numeric <> 0
     or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'inv_not_his')::int <> 0 or (v_out->>'inv_outside_profile')::int <> 0
     or (v_out->>'identity_fail')::int <> 0 or (v_out->>'line_count')::int <> 3 or (v_out->>'line_total')::numeric <> 12000.0 or (v_out->>'line_vs_invoice_mismatch')::int <> 0
     or (v_out->>'pay_count')::int <> 3 or (v_out->>'pay_new_for_resident')::int <> 3 or (v_out->>'pay_total')::numeric <> 12000.0 or (v_out->>'pay_cascaded')::int <> 0
     or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'stays')::int <> 0 or (v_out->>'assignments')::int <> 0 or (v_out->>'profiles_new')::int <> 1 or (v_out->>'notes_new')::int <> 1
     or (v_out->'profile') <> '["Kaiser", "ended", false, false, null, "2024-09-13", "2024-12-31", 4000.00, "monthly", true]'::jsonb
     or (v_out->>'collection_rows_new')::int <> 0 or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import B08 v2 (QB customer 145 -> resident 4510880f) committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import B08 v2 (QB customer 145 -> resident 4510880f) skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
