-- QuickBooks legacy import, Love and Serenity Home Care (CRM LLC-0008, home #2 inferred). Batch QB-LEGACY-2026-12-LLC0008-P3-B06.
-- People who ALREADY exist in the CRM as residents. No resident is created and no existing row is changed: each block checks
-- the existing resident by fixed id AND name fingerprint (md5 of the lower-case name; no name is written here), then adds a
-- billing-only stay (not current; no assignment, bed or occupancy; left out where the person's existing CRM stay already
-- covers the billed months), ended historical billing profiles, one internal note (skipped if this company's note is already
-- there), and this company's QuickBooks invoices and payments (llc_id LLC-0008):
--   person MG: 6 invoices $5,454.00 (6 lines), 12 payment rows $5,454.00, 1 profiles, 0 PNI rows, open balance $0.00.
--   person RR: 2 invoices $9,000.00 (2 lines), 2 payment rows $9,000.00, 1 profiles, 0 PNI rows, open balance $0.00.
--   person CU: 6 invoices $21,594.95 (11 lines), 6 payment rows $21,594.95, 1 profiles, 0 PNI rows, open balance $0.00.
-- Held / left out (not imported, see REPORT.md): only specific questionable payments and the invoices they pay, months the
-- CRM already covers, invoices that belong to another company's billing, unapplied credits.
-- Guards (each block is all-or-nothing): invoice number / bare QB number / legacy number in ANY LLC and ANY status (commas
-- and spaces ignored); a CRM invoice of the same person, same payer TYPE and an overlapping period (any company, not void);
-- an existing QuickBooks payment id in LLC-0008, or the same payment reference + date already recorded for the person; an
-- existing PNI row; (an existing payment of the same check that is ALREADY in the CRM for a different invoice is named by id and exempted); any post-check mismatch; and a checksum of every row the person already has (resident, stays, profiles,
-- invoices, lines, payments, PNI, notes, collection cases, assignments) taken before and after the block, which must match.
-- The payment trigger recomputes an open collection case of the same person and payer; the block puts every value back
-- (only that row's updated_at moves). A failed block rolls back with a WARNING (never fails the deploy; re-running writes
-- nothing). Nothing here bills, schedules or emails.
-- Proof: local Postgres 16 (b06/migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-P3-B06';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_nostay boolean := true;
  j_grp jsonb := '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": "private", "8b9b9573-03e5-488f-80c8-a750ce08d6f2": "private", "70391de7-21d5-4c81-b4b4-7f87b6a7b02b": "mastercare", "4ed10c09-bb96-4097-a3a7-c1602e15a875": "mastercare", "2d94da69-57c0-42bd-a873-bae3f88a132a": "kaiser"}'::jsonb;
  v_res uuid := 'c6595cdb-42cc-42fa-aa28-42827d08c773';
  v_stay uuid := 'af001af6-8953-538d-905d-f1feb51ba74e';
  v_note uuid := 'b6c291b5-e886-5781-aa68-e22f6e0dfbf4';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 | Love and Serenity Home Care QB customer 287';
  j_prof jsonb := '[{"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 909.0, "s": "2025-07-01", "e": "2025-12-31", "rt": "monthly", "id": "5d48195e-b487-5598-90bb-7e09e7b24edc", "n": "Historical profile from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, QB customer 287). Private Pay (Resident''s Portion); monthly rate 909.00, 2025-07-01 to 2025-12-31. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100213", "num": "100213-MG", "dt": "2025-07-18", "due": "2025-07-31", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 909.0, "paid": 909.0, "wo": 0, "st": "paid", "qid": "3146", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100213 (id 3146), billed to Private Pay (Resident''s Portion), Love and Serenity Home Care QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "100216", "num": "100216-MG", "dt": "2025-07-20", "due": "2025-08-02", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 909.0, "paid": 909.0, "wo": 0, "st": "paid", "qid": "3151", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100216 (id 3151), billed to Private Pay (Resident''s Portion), Love and Serenity Home Care QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "100226", "num": "100226-MG", "dt": "2025-08-20", "due": "2025-09-02", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 909.0, "paid": 909.0, "wo": 0, "st": "paid", "qid": "3179", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100226 (id 3179), billed to Private Pay (Resident''s Portion), Love and Serenity Home Care QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "100237", "num": "100237-MG", "dt": "2025-09-20", "due": "2025-10-03", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 909.0, "paid": 909.0, "wo": 0, "st": "paid", "qid": "3738", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100237 (id 3738), billed to Private Pay (Resident''s Portion), Love and Serenity Home Care QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "100251", "num": "100251-MG", "dt": "2025-10-20", "due": "2025-11-01", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 909.0, "paid": 909.0, "wo": 0, "st": "paid", "qid": "3832", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100251 (id 3832), billed to Private Pay (Resident''s Portion), Love and Serenity Home Care QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "100257", "num": "100257-MG", "dt": "2025-11-20", "due": "2025-12-01", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 909.0, "paid": 909.0, "wo": 0, "st": "paid", "qid": "3909", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100257 (id 3909), billed to Private Pay (Resident''s Portion), Love and Serenity Home Care QuickBooks. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100213-MG", "d": "Board & Care Services - Resident''s portion, Jul 2025 (QB memo \"July\")", "ct": "room_and_board", "q": 1, "u": 909.0, "a": 909.0, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100216-MG", "d": "Board & Care Services - Resident''s portion, Aug 2025", "ct": "room_and_board", "q": 1, "u": 909.0, "a": 909.0, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "100226-MG", "d": "Board & Care Services - Resident''s portion, Sep 2025", "ct": "room_and_board", "q": 1, "u": 909.0, "a": 909.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "100237-MG", "d": "Board & Care Services - Resident''s portion, Oct 2025", "ct": "room_and_board", "q": 1, "u": 909.0, "a": 909.0, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "100251-MG", "d": "Board & Care Services - Resident''s portion, Nov 2025 (QB memo \"November\")", "ct": "room_and_board", "q": 1, "u": 909.0, "a": 909.0, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "100257-MG", "d": "Board & Care Services - Resident''s portion, Dec 2025", "ct": "room_and_board", "q": 1, "u": 909.0, "a": 909.0, "ps": "2025-12-01", "pe": "2025-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3147", "num": "100213-MG", "a": 909.0, "d": "2025-07-18", "m": "check", "ref": "9647103840", "n": "money order 9647103840, deposited to Chase Checking x3557; $91.00 of it paid 100226"}, {"qb": "3167", "num": "100216-MG", "a": 909.0, "d": "2025-08-01", "m": "check", "ref": "1073634084", "n": "check 1073634084, deposited to Chase Checking x3557; $91.00 of it paid 100226"}, {"qb": "3008", "num": "100226-MG", "a": 91.0, "d": "2025-06-06", "m": "check", "ref": "9647103790", "n": "part of check 9647103790 ($1,000.00, 06/06/2025), deposited to Chase Checking x3557; QB split: $91.00 to 100226, $664.00 to 100257, $245.00 to 100328"}, {"qb": "3147", "num": "100226-MG", "a": 91.0, "d": "2025-07-18", "m": "check", "ref": "9647103840", "n": "part of money order 9647103840"}, {"qb": "3167", "num": "100226-MG", "a": 91.0, "d": "2025-08-01", "m": "check", "ref": "1073634084", "n": "part of check 1073634084"}, {"qb": "3246", "num": "100226-MG", "a": 636.0, "d": "2025-09-05", "m": "check", "ref": "1073634242", "n": "part of check 1073634242 ($1,000.00), deposited to Chase Checking x3557"}, {"qb": "3246", "num": "100237-MG", "a": 364.0, "d": "2025-09-05", "m": "check", "ref": "1073634242", "n": "part of check 1073634242"}, {"qb": "3817", "num": "100237-MG", "a": 545.0, "d": "2025-10-10", "m": "other", "ref": "", "n": "QuickBooks Payments payment ID 976532, system deposit 3818 to QuickBooks Checking"}, {"qb": "3891", "num": "100251-MG", "a": 909.0, "d": "2025-11-06", "m": "check", "ref": "1073657200", "n": "part of check 1073657200 ($1,000.00), QB deposit account \"1000 Cash & Cash Equivalents\" (bank-feed account; no other QB record of this check exists for this customer, and the CRM already records the same check series on her later invoices); the other $91.00 paid the held no-number invoice"}, {"qb": "3008", "num": "100257-MG", "a": 664.0, "d": "2025-06-06", "m": "check", "ref": "9647103790", "n": "part of check 9647103790"}, {"qb": "4004", "num": "100257-MG", "a": 154.0, "d": "2025-12-15", "m": "check", "ref": "1073634685", "n": "part of check 1073634685 ($1,000.00), QB deposit account \"1000 Cash & Cash Equivalents\" (bank-feed account; no other QB record of this check exists for this customer, and the CRM already records the same check series on her later invoices); the other $846.00 paid the held no-number invoice"}, {"qb": "4099", "num": "100257-MG", "a": 91.0, "d": "2026-01-12", "m": "check", "ref": "1073634786", "n": "part of check 1073634786 ($1,000.00); the other $909.00 paid 100271, already in the CRM"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('4bbf61e5b7fac9a37b4c25a8fa58410f')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 1 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number; commas, spaces and leading zeros ignored. Exceptions: the listed rows
  -- of different people in other companies, and rows of ANOTHER person from the other LLC-0008 QuickBooks batches that carry a
  -- different QuickBooks invoice id (this QuickBooks file reuses numbers: 496,015 for two people; 01200036 and 1200036).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num, x.leg raw, x.qid from jsonb_to_recordset(j_inv) x(leg text, num text, qid text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num))
               and not (coalesce(a.import_batch_id,'') like 'QB-LEGACY-2026-12-LLC0008-P3-B%' and a.resident_id<>v_res
                        and coalesce(a.notes,'') !~ ('QB invoice id '||x.qid||'([^0-9]|$)')))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, this payer, an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and coalesce(j_grp->>a.payer_alias_id::text, a.payer_alias_id::text)=coalesce(j_grp->>x.pa::text, x.pa::text) and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start<=x.pe and a.period_end>=x.ps
               and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- the same payment (reference number + date) already recorded for this person in any company
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.resident_id=v_res and coalesce(x.ref,'')<>'' and a.reference_number=x.ref and a.payment_date=x.d and a.import_batch_id is distinct from v_batch and a.id<>'01d0037d-8ba3-4c22-8b51-7788488d52a5') then raise exception 'ABORT same payment reference and date already recorded'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id<>v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res)));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'b',balance_due,'s',status,'c',closed_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;

  if not v_nostay then
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2025-07-01', '2025-12-31', 'other', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, Love and Serenity II, home #2, home inferred). Billing-only stay: QuickBooks of Love and Serenity Home Care billed and was paid for 2025-07-01 to 2025-12-31. Dates come from the billing span, not a confirmed move-in or move-out. No assignment, bed or occupancy.');
  end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Love and Serenity Home Care (LLC-0008)%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Love and Serenity Home Care (LLC-0008) (imported 12/22/2026)

