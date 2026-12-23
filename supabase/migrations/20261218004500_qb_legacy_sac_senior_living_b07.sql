-- QuickBooks legacy import, Sacramento Senior Living (CRM LLC-0010). Batch QB-LEGACY-2026-12-LLC0010-P3-B07: FILL-IN.
-- People who ALREADY have LLC-0010 billing in the CRM. Only QuickBooks invoices / payments the CRM does not have are added;
-- no existing row is changed or deleted, and no resident, stay, assignment, bed or active billing profile is touched.
-- Each block checks the existing resident by fixed id AND name fingerprint (md5 of the lower-case name; no name is written here),
-- then adds ended historical billing profiles (never billed, recurring off), one internal note, and the missing invoices,
-- payments, write-offs and PNI rows (llc_id LLC-0010):
--   person WM: 8 invoices $23,816.14 (10 lines), 11 payment rows $23,816.14, 0 write-offs $0.00, 3 ended profiles, 1 PNI rows, open balance $0.00.
--   person SS: 5 invoices $16,397.50 (5 lines), 5 payment rows $16,397.50, 0 write-offs $0.00, 2 ended profiles, 0 PNI rows, open balance $0.00.
--   person JW: 10 invoices $19,443.71 (11 lines), 4 payment rows $14,751.11, 6 write-offs $4,692.60, 2 ended profiles, 0 PNI rows, open balance $0.00.
-- Held (not imported, see REPORT.md and NINA_QUESTIONS.md SSL-Q100..): only the specific questionable payments and the invoices they pay.
-- Guards (each block is all-or-nothing): invoice number / bare QB number / legacy number in ANY LLC and ANY status; a CRM
-- invoice of the same person, same payer and an overlapping period (any company, not void); an existing QuickBooks payment id
-- (LLC-0010) or a payment of this person with the same check number and date; an existing PNI row; any post-check mismatch; and a
-- checksum of every row the person already has (resident, stays, profiles, invoices, lines, payments, PNI, notes, collection
-- cases and efforts, assignments, bed-lease obligations) taken before and after the block, which must match.
-- The payment trigger refreshes last_activity_at on an open collection case of the same person and payer; the block puts the
-- old value back. A failed block rolls back with a WARNING (never fails the deploy; re-running writes nothing).
-- Attribution: System. Nothing here bills, schedules or emails. Proof: local Postgres 16 (b07/migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B07';
  v_llc text := 'LLC-0010';
  v_fac uuid := '0df788e6-131c-4e3e-bbec-31ba29c43026';
  v_res uuid := '3956749f-f7d4-4713-9a0e-84d116687ae7';
  v_note uuid := '95fd770d-f083-5344-ba61-5d6ba909f761';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-17 (fill-in B07) | Sacramento Senior Living QB customer 167 and 168';
  j_prof jsonb := '[{"pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 4500.0, "s": "2025-02-14", "e": "2025-04-15", "rt": "monthly", "id": "dd677ce4-d9fc-5fc3-a247-eb0ebd8b05fa", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, QB customer 167 and 168). Kaiser; monthly rate 4,500.00, 2025-02-14 to 2025-04-15. Ended; never billed by the CRM (fill-in B07)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1420.0, "s": "2025-04-01", "e": "2025-12-31", "rt": "monthly", "id": "f1f90888-0502-52a5-980e-1f351de39951", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, QB customer 167 and 168). Private Pay (Resident''s Portion); monthly rate 1,420.00, 2025-04-01 to 2025-12-31. Ended; never billed by the CRM (fill-in B07)."}, {"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 1420.0, "s": "2025-05-01", "e": "2025-08-31", "rt": "monthly", "id": "a4ed2584-17c4-53bb-bfb0-32602aa075bf", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, QB customer 167 and 168). Private Pay (Full); monthly rate 1,420.00, 2025-05-01 to 2025-08-31. Ended; never billed by the CRM (fill-in B07)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "2171217", "num": "2171217-WM", "dt": "2025-05-13", "due": "2025-06-27", "ps": "2025-02-14", "pe": "2025-03-14", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "2193", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 2171217 (id 2193), billed to Kaiser, Sacramento Senior Living QuickBooks (fill-in B07). Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,217)."}, {"lf": false, "leg": "2171218", "num": "2171218-WM", "dt": "2025-05-13", "due": "2025-06-27", "ps": "2025-03-15", "pe": "2025-04-15", "tot": 4500.0, "paid": 4500.0, "wo": 0.0, "st": "paid", "qid": "2194", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 2171218 (id 2194), billed to Kaiser, Sacramento Senior Living QuickBooks (fill-in B07). Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,218)."}, {"lf": false, "leg": "2171213", "num": "2171213-WM", "dt": "2025-04-30", "due": "2025-05-13", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 1420.0, "paid": 1420.0, "wo": 0.0, "st": "paid", "qid": "2162", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 2171213 (id 2162), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks (fill-in B07). Billed to the resident''s portion because Kaiser bills part of April. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,213)."}, {"lf": false, "leg": "2171214", "num": "2171214-WM", "dt": "2025-04-30", "due": "2025-05-13", "ps": "2025-05-01", "pe": "2025-05-31", "tot": 1420.0, "paid": 1420.0, "wo": 0.0, "st": "paid", "qid": "2163", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 2171214 (id 2163), billed to Private Pay (Full), Sacramento Senior Living QuickBooks (fill-in B07). Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,214)."}, {"lf": false, "leg": "100845(129)", "num": "100845(129)-WM", "dt": "2025-06-24", "due": "2025-07-07", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 1420.0, "paid": 1420.0, "wo": 0.0, "st": "paid", "qid": "2423", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100845(129) (id 2423), billed to Private Pay (Full), Sacramento Senior Living QuickBooks (fill-in B07). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(170)", "num": "100845(170)-WM", "dt": "2025-08-07", "due": "2025-08-20", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 1420.0, "paid": 1420.0, "wo": 0.0, "st": "paid", "qid": "2644", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100845(170) (id 2644), billed to Private Pay (Full), Sacramento Senior Living QuickBooks (fill-in B07). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(234)", "num": "100845(234)-WM", "dt": "2025-10-20", "due": "2025-11-01", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 4568.07, "paid": 4568.07, "wo": 0.0, "st": "paid", "qid": "2866", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(234) (id 2866), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks (fill-in B07). MasterCare Long-Term bills from 11/20/2025 (already in the CRM). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(261)", "num": "100845(261)-WM", "dt": "2025-11-20", "due": "2025-12-01", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 4568.07, "paid": 4568.07, "wo": 0.0, "st": "paid", "qid": "3125", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(261) (id 3125), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks (fill-in B07). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "2171217-WM", "d": "Board & Care Services - Kaiser, 02/14/2025-03/14/2025 (QB memo \"(2/14/2025 to 4/15/2025)\" over two invoices)", "ct": "room_and_board", "q": 1, "u": 4500.0, "a": 4500.0, "ps": "2025-02-14", "pe": "2025-03-14"}, {"num": "2171218-WM", "d": "Board & Care Services - Kaiser, 03/15/2025-04/15/2025", "ct": "room_and_board", "q": 1, "u": 4500.0, "a": 4500.0, "ps": "2025-03-15", "pe": "2025-04-15"}, {"num": "2171213-WM", "d": "Board & Care Services - Resident portion, Apr 2025 (QB memo \"April\")", "ct": "room_and_board", "q": 1, "u": 1420.0, "a": 1420.0, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "2171214-WM", "d": "Board & Care Services - Private pay, May 2025 (QB memo \"May\")", "ct": "room_and_board", "q": 1, "u": 1420.0, "a": 1420.0, "ps": "2025-05-01", "pe": "2025-05-31"}, {"num": "100845(129)-WM", "d": "Board & Care Services - Private pay, Jul 2025 (QB memo \"July\")", "ct": "room_and_board", "q": 1, "u": 1420.0, "a": 1420.0, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100845(170)-WM", "d": "Board & Care Services - Private pay, Aug 2025 (QB memo \"Aug.\")", "ct": "room_and_board", "q": 1, "u": 1420.0, "a": 1420.0, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "100845(234)-WM", "d": "Board & Care Services - Resident portion, Nov 2025", "ct": "room_and_board", "q": 1, "u": 3148.0, "a": 3148.0, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "100845(234)-WM", "d": "Board & Care Services - Co-pay (SSI), Nov 2025", "ct": "room_and_board", "q": 1, "u": 1420.07, "a": 1420.07, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "100845(261)-WM", "d": "Board & Care Services - Resident portion, Dec 2025", "ct": "room_and_board", "q": 1, "u": 3148.0, "a": 3148.0, "ps": "2025-12-01", "pe": "2025-12-31"}, {"num": "100845(261)-WM", "d": "Board & Care Services - Co-pay (SSI), Dec 2025", "ct": "room_and_board", "q": 1, "u": 1420.07, "a": 1420.07, "ps": "2025-12-01", "pe": "2025-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2424", "num": "2171217-WM", "a": 4500.0, "d": "2025-06-24", "m": "ach", "ref": "", "n": "Kaiser ACH $9,000.00 for 2171217 and 2171218; deposited to WF Checking x9419"}, {"qb": "2424", "num": "2171218-WM", "a": 4500.0, "d": "2025-06-24", "m": "ach", "ref": "", "n": "Kaiser ACH $9,000.00 for 2171217 and 2171218; deposited to WF Checking x9419"}, {"qb": "2210", "num": "2171213-WM", "a": 1420.0, "d": "2025-05-19", "m": "check", "ref": "749004", "n": ""}, {"qb": "2237", "num": "2171214-WM", "a": 1420.0, "d": "2025-05-23", "m": "check", "ref": "749065", "n": ""}, {"qb": "2444", "num": "100845(129)-WM", "a": 1420.0, "d": "2025-07-07", "m": "check", "ref": "749813", "n": ""}, {"qb": "2645", "num": "100845(170)-WM", "a": 1420.0, "d": "2025-08-07", "m": "check", "ref": "750551", "n": ""}, {"qb": "2734", "num": "100845(234)-WM", "a": 0.07, "d": "2025-09-08", "m": "check", "ref": "401772", "n": "part of QB payment 2734; the rest is on 100845(293) (already in the CRM) and held invoice 100845(92)"}, {"qb": "3044", "num": "100845(234)-WM", "a": 3148.0, "d": "2025-11-03", "m": "check", "ref": "100316357", "n": ""}, {"qb": "3108", "num": "100845(234)-WM", "a": 1420.0, "d": "2025-11-10", "m": "check", "ref": "752511", "n": ""}, {"qb": "3154", "num": "100845(261)-WM", "a": 3148.0, "d": "2025-12-01", "m": "check", "ref": "100316508", "n": ""}, {"qb": "3170", "num": "100845(261)-WM", "a": 1420.07, "d": "2025-12-08", "m": "check", "ref": "753181", "n": ""}]'::jsonb;
  j_pni jsonb := '[{"k": "QB payment 3573", "t": "deposit", "a": 100.0, "d": "2026-03-09", "ds": "Payment on QB invoice 258 (cash given to the case manager; the $200.00 purchase is already in the CRM)", "src": "Resident", "ref": "754996", "m": "check", "n": "QB payment 3573, check 754996, deposited to WF Checking x9419. The other PNI checks of 2026 (754241, 755181, 755923) are already CRM deposits."}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('55687e97f8771ff893e494f3a6470efd')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a','4c9964f7-ab4c-4dd0-be7d-dc6208a7d629','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 3 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','71c5d3b9-dbe0-4558-933e-50aaeca8dcb0','7cab6557-29e6-4925-8565-04dc07ee9558')) <> 3 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number. No exception: no B01-B04 row shares a QB number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, this payer, an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and a.payer_alias_id=x.pa and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.ref, x.d from jsonb_to_recordset(j_pay) x(ref text, d date) where coalesce(x.ref,'')<>'') x
             where a.resident_id=v_res and a.reference_number=x.ref and a.payment_date=x.d) then raise exception 'ABORT a payment with the same check / reference number and date is already recorded for this person'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010) - fill-in B07%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010) - fill-in B07 (imported 12/17/2026)

Fill-in B07 (QB customers 167 private pay and 168 Kaiser). Added: Kaiser 2171217 and 2171218 (02/14/2025-04/15/2025, $4,500.00 each, paid by one ACH of $9,000.00, QB payment 2424); resident portion Apr 2025 (2171213, billed to Resident''s Portion because Kaiser bills part of April); private pay May, Jul, Aug 2025 (2171214, 100845(129), 100845(170)); resident portion Nov and Dec 2025 (100845(234), 100845(261): $3,148.00 + $1,420.07 SSI co-pay, Resident''s Portion because MasterCare Long-Term bills from 11/20/2025); and a $100.00 PNI deposit (QB payment 3573, check 754996, 03/09/2026) on QB invoice 258 (cash to the case manager; the purchase and the other three 2026 PNI checks are already in the CRM). HELD, not imported (questions SSL-Q100 to SSL-Q102): 100845(92) Apr 16 - Jun 2025 $7,699.90 with its payments; 100845(219) Oct 2025 $4,568.00, paid in QuickBooks only by "Cash & Cash Equivalents" receipts; 290 Jun 2026 $1,369.80, paid by parts of checks 756189 and 756963 that the CRM already uses elsewhere.',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value at a different scale, e.g. 4091.4 -> 4091.40): put both back; a balance that
  -- really changed is not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'checksum_existing', v_ck1,
    'current_stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and is_current) = cs0,
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_llc_ok', (select bool_and(llc_id=v_llc) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_paid', (select coalesce(sum(amount_paid),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'overlap_existing', (select count(*) from accounting_invoice i join accounting_invoice a on a.resident_id=i.resident_id and a.payer_alias_id=i.payer_alias_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res) = v_sn,
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_extra_rows', (select count(*) from accounting_payment p where p.invoice_id in (select id from accounting_invoice where resident_id=v_res and import_batch_id=v_batch) and p.import_batch_id is distinct from v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010) - fill-in B07%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 8 or (v_out->>'inv_total')::numeric <> 23816.14 or (v_out->>'pay_total')::numeric <> 23816.14
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 23816.14 or (v_out->>'line_count')::int <> 10 or (v_out->>'pay_count')::int <> 11
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 23816.14 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 1 or (v_out->>'pni_deposits')::numeric <> 100.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 3
     or (v_out->'inv_by_payer') <> '{"2d94da69-57c0-42bd-a873-bae3f88a132a": 2, "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 3, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person WM committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person WM skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B07';
  v_llc text := 'LLC-0010';
  v_fac uuid := '73b2db90-3961-4e3e-9df7-3289eb0c9412';
  v_res uuid := 'ac5bb056-e704-4d0b-b246-44c7194f4795';
  v_note uuid := 'f86463ca-e998-5dbb-bb75-b73d8f260cc6';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-17 (fill-in B07) | Sacramento Senior Living QB customer 199 and 218';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2025-08-07", "e": "2025-10-15", "rt": "daily", "id": "eaa96656-d524-5e13-8647-8f15b7cbe55a", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, QB customer 199 and 218). MasterCare Recuperative; daily rate 202.70, 2025-08-07 to 2025-10-15. Ended; never billed by the CRM (fill-in B07)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1104.25, "s": "2025-11-01", "e": "2025-12-31", "rt": "monthly", "id": "a814338e-9065-50c6-ba51-b8138b1e6245", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, QB customer 199 and 218). Private Pay (Resident''s Portion); monthly rate 1,104.25, 2025-11-01 to 2025-12-31. Ended; never billed by the CRM (fill-in B07)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100845(188)", "num": "100845(188)-SS", "dt": "2025-08-31", "due": "2025-10-15", "ps": "2025-08-07", "pe": "2025-08-31", "tot": 5067.5, "paid": 5067.5, "wo": 0.0, "st": "paid", "qid": "2694", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100845(188) (id 2694), billed to MasterCare Recuperative, Sacramento Senior Living QuickBooks (fill-in B07). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(208)", "num": "100845(208)-SS", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 6081.0, "paid": 6081.0, "wo": 0.0, "st": "paid", "qid": "2782", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100845(208) (id 2782), billed to MasterCare Recuperative, Sacramento Senior Living QuickBooks (fill-in B07). QB memo says 09/08-09/30/2025 but the line is 30 days; period recorded as 09/01-09/30/2025. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(226)", "num": "100845(226)-SS", "dt": "2025-10-16", "due": "2025-11-30", "ps": "2025-10-01", "pe": "2025-10-15", "tot": 3040.5, "paid": 3040.5, "wo": 0.0, "st": "paid", "qid": "2858", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100845(226) (id 2858), billed to MasterCare Recuperative, Sacramento Senior Living QuickBooks (fill-in B07). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(277)", "num": "100845(277)-SS", "dt": "2025-10-20", "due": "2025-11-01", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 1104.25, "paid": 1104.25, "wo": 0.0, "st": "paid", "qid": "3157", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(277) (id 3157), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks (fill-in B07). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(255)", "num": "100845(255)-SS", "dt": "2025-11-20", "due": "2025-12-01", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 1104.25, "paid": 1104.25, "wo": 0.0, "st": "paid", "qid": "3119", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(255) (id 3119), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks (fill-in B07). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100845(188)-SS", "d": "Board & Care Services - MasterCare Recuperative, 08/07/2025-08/31/2025 (25 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 5067.5, "a": 5067.5, "ps": "2025-08-07", "pe": "2025-08-31"}, {"num": "100845(208)-SS", "d": "Board & Care Services - MasterCare Recuperative, Sep 2025 (30 days x $202.70; QB memo \"09/08/2025-09/30/2025\")", "ct": "room_and_board", "q": 1, "u": 6081.0, "a": 6081.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "100845(226)-SS", "d": "Board & Care Services - MasterCare Recuperative, 10/01/2025-10/15/2025 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-10-01", "pe": "2025-10-15"}, {"num": "100845(277)-SS", "d": "Board & Care Services - Resident portion, Nov 2025 (QB memo \"Nov.\")", "ct": "room_and_board", "q": 1, "u": 1104.25, "a": 1104.25, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "100845(255)-SS", "d": "Board & Care Services - Resident portion, Dec 2025 (QB memo \"Dec.\")", "ct": "room_and_board", "q": 1, "u": 1104.25, "a": 1104.25, "ps": "2025-12-01", "pe": "2025-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3261", "num": "100845(188)-SS", "a": 5067.5, "d": "2026-01-15", "m": "check", "ref": "", "n": "deposited to WF Checking x9419"}, {"qb": "3817", "num": "100845(208)-SS", "a": 6081.0, "d": "2026-05-22", "m": "ach", "ref": "", "n": ""}, {"qb": "3820", "num": "100845(226)-SS", "a": 3040.5, "d": "2026-05-22", "m": "ach", "ref": "", "n": ""}, {"qb": "3181", "num": "100845(277)-SS", "a": 1104.25, "d": "2025-12-12", "m": "credit_card", "ref": "824523", "n": "QuickBooks Payments card payment; deposited 12/14/2025 with QB payment 3180 (deposit $2,208.50)"}, {"qb": "3180", "num": "100845(255)-SS", "a": 1104.25, "d": "2025-12-12", "m": "credit_card", "ref": "192778", "n": "QuickBooks Payments card payment; deposited 12/14/2025 with QB payment 3181 (deposit $2,208.50)"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('b191033e7be74dc17024b42397605345')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number. No exception: no B01-B04 row shares a QB number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, this payer, an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and a.payer_alias_id=x.pa and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.ref, x.d from jsonb_to_recordset(j_pay) x(ref text, d date) where coalesce(x.ref,'')<>'') x
             where a.resident_id=v_res and a.reference_number=x.ref and a.payment_date=x.d) then raise exception 'ABORT a payment with the same check / reference number and date is already recorded for this person'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010) - fill-in B07%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010) - fill-in B07 (imported 12/17/2026)