QB customer 287 (private pay; her MasterCare billing is already in the CRM). Love and Serenity billed a $909.00 monthly resident portion; invoices dated around the 20th bill the following month. This import adds Jul-Dec 2025 (QB 100213, 100216, 100226, 100237, 100251, 100257); the CRM already holds Jan 2026 onward. She paid $1,000.00 a month, so QuickBooks spread each payment over two invoices; the payment rows follow QuickBooks''s own split. Not imported: $245.00 of QB payment 3008 that QuickBooks applied to 100328 (Jun 2026, already paid in the CRM by other checks). HELD (question LS-Q61): QB invoice with no number dated 11/01/2025 ($937.00: $909.00 board and care + $28.00 services, a second November charge) and the parts of QB payments 3891 ($91.00) and 4004 ($846.00) that pay it.',v_llc,false,'app_manager');
  end if;
  -- the payment trigger recomputes balance_due and refreshes last_activity_at on the person's open collection case of the
  -- same payer (another company's row; these payments are on paid invoices and change no open balance): put every value back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'b')::numeric, status=x->>'s', closed_at=(x->>'c')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and (c.last_activity_at is distinct from (x->>'la')::timestamptz
      or c.balance_due is distinct from (x->>'b')::numeric or c.status is distinct from x->>'s' or c.closed_at is distinct from (x->>'c')::timestamptz);
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id<>v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res)));
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'checksum_existing', v_ck1,
    'stay', (select jsonb_build_object('n',stay_number,'in',move_in_date,'out',discharge_date,'llc',llc_id,'current',is_current) from resident_stay where id=v_stay),
    'current_stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and is_current) = cs0,
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_llc_ok', (select bool_and(llc_id=v_llc) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Love and Serenity Home Care (LLC-0008)%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 5454.0 or (v_out->>'pay_total')::numeric <> 5454.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 5454.0 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 12
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (not v_nostay and (jsonb_typeof(v_out->'stay') is distinct from 'object' or (v_out->'stay'->>'current')::boolean)) or (v_nostay and jsonb_typeof(v_out->'stay') = 'object') or not (v_out->>'current_stays_unchanged')::boolean
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"8b9b9573-03e5-488f-80c8-a750ce08d6f2": 6}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person MG committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person MG skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-P3-B06';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_nostay boolean := false;
  j_grp jsonb := '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": "private", "8b9b9573-03e5-488f-80c8-a750ce08d6f2": "private", "70391de7-21d5-4c81-b4b4-7f87b6a7b02b": "mastercare", "4ed10c09-bb96-4097-a3a7-c1602e15a875": "mastercare", "2d94da69-57c0-42bd-a873-bae3f88a132a": "kaiser"}'::jsonb;
  v_res uuid := '04621800-d185-4f29-bdb7-f448308d033a';
  v_stay uuid := 'e014c0c0-3f90-52f7-99ab-26cd6a5d84b3';
  v_note uuid := '00fdd007-a5eb-524f-b3b7-d72b2c79a943';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 | Love and Serenity Home Care QB customer 135';
  j_prof jsonb := '[{"pk": "KP", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 4500.0, "s": "2023-08-01", "e": "2023-09-30", "rt": "monthly", "id": "62570680-b76b-5f07-abfa-9d83679e0e5b", "n": "Historical profile from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, QB customer 135). Kaiser; monthly rate 4,500.00, 2023-08-01 to 2023-09-30. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "01200021", "num": "01200021-RR", "dt": "2023-08-08", "due": "2023-09-30", "ps": "2023-08-01", "pe": "2023-08-31", "tot": 4500.0, "paid": 4500.0, "wo": 0, "st": "paid", "qid": "1154", "pk": "KP", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 01200021 (id 1154), billed to Kaiser, Love and Serenity Home Care QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "01200022", "num": "01200022-RR", "dt": "2023-09-30", "due": "2023-10-31", "ps": "2023-09-01", "pe": "2023-09-30", "tot": 4500.0, "paid": 4500.0, "wo": 0, "st": "paid", "qid": "1155", "pk": "KP", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 01200022 (id 1155), billed to Kaiser, Love and Serenity Home Care QuickBooks. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "01200021-RR", "d": "Board & Care Services - Kaiser, Aug 2023 (QB \"For Aug\")", "ct": "room_and_board", "q": 1, "u": 4500.0, "a": 4500.0, "ps": "2023-08-01", "pe": "2023-08-31"}, {"num": "01200022-RR", "d": "Board & Care Services - Kaiser, Sep 1-30, 2023", "ct": "room_and_board", "q": 1, "u": 4500.0, "a": 4500.0, "ps": "2023-09-01", "pe": "2023-09-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1169", "num": "01200021-RR", "a": 4500.0, "d": "2023-09-29", "m": "other", "ref": "", "n": "QB \"Undeposited Funds (deleted)\"; check number UNK, memo \"Can''t find check img, sheets says received\""}, {"qb": "1170", "num": "01200022-RR", "a": 4500.0, "d": "2023-10-11", "m": "check", "ref": "23293928", "n": "check 23293928, memo \"Split check\", QB \"Undeposited Funds (deleted)\""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('2dc7364cda0fea028a277cc3c5693c03')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a')) <> 1 or (select count(*) from accounting_customer where id in ('71c5d3b9-dbe0-4558-933e-50aaeca8dcb0')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number; commas, spaces and leading zeros ignored. Exceptions: the listed rows
  -- of different people in other companies, and rows of ANOTHER person from the other LLC-0008 QuickBooks batches that carry a
  -- different QuickBooks invoice id (this QuickBooks file reuses numbers: 496,015 for two people; 01200036 and 1200036).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num, x.leg raw, x.qid from jsonb_to_recordset(j_inv) x(leg text, num text, qid text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num))
               and not (coalesce(a.import_batch_id,'') like 'QB-LEGACY-2026-12-LLC0008-P3-B%' and a.resident_id<>v_res
                        and coalesce(a.notes,'') !~ ('QB invoice id '||x.qid||'([^0-9]|$)')))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, this payer, an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and coalesce(j_grp->>a.payer_alias_id::text, a.payer_alias_id::text)=coalesce(j_grp->>x.pa::text, x.pa::text) and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start<=x.pe and a.period_end>=x.ps
               and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- the same payment (reference number + date) already recorded for this person in any company
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.resident_id=v_res and coalesce(x.ref,'')<>'' and a.reference_number=x.ref and a.payment_date=x.d and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT same payment reference and date already recorded'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id<>v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res)));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'b',balance_due,'s',status,'c',closed_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;

  if not v_nostay then
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2023-08-01', '2023-08-31', 'other', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, Love and Serenity II, home #2, home inferred). Billing-only stay: QuickBooks of Love and Serenity Home Care billed and was paid for 2023-08-01 to 2023-09-30. Dates come from the billing span (ended 2023-08-31, the day before the person''s next CRM stay), not a confirmed move-in or move-out. No assignment, bed or occupancy.');
  end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Love and Serenity Home Care (LLC-0008)%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Love and Serenity Home Care (LLC-0008) (imported 12/22/2026)