Fill-in B07 (QB customers 199 MasterCare Recuperative and 218 private pay). Added: MasterCare Recuperative 100845(188) 08/07-08/31/2025, 100845(208) Sep 2025 and 100845(226) 10/01-10/15/2025 at $202.70/day; resident portion Nov and Dec 2025 (100845(277), 100845(255), $1,104.25 each, paid by card through QuickBooks Payments). 100845(208): the QB memo says 09/08/2025-09/30/2025 but it bills 30 days x $202.70 ($6,081.00); recorded as 09/01-09/30/2025.',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value at a different scale, e.g. 4091.4 -> 4091.40): put both back; a balance that
  -- really changed is not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'checksum_existing', v_ck1,
    'current_stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and is_current) = cs0,
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_llc_ok', (select bool_and(llc_id=v_llc) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_paid', (select coalesce(sum(amount_paid),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'overlap_existing', (select count(*) from accounting_invoice i join accounting_invoice a on a.resident_id=i.resident_id and a.payer_alias_id=i.payer_alias_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res) = v_sn,
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_extra_rows', (select count(*) from accounting_payment p where p.invoice_id in (select id from accounting_invoice where resident_id=v_res and import_batch_id=v_batch) and p.import_batch_id is distinct from v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010) - fill-in B07%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 16397.5 or (v_out->>'pay_total')::numeric <> 16397.5
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 16397.5 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 16397.5 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 3, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person SS committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person SS skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B07';
  v_llc text := 'LLC-0010';
  v_fac uuid := '0df788e6-131c-4e3e-bbec-31ba29c43026';
  v_res uuid := '53ab443b-8238-4d21-9a99-ac9e1bcf1dd6';
  v_note uuid := '33387a95-adf7-5cea-b154-e13e900d9823';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-17 (fill-in B07) | Sacramento Senior Living QB customer 174 and 197';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-05-06", "e": "2025-07-17", "rt": "daily", "id": "85f60e47-a4a5-5f54-b532-ba5b646df4a3", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, QB customer 174 and 197). MasterCare Recuperative; daily rate 202.07, 2025-05-06 to 2025-07-17. Ended; never billed by the CRM (fill-in B07)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 782.1, "s": "2025-07-01", "e": "2025-12-31", "rt": "monthly", "id": "caf10ab3-6838-5b80-8b57-3aa347d17387", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, QB customer 174 and 197). Private Pay (Resident''s Portion); monthly rate 782.10, 2025-07-01 to 2025-12-31. Ended; never billed by the CRM (fill-in B07)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "2171219", "num": "2171219-JW", "dt": "2025-05-14", "due": "2025-05-29", "ps": "2025-05-06", "pe": "2025-05-15", "tot": 2020.7, "paid": 2020.7, "wo": 0.0, "st": "paid", "qid": "2200", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 2171219 (id 2200), billed to MasterCare Recuperative, Sacramento Senior Living QuickBooks (fill-in B07). Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,219)."}, {"lf": false, "leg": "100845(97)", "num": "100845(97)-JW", "dt": "2025-06-16", "due": "2025-07-10", "ps": "2025-05-16", "pe": "2025-05-31", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "2282", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100845(97) (id 2282), billed to MasterCare Recuperative, Sacramento Senior Living QuickBooks (fill-in B07). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(98)", "num": "100845(98)-JW", "dt": "2025-06-16", "due": "2025-06-29", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 6062.1, "paid": 6062.1, "wo": 0.0, "st": "paid", "qid": "2283", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100845(98) (id 2283), billed to MasterCare Recuperative, Sacramento Senior Living QuickBooks (fill-in B07). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(135)", "num": "100845(135)-JW", "dt": "2025-07-09", "due": "2025-08-01", "ps": "2025-07-01", "pe": "2025-07-17", "tot": 3435.19, "paid": 3435.19, "wo": 0.0, "st": "paid", "qid": "2469", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100845(135) (id 2469), billed to MasterCare Recuperative, Sacramento Senior Living QuickBooks (fill-in B07). Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(171)", "num": "100845(171)-JW", "dt": "2025-08-07", "due": "2025-08-20", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 782.1, "paid": 0.0, "wo": 782.1, "st": "write_off", "qid": "2646", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(171) (id 2646), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks (fill-in B07). Not paid in QuickBooks: closed by credit memo 276 ($6,256.80, bad debt / account deletion, applied 04/28/2026 through QB payment 3761 to eight invoices; 100845(300) and 100845(332) are already in the CRM). Recorded as a write-off."}, {"lf": false, "leg": "100845(172)", "num": "100845(172)-JW", "dt": "2025-08-07", "due": "2025-08-20", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 782.1, "paid": 0.0, "wo": 782.1, "st": "write_off", "qid": "2647", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(172) (id 2647), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks (fill-in B07). Not paid in QuickBooks: closed by credit memo 276 ($6,256.80, bad debt / account deletion, applied 04/28/2026 through QB payment 3761 to eight invoices; 100845(300) and 100845(332) are already in the CRM). Recorded as a write-off."}, {"lf": false, "leg": "100845(186)", "num": "100845(186)-JW", "dt": "2025-08-20", "due": "2025-09-01", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 782.1, "paid": 0.0, "wo": 782.1, "st": "write_off", "qid": "2687", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(186) (id 2687), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks (fill-in B07). Not paid in QuickBooks: closed by credit memo 276 ($6,256.80, bad debt / account deletion, applied 04/28/2026 through QB payment 3761 to eight invoices; 100845(300) and 100845(332) are already in the CRM). Recorded as a write-off."}, {"lf": false, "leg": "100845(207)", "num": "100845(207)-JW", "dt": "2025-09-20", "due": "2025-10-01", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 782.1, "paid": 0.0, "wo": 782.1, "st": "write_off", "qid": "2781", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(207) (id 2781), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks (fill-in B07). Not paid in QuickBooks: closed by credit memo 276 ($6,256.80, bad debt / account deletion, applied 04/28/2026 through QB payment 3761 to eight invoices; 100845(300) and 100845(332) are already in the CRM). Recorded as a write-off."}, {"lf": false, "leg": "100845(241)", "num": "100845(241)-JW", "dt": "2025-10-20", "due": "2025-11-01", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 782.1, "paid": 0.0, "wo": 782.1, "st": "write_off", "qid": "2873", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(241) (id 2873), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks (fill-in B07). Not paid in QuickBooks: closed by credit memo 276 ($6,256.80, bad debt / account deletion, applied 04/28/2026 through QB payment 3761 to eight invoices; 100845(300) and 100845(332) are already in the CRM). Recorded as a write-off."}, {"lf": false, "leg": "100845(268)", "num": "100845(268)-JW", "dt": "2025-11-20", "due": "2025-12-01", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 782.1, "paid": 0.0, "wo": 782.1, "st": "write_off", "qid": "3132", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100845(268) (id 3132), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks (fill-in B07). Not paid in QuickBooks: closed by credit memo 276 ($6,256.80, bad debt / account deletion, applied 04/28/2026 through QB payment 3761 to eight invoices; 100845(300) and 100845(332) are already in the CRM). Recorded as a write-off."}]'::jsonb;
  j_line jsonb := '[{"num": "2171219-JW", "d": "Board & Care Services - MasterCare Recuperative, 05/06/2025-05/15/2025 (10 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 2020.7, "a": 2020.7, "ps": "2025-05-06", "pe": "2025-05-15"}, {"num": "100845(97)-JW", "d": "Board & Care Services - MasterCare Recuperative, 05/16/2025-05/31/2025 (16 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-05-16", "pe": "2025-05-31"}, {"num": "100845(98)-JW", "d": "Board & Care Services - MasterCare Recuperative, 06/01/2025-06/15/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100845(98)-JW", "d": "Board & Care Services - MasterCare Recuperative, 06/16/2025-06/30/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100845(135)-JW", "d": "Board & Care Services - MasterCare Recuperative, final billing 07/01/2025-07/17/2025 (17 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3435.19, "a": 3435.19, "ps": "2025-07-01", "pe": "2025-07-17"}, {"num": "100845(171)-JW", "d": "Board & Care Services - Resident portion with Level of Care, Jul 2025", "ct": "room_and_board", "q": 1, "u": 782.1, "a": 782.1, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100845(172)-JW", "d": "Board & Care Services - Resident portion with Level of Care, Aug 2025", "ct": "room_and_board", "q": 1, "u": 782.1, "a": 782.1, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "100845(186)-JW", "d": "Board & Care Services - Resident portion with Level of Care, Sep 2025", "ct": "room_and_board", "q": 1, "u": 782.1, "a": 782.1, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "100845(207)-JW", "d": "Board & Care Services - Resident portion with Level of Care, Oct 2025", "ct": "room_and_board", "q": 1, "u": 782.1, "a": 782.1, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "100845(241)-JW", "d": "Board & Care Services - Resident portion with Level of Care, Nov 2025", "ct": "room_and_board", "q": 1, "u": 782.1, "a": 782.1, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "100845(268)-JW", "d": "Board & Care Services - Resident portion with Level of Care, Dec 2025", "ct": "room_and_board", "q": 1, "u": 782.1, "a": 782.1, "ps": "2025-12-01", "pe": "2025-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2324", "num": "2171219-JW", "a": 2020.7, "d": "2025-06-24", "m": "ach", "ref": "", "n": "MasterCare ACH"}, {"qb": "3139", "num": "100845(97)-JW", "a": 3233.12, "d": "2025-11-24", "m": "ach", "ref": "", "n": "MasterCare; QuickBooks shows no payment method (ACH assumed)"}, {"qb": "2658", "num": "100845(98)-JW", "a": 6062.1, "d": "2025-08-13", "m": "ach", "ref": "", "n": "MasterCare ACH"}, {"qb": "3140", "num": "100845(135)-JW", "a": 3435.19, "d": "2025-11-24", "m": "ach", "ref": "", "n": "MasterCare ACH"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('31319877212a3d0598821aa677b9651b')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number. No exception: no B01-B04 row shares a QB number with this batch.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, this payer, an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and a.payer_alias_id=x.pa and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.ref, x.d from jsonb_to_recordset(j_pay) x(ref text, d date) where coalesce(x.ref,'')<>'') x
             where a.resident_id=v_res and a.reference_number=x.ref and a.payment_date=x.d) then raise exception 'ABORT a payment with the same check / reference number and date is already recorded for this person'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010) - fill-in B07%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010) - fill-in B07 (imported 12/17/2026)