QB customer 135 (Kaiser). Love and Serenity billed Kaiser $4,500.00 for Aug 2023 (QB 01200021) and Sep 2023 (QB 01200022); both paid. Her CRM stay at LLC-0001 starts 09/01/2023 (private pay prepaid Sep-Dec 2023 there, Kaiser from Oct 2023), so the billing-only stay here ends 08/31/2023 and the Sep 2023 Kaiser invoice falls after it; nothing in the CRM bills Kaiser for Sep 2023 (question LS-Q62). QB payment 1169 has no check number (memo "Can''t find check img, sheets says received"). Not imported: QB deposit 3568 (02/10/2025, KP Financial $4,500.00) that QuickBooks coded straight to income.',v_llc,false,'app_manager');
  end if;
  -- the payment trigger recomputes balance_due and refreshes last_activity_at on the person's open collection case of the
  -- same payer (another company's row; these payments are on paid invoices and change no open balance): put every value back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'b')::numeric, status=x->>'s', closed_at=(x->>'c')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and (c.last_activity_at is distinct from (x->>'la')::timestamptz
      or c.balance_due is distinct from (x->>'b')::numeric or c.status is distinct from x->>'s' or c.closed_at is distinct from (x->>'c')::timestamptz);
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id<>v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res)));
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'checksum_existing', v_ck1,
    'stay', (select jsonb_build_object('n',stay_number,'in',move_in_date,'out',discharge_date,'llc',llc_id,'current',is_current) from resident_stay where id=v_stay),
    'current_stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and is_current) = cs0,
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_llc_ok', (select bool_and(llc_id=v_llc) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Love and Serenity Home Care (LLC-0008)%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 2 or (v_out->>'inv_total')::numeric <> 9000.0 or (v_out->>'pay_total')::numeric <> 9000.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 9000.0 or (v_out->>'line_count')::int <> 2 or (v_out->>'pay_count')::int <> 2
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (not v_nostay and (jsonb_typeof(v_out->'stay') is distinct from 'object' or (v_out->'stay'->>'current')::boolean)) or (v_nostay and jsonb_typeof(v_out->'stay') = 'object') or not (v_out->>'current_stays_unchanged')::boolean
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"2d94da69-57c0-42bd-a873-bae3f88a132a": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person RR committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person RR skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-P3-B06';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_nostay boolean := true;
  j_grp jsonb := '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": "private", "8b9b9573-03e5-488f-80c8-a750ce08d6f2": "private", "70391de7-21d5-4c81-b4b4-7f87b6a7b02b": "mastercare", "4ed10c09-bb96-4097-a3a7-c1602e15a875": "mastercare", "2d94da69-57c0-42bd-a873-bae3f88a132a": "kaiser"}'::jsonb;
  v_res uuid := '222eb15a-fce2-47c0-addd-6a10ed8a3adf';
  v_stay uuid := '0616376f-bf06-552f-811d-2346874b3d24';
  v_note uuid := 'ae9a6de5-1ab8-5664-805a-030483567f79';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 | Love and Serenity Home Care QB customer 264';
  j_prof jsonb := '[{"pk": "KP", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 4000.0, "s": "2024-05-17", "e": "2024-11-30", "rt": "monthly", "id": "bb812172-f919-50d2-aae0-16324aa10c75", "n": "Historical profile from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, QB customer 264). Kaiser; monthly rate 4,000.00, 2024-05-17 to 2024-11-30. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100098", "num": "100098-CU", "dt": "2024-09-26", "due": "2024-11-10", "ps": "2024-05-17", "pe": "2024-05-31", "tot": 1954.95, "paid": 1954.95, "wo": 0, "st": "paid", "qid": "2195", "pk": "KP", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 100098 (id 2195), billed to Kaiser, Love and Serenity Home Care QuickBooks. QB memo: KP portal submitted 09/26/2024. Paid in full in QuickBooks."}, {"lf": false, "leg": "100099", "num": "100099-CU", "dt": "2024-09-26", "due": "2024-11-10", "ps": "2024-06-01", "pe": "2024-06-30", "tot": 3910.0, "paid": 3910.0, "wo": 0, "st": "paid", "qid": "2196", "pk": "KP", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 100099 (id 2196), billed to Kaiser, Love and Serenity Home Care QuickBooks. QB memo: KP portal submitted 09/26/2024. Paid in full in QuickBooks."}, {"lf": false, "leg": "100100", "num": "100100-CU", "dt": "2024-09-26", "due": "2024-11-10", "ps": "2024-07-01", "pe": "2024-07-31", "tot": 3910.0, "paid": 3910.0, "wo": 0, "st": "paid", "qid": "2197", "pk": "KP", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 100100 (id 2197), billed to Kaiser, Love and Serenity Home Care QuickBooks. QB memo: KP portal submitted 09/26/2024. Paid in full in QuickBooks."}, {"lf": false, "leg": "100101", "num": "100101-CU", "dt": "2024-09-26", "due": "2024-11-10", "ps": "2024-08-01", "pe": "2024-08-31", "tot": 3910.0, "paid": 3910.0, "wo": 0, "st": "paid", "qid": "2198", "pk": "KP", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 100101 (id 2198), billed to Kaiser, Love and Serenity Home Care QuickBooks. QB memo: KP portal submitted 09/26/2024. Paid in full in QuickBooks."}, {"lf": false, "leg": "100102", "num": "100102-CU", "dt": "2024-09-26", "due": "2024-11-10", "ps": "2024-09-01", "pe": "2024-09-30", "tot": 3910.0, "paid": 3910.0, "wo": 0, "st": "paid", "qid": "2199", "pk": "KP", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 100102 (id 2199), billed to Kaiser, Love and Serenity Home Care QuickBooks. QB memo: KP portal submitted 09/26/2024. Paid in full in QuickBooks."}, {"lf": false, "leg": "100132", "num": "100132-CU", "dt": "2024-11-18", "due": "2024-12-01", "ps": "2024-11-01", "pe": "2024-11-30", "tot": 4000.0, "paid": 4000.0, "wo": 0, "st": "paid", "qid": "2287", "pk": "KP", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 100132 (id 2287), billed to Kaiser, Love and Serenity Home Care QuickBooks. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100098-CU", "d": "Board & Care Services - Kaiser, May 17-31, 2024", "ct": "room_and_board", "q": 1, "u": 1999.95, "a": 1999.95, "ps": "2024-05-17", "pe": "2024-05-31"}, {"num": "100098-CU", "d": "Kaiser early payment release fee (QB line)", "ct": "other", "q": 1, "u": -45.0, "a": -45.0, "ps": "2024-05-17", "pe": "2024-05-31"}, {"num": "100099-CU", "d": "Board & Care Services - Kaiser, Jun 2024", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-06-01", "pe": "2024-06-30"}, {"num": "100099-CU", "d": "Kaiser early payment release fee (QB line)", "ct": "other", "q": 1, "u": -90.0, "a": -90.0, "ps": "2024-06-01", "pe": "2024-06-30"}, {"num": "100100-CU", "d": "Board & Care Services - Kaiser, Jul 2024", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-07-01", "pe": "2024-07-31"}, {"num": "100100-CU", "d": "Kaiser early payment release fee (QB line)", "ct": "other", "q": 1, "u": -90.0, "a": -90.0, "ps": "2024-07-01", "pe": "2024-07-31"}, {"num": "100101-CU", "d": "Board & Care Services - Kaiser, Aug 2024", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-08-01", "pe": "2024-08-31"}, {"num": "100101-CU", "d": "Kaiser early payment release fee (QB line)", "ct": "other", "q": 1, "u": -90.0, "a": -90.0, "ps": "2024-08-01", "pe": "2024-08-31"}, {"num": "100102-CU", "d": "Board & Care Services - Kaiser, Sep 2024", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-09-01", "pe": "2024-09-30"}, {"num": "100102-CU", "d": "Kaiser early payment release fee (QB line)", "ct": "other", "q": 1, "u": -90.0, "a": -90.0, "ps": "2024-09-01", "pe": "2024-09-30"}, {"num": "100132-CU", "d": "Board & Care Services - Kaiser, Nov 2024", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-11-01", "pe": "2024-11-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2259", "num": "100098-CU", "a": 1954.95, "d": "2024-10-11", "m": "ach", "ref": "", "n": "ACH, deposited to Chase Checking x3557"}, {"qb": "2260", "num": "100099-CU", "a": 3910.0, "d": "2024-10-11", "m": "ach", "ref": "", "n": "ACH, deposited to Chase Checking x3557"}, {"qb": "2261", "num": "100100-CU", "a": 3910.0, "d": "2024-10-11", "m": "ach", "ref": "", "n": "ACH, deposited to Chase Checking x3557"}, {"qb": "2262", "num": "100101-CU", "a": 3910.0, "d": "2024-10-11", "m": "ach", "ref": "", "n": "ACH, deposited to Chase Checking x3557"}, {"qb": "2263", "num": "100102-CU", "a": 3910.0, "d": "2024-10-11", "m": "ach", "ref": "", "n": "ACH, deposited to Chase Checking x3557"}, {"qb": "2578", "num": "100132-CU", "a": 4000.0, "d": "2024-12-20", "m": "ach", "ref": "", "n": "ACH \"PIF with ACH\", deposited to Chase Checking x3557"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('3a7a3a1ecbc566a2cd2b6a7dfa17c5bb')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a')) <> 1 or (select count(*) from accounting_customer where id in ('71c5d3b9-dbe0-4558-933e-50aaeca8dcb0')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number; commas, spaces and leading zeros ignored. Exceptions: the listed rows
  -- of different people in other companies, and rows of ANOTHER person from the other LLC-0008 QuickBooks batches that carry a
  -- different QuickBooks invoice id (this QuickBooks file reuses numbers: 496,015 for two people; 01200036 and 1200036).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num, x.leg raw, x.qid from jsonb_to_recordset(j_inv) x(leg text, num text, qid text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num))
               and not (coalesce(a.import_batch_id,'') like 'QB-LEGACY-2026-12-LLC0008-P3-B%' and a.resident_id<>v_res
                        and coalesce(a.notes,'') !~ ('QB invoice id '||x.qid||'([^0-9]|$)')))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, this payer, an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and coalesce(j_grp->>a.payer_alias_id::text, a.payer_alias_id::text)=coalesce(j_grp->>x.pa::text, x.pa::text) and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start<=x.pe and a.period_end>=x.ps
               and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- the same payment (reference number + date) already recorded for this person in any company
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.resident_id=v_res and coalesce(x.ref,'')<>'' and a.reference_number=x.ref and a.payment_date=x.d and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT same payment reference and date already recorded'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id<>v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res)));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'b',balance_due,'s',status,'c',closed_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;

  if not v_nostay then
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2024-05-17', '2024-11-30', 'other', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, Love and Serenity II, home #2, home inferred). Billing-only stay: QuickBooks of Love and Serenity Home Care billed and was paid for 2024-05-17 to 2024-11-30. Dates come from the billing span, not a confirmed move-in or move-out. No assignment, bed or occupancy.');
  end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Love and Serenity Home Care (LLC-0008)%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Love and Serenity Home Care (LLC-0008) (imported 12/22/2026)