Fill-in B07 (QB customers 174 MasterCare Recuperative and 197 private pay). Added: MasterCare Recuperative 05/06/2025-07/17/2025 at $202.07/day (2171219, 100845(97), 100845(98), 100845(135), all paid by MasterCare ACH); and the resident portion with level of care Jul-Dec 2025 ($782.10 a month), never paid and closed in QuickBooks by credit memo 276 (bad debt), recorded as write-offs ($4,692.60).',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value at a different scale, e.g. 4091.4 -> 4091.40): put both back; a balance that
  -- really changed is not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'checksum_existing', v_ck1,
    'current_stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and is_current) = cs0,
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_llc_ok', (select bool_and(llc_id=v_llc) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and status='write_off'),
    'inv_paid', (select coalesce(sum(amount_paid),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'overlap_existing', (select count(*) from accounting_invoice i join accounting_invoice a on a.resident_id=i.resident_id and a.payer_alias_id=i.payer_alias_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res) = v_sn,
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_extra_rows', (select count(*) from accounting_payment p where p.invoice_id in (select id from accounting_invoice where resident_id=v_res and import_batch_id=v_batch) and p.import_batch_id is distinct from v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010) - fill-in B07%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 10 or (v_out->>'inv_total')::numeric <> 19443.71 or (v_out->>'pay_total')::numeric <> 14751.11
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 19443.71 or (v_out->>'line_count')::int <> 11 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 4692.6 or (v_out->>'inv_wo_count')::int <> 6 or (v_out->>'inv_paid')::numeric <> 14751.11 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 4, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 6}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JW committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JW skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