QB customer 264 (Kaiser). Love and Serenity billed Kaiser for May 17 to Nov 2024 ($4,000.00 a month, less a $90.00 early payment release fee on May-Sep). His CRM stay (LLC-0010, from 05/17/2024) already covers these months, so no stay is added; the CRM bills him only from Jun 2025. Payments 2260-2263 have equal amounts; 2260 is linked to 100099 in QuickBooks and the other three are matched in creation order. HELD (question LS-Q63): QB 100103 (Oct 2024, $4,000.00) and QB payment 2557 ($4,000.00 dated 12/20/2024, entered 12/10/2024, reference "Not Released yet").',v_llc,false,'app_manager');
  end if;
  -- the payment trigger recomputes balance_due and refreshes last_activity_at on the person's open collection case of the
  -- same payer (another company's row; these payments are on paid invoices and change no open balance): put every value back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'b')::numeric, status=x->>'s', closed_at=(x->>'c')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and (c.last_activity_at is distinct from (x->>'la')::timestamptz
      or c.balance_due is distinct from (x->>'b')::numeric or c.status is distinct from x->>'s' or c.closed_at is distinct from (x->>'c')::timestamptz);
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id<>v_stay),
    (select string_agg((to_jsonb(b)-'updated_at')::text, ',' order by b.id) from billing_profile b where b.resident_id=v_res and b.id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    (select string_agg((to_jsonb(a)-'updated_at')::text, ',' order by a.id) from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(l)-'updated_at')::text, ',' order by l.id) from invoice_line_item l where l.invoice_id in (select a.id from accounting_invoice a where a.resident_id=v_res and a.import_batch_id is distinct from v_batch)),
    (select string_agg((to_jsonb(p)-'updated_at')::text, ',' order by p.id) from accounting_payment p where p.resident_id=v_res and p.import_batch_id is distinct from v_batch),
    (select string_agg((to_jsonb(t)-'updated_at')::text, ',' order by t.id) from pni_transaction t where t.resident_id=v_res and coalesce(t.notes,'') not like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    (select string_agg((to_jsonb(n)-'updated_at')::text, ',' order by n.id) from resident_note n where n.resident_id=v_res and n.id<>v_note),
    (select string_agg((to_jsonb(c)-'updated_at')::text, ',' order by c.id) from collection_case c where c.resident_id=v_res),
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res),
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res)));
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'checksum_existing', v_ck1,
    'stay', (select jsonb_build_object('n',stay_number,'in',move_in_date,'out',discharge_date,'llc',llc_id,'current',is_current) from resident_stay where id=v_stay),
    'current_stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and is_current) = cs0,
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,bal,status]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_llc_ok', (select bool_and(llc_id=v_llc) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Love and Serenity Home Care (LLC-0008)%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 21594.95 or (v_out->>'pay_total')::numeric <> 21594.95
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 21594.95 or (v_out->>'line_count')::int <> 11 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (not v_nostay and (jsonb_typeof(v_out->'stay') is distinct from 'object' or (v_out->'stay'->>'current')::boolean)) or (v_nostay and jsonb_typeof(v_out->'stay') = 'object') or not (v_out->>'current_stays_unchanged')::boolean
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"2d94da69-57c0-42bd-a873-bae3f88a132a": 6}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person CU committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person CU skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
