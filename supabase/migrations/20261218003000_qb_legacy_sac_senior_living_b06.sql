-- QuickBooks legacy import, Sacramento Senior Living (CRM LLC-0010), batch QB-LEGACY-2026-12-LLC0010-P3-B06:
-- FILL-IN for six people who are ALREADY Sacramento Senior Living residents in the CRM (homes #7, #24, #25 as the CRM has them).
-- Only QuickBooks history the CRM lacks is added. No resident, stay, assignment, bed or occupancy row is created or changed;
-- no active billing profile or next_invoice_date is touched. Residents are named by initials only; each block checks the
-- existing resident by fixed id AND name fingerprint (md5 of the lower-case name; no name is written here).
--   person SF: 7 invoices $26,600.00 (7 lines), 7 payment rows $26,600.00, 1 new ended profile(s), open balance $0.00.
--   person GH: 5 invoices $15,000.00 (5 lines), 5 payment rows $15,000.00, 1 new ended profile(s), open balance $0.00.
--   person JJ: 5 invoices $18,243.00 (5 lines), 5 payment rows $18,243.00, 1 new ended profile(s), open balance $0.00.
--   person HC: 3 invoices $10,709.71 (5 lines), 3 payment rows $10,709.71, 1 new ended profile(s), open balance $0.00.
--   person MB: 18 invoices $72,645.16 (19 lines), 21 payment rows $72,645.16, 1 new ended profile(s), open balance $0.00.
--   person DC: 15 invoices $37,730.62 (16 lines), 15 payment rows $37,730.62, PNI 8 rows (purchases $474.34, deposits $474.34), 2 new ended profile(s), open balance $0.00.
-- Profiles: one ENDED, inactive, non-recurring historical profile per payer and span (no existing profile covers these
-- dates). Nothing here bills, schedules or emails. Written by System.
-- Held for the office (NOT imported; see REPORT.md): only the specific questionable payments and the invoices they pay:
-- GH 100845(196) + QB payment 2889 and 100845(230) + QB payment 2890; JJ 100845(247) + QB payment 3821; DC 100845(146) +
-- QB payment 2876, 100845(220) + QB payment 2852 and 100845(221) + QB payment 2853.
-- Due dates are QuickBooks's own. One invoice keeps QuickBooks's $100.00 late-fee line as its own line (late_fee_applied).
-- DC's two small transport/purchase invoices are PNI rows (purchases + deposits), not invoices.
-- Guards (each block all-or-nothing): invoice number / bare QB number / legacy number in ANY LLC and ANY status; a CRM
-- invoice of the same person + payer with an overlapping period (any company, not void); an existing QuickBooks payment
-- id in LLC-0010; an existing PNI key or reference; a failed identity check; any post-check mismatch; and a checksum of
-- every row the person already has (resident, stays, profiles, invoices, lines, payments, PNI, notes, collection cases,
-- assignments) taken before and after, which must match. The payment trigger refreshes last_activity_at on an open
-- collection case of the same person; the block puts the old value back. A failed block rolls back with a WARNING (never
-- fails the deploy; re-running writes nothing). Proof: local Postgres 16 (b06/migration.localproof.txt).

-- person SF (existing CRM resident 8c44c497-2383-40ff-96b8-cb56f1b71499): fill-in of Sacramento Senior Living QuickBooks history the CRM lacks.
do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B06';
  v_llc text := 'LLC-0010';
  v_fac uuid := '479f5fa0-b084-4488-9a04-75c1a29e30af';
  v_res uuid := '8c44c497-2383-40ff-96b8-cb56f1b71499';
  v_note uuid := '003d8c70-e39e-5a7a-ba8d-73cc1986ad3a';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; as0 int; st0 int; n0 int; bp0 int; cd0 int := 0; cd1 int := 0;
  v_ck0 text; v_ck1 text; note_new int := 0;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 173 | batch B06';
  v_allow text[] := array[]::text[];
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3800.0, "s": "2025-06-01", "e": "2025-12-31", "rt": "monthly", "id": "0be382a7-b439-5b19-9d98-6e5e5da21aa5", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, QB customer 173, batch B06). Private Pay (Full); monthly rate 3,800.00, 2025-06-01 to 2025-12-31. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "2171224", "num": "2171224-SF", "dt": "2025-05-20", "due": "2025-06-02", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 3800.0, "paid": 3800.0, "st": "paid", "qid": "2211", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "0be382a7-b439-5b19-9d98-6e5e5da21aa5", "ln": "QB invoice 2171224 (id 2211), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. QuickBooks has no line description; the invoice dated the 20th bills the next month. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,224)."}, {"lf": false, "leg": "100845(103)", "num": "100845(103)-SF", "dt": "2025-06-20", "due": "2025-07-03", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 3800.0, "paid": 3800.0, "st": "paid", "qid": "2288", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "0be382a7-b439-5b19-9d98-6e5e5da21aa5", "ln": "QB invoice 100845(103) (id 2288), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. QuickBooks has no line description; the invoice dated the 20th bills the next month. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(142)", "num": "100845(142)-SF", "dt": "2025-07-20", "due": "2025-08-02", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 3800.0, "paid": 3800.0, "st": "paid", "qid": "2521", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "0be382a7-b439-5b19-9d98-6e5e5da21aa5", "ln": "QB invoice 100845(142) (id 2521), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. QuickBooks has no line description; the invoice dated the 20th bills the next month. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(174)", "num": "100845(174)-SF", "dt": "2025-08-20", "due": "2025-09-02", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 3800.0, "paid": 3800.0, "st": "paid", "qid": "2675", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "0be382a7-b439-5b19-9d98-6e5e5da21aa5", "ln": "QB invoice 100845(174) (id 2675), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. QuickBooks has no line description; the invoice dated the 20th bills the next month. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(194)", "num": "100845(194)-SF", "dt": "2025-09-20", "due": "2025-10-03", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 3800.0, "paid": 3800.0, "st": "paid", "qid": "2768", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "0be382a7-b439-5b19-9d98-6e5e5da21aa5", "ln": "QB invoice 100845(194) (id 2768), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. QuickBooks has no line description; the invoice dated the 20th bills the next month. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(228)", "num": "100845(228)-SF", "dt": "2025-10-20", "due": "2025-11-02", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 3800.0, "paid": 3800.0, "st": "paid", "qid": "2860", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "0be382a7-b439-5b19-9d98-6e5e5da21aa5", "ln": "QB invoice 100845(228) (id 2860), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. QuickBooks has no line description; the invoice dated the 20th bills the next month. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(253)", "num": "100845(253)-SF", "dt": "2025-11-20", "due": "2025-12-03", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 3800.0, "paid": 3800.0, "st": "paid", "qid": "3117", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "0be382a7-b439-5b19-9d98-6e5e5da21aa5", "ln": "QB invoice 100845(253) (id 3117), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. QuickBooks has no line description; the invoice dated the 20th bills the next month. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "2171224-SF", "d": "Board & Care Services - private pay - Jun 2025", "ct": "room_and_board", "q": 1, "u": 3800.0, "a": 3800.0, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100845(103)-SF", "d": "Board & Care Services - private pay - Jul 2025", "ct": "room_and_board", "q": 1, "u": 3800.0, "a": 3800.0, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100845(142)-SF", "d": "Board & Care Services - private pay - Aug 2025", "ct": "room_and_board", "q": 1, "u": 3800.0, "a": 3800.0, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "100845(174)-SF", "d": "Board & Care Services - private pay - Sep 2025", "ct": "room_and_board", "q": 1, "u": 3800.0, "a": 3800.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "100845(194)-SF", "d": "Board & Care Services - private pay - Oct 2025", "ct": "room_and_board", "q": 1, "u": 3800.0, "a": 3800.0, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "100845(228)-SF", "d": "Board & Care Services - private pay - Nov 2025", "ct": "room_and_board", "q": 1, "u": 3800.0, "a": 3800.0, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "100845(253)-SF", "d": "Board & Care Services - private pay - Dec 2025", "ct": "room_and_board", "q": 1, "u": 3800.0, "a": 3800.0, "ps": "2025-12-01", "pe": "2025-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2262", "num": "2171224-SF", "a": 3800.0, "d": "2025-06-04", "m": "check", "ref": "1021", "n": "Check #1021, deposited to WF Checking x9419"}, {"qb": "2449", "num": "100845(103)-SF", "a": 3800.0, "d": "2025-07-07", "m": "check", "ref": "1022", "n": "Check #1022, deposited to WF Checking x9419"}, {"qb": "2582", "num": "100845(142)-SF", "a": 3800.0, "d": "2025-08-04", "m": "check", "ref": "1023", "n": "Check #1023, deposited to WF Checking x9419"}, {"qb": "2718", "num": "100845(174)-SF", "a": 3800.0, "d": "2025-09-04", "m": "check", "ref": "1024", "n": "Check #1024, deposited to WF Checking x9419"}, {"qb": "2805", "num": "100845(194)-SF", "a": 3800.0, "d": "2025-10-01", "m": "check", "ref": "1025", "n": "Check #1025, deposited to WF Checking x9419"}, {"qb": "3036", "num": "100845(228)-SF", "a": 3800.0, "d": "2025-11-03", "m": "check", "ref": "1026", "n": "Check #1026, deposited to WF Checking x9419"}, {"qb": "3160", "num": "100845(253)-SF", "a": 3800.0, "d": "2025-12-03", "m": "check", "ref": "1027", "n": "Check #1027, deposited to WF Checking x9419"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- identity: the existing resident by fixed id AND name fingerprint (no name in this file); the resident row is not changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('ba5e3b9792a5c757d42c5de95316d03b') and coalesce(is_soft_deleted,false)=false) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if not exists (select 1 from facility where id=v_fac) then raise exception 'ABORT home missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (EVERY LLC, EVERY status incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, this payer, an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and a.payer_alias_id=x.pa and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch and not (a.number = any(v_allow))) then raise exception 'ABORT overlapping invoice for the same payer already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(ref text, t text) where t.resident_id=v_res and t.deleted_at is null and x.t='deposit' and x.ref is not null and (t.reference_number = x.ref or t.reference_number = 'AR:'||x.ref)) then raise exception 'ABORT pni reference exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into as0 from assignment where resident_id=v_res; select count(*) into st0 from resident_stay where resident_id=v_res;
  select count(*) into n0 from resident_note where resident_id=v_res; select count(*) into bp0 from billing_profile where resident_id=v_res;
  if to_regclass('public.check_deposit_payment') is not null then execute 'select count(*) from public.check_deposit_payment' into cd0; end if;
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
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res)));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  -- ended, inactive historical profiles (an active profile or next_invoice_date is never touched)
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,x.bp,x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,0,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,st text,qid text,pa uuid,cu uuid,bp uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010)%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010) (imported 12/17/2026 by System)

QB customer 173 (private pay), CRM home #7. QuickBooks invoices 2171224 and 100845(103) to 100845(253) (Jun - Dec 2025, $3,800.00 a month) were not in the CRM and are imported, each paid by one check deposited to WF x9419 (checks 1021-1027). The CRM already had January 2026 onward. Left as they are: 202-SF and 257-SF ($150.00 transportation, void in the CRM, paid in QuickBooks), and 287 (QuickBooks bills a $380.00 prorate, the CRM 287-SF bills $3,800.00).',v_llc,false,'app_manager');
    note_new := 1;
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case: put it back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.last_activity_at is distinct from (x->>'la')::timestamptz;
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
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res)));
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;
  if to_regclass('public.check_deposit_payment') is not null then execute 'select count(*) from public.check_deposit_payment' into cd1; end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'checksum_existing', v_ck1,
    'new_profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount,rate_type) order by start_date) from billing_profile b where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'new_profiles_not_ended', (select count(*) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x) and (status<>'ended' or billing_active or recurring_enabled or next_invoice_date is not null)),
    'profile_count_delta', (select count(*) from billing_profile where resident_id=v_res)-bp0,
    'inv[n,date,due,period,total,paid,bal,status,late_fee]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status,late_fee_applied) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null or due_date is null or llc_id<>v_llc or facility_id<>v_fac)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (total <> amount_paid+credits_applied+write_offs_applied+balance or status<>'paid')),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id or i.import_batch_id is distinct from v_batch)),
    'pay_extra_rows', (select count(*) from accounting_payment p where p.invoice_id in (select id from accounting_invoice where resident_id=v_res and import_batch_id=v_batch) and p.import_batch_id is distinct from v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id and coalesce(is_soft_deleted,false)=false),0)),
    'note_delta', (select count(*) from resident_note where resident_id=v_res)-n0, 'note_new', note_new,
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010)%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments_delta', (select count(*) from assignment where resident_id=v_res)-as0,
    'stays_delta', (select count(*) from resident_stay where resident_id=v_res)-st0,
    'check_deposit_rows_new', cd1-cd0,
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'overlap_existing', (select count(*) from accounting_invoice i join accounting_invoice a on a.resident_id=i.resident_id and a.payer_alias_id=i.payer_alias_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and coalesce(a.is_soft_deleted,false)=false and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') and not (a.number = any(v_allow)) where i.resident_id=v_res and i.import_batch_id=v_batch),
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 7 or (v_out->>'inv_total')::numeric <> 26600.0 or (v_out->>'pay_total')::numeric <> 26600.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 26600.0 or (v_out->>'line_count')::int <> 7 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or (v_out->>'line_vs_invoice_mismatch')::int <> 0
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 7}'::jsonb
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments_delta')::int <> 0 or (v_out->>'stays_delta')::int <> 0 or (v_out->>'note_delta')::int <> note_new or (v_out->>'note_count')::int <> 1
     or (v_out->>'profile_count_delta')::int <> 1 or (v_out->>'new_profiles_not_ended')::int <> 0 or (v_out->>'overlap_existing')::int <> 0 or (v_out->>'check_deposit_rows_new')::int <> 0
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person SF committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person SF skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

-- person GH (existing CRM resident fdfe7c41-2c3f-4717-9e75-662768b9e2b8): fill-in of Sacramento Senior Living QuickBooks history the CRM lacks.
do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B06';
  v_llc text := 'LLC-0010';
  v_fac uuid := '479f5fa0-b084-4488-9a04-75c1a29e30af';
  v_res uuid := 'fdfe7c41-2c3f-4717-9e75-662768b9e2b8';
  v_note uuid := '783ab3fa-1bb3-5b80-947f-ad33222f5c31';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; as0 int; st0 int; n0 int; bp0 int; cd0 int := 0; cd1 int := 0;
  v_ck0 text; v_ck1 text; note_new int := 0;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 172 | batch B06';
  v_allow text[] := array[]::text[];
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3000.0, "s": "2025-06-01", "e": "2025-12-31", "rt": "monthly", "id": "96212e7c-b586-577e-bea2-b873f47ab36c", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, QB customer 172, batch B06). Private Pay (Full); monthly rate 3,000.00, 2025-06-01 to 2025-12-31. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100845(91)", "num": "100845(91)-GH", "dt": "2025-05-20", "due": "2025-06-02", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 3000.0, "paid": 3000.0, "st": "paid", "qid": "2230", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "96212e7c-b586-577e-bea2-b873f47ab36c", "ln": "QB invoice 100845(91) (id 2230), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(156)", "num": "100845(156)-GH", "dt": "2025-06-20", "due": "2025-07-03", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 3000.0, "paid": 3000.0, "st": "paid", "qid": "2543", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "96212e7c-b586-577e-bea2-b873f47ab36c", "ln": "QB invoice 100845(156) (id 2543), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. QuickBooks memo names the month. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(157)", "num": "100845(157)-GH", "dt": "2025-06-20", "due": "2025-07-03", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 3000.0, "paid": 3000.0, "st": "paid", "qid": "2544", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "96212e7c-b586-577e-bea2-b873f47ab36c", "ln": "QB invoice 100845(157) (id 2544), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. QuickBooks memo names the month. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(192)", "num": "100845(192)-GH", "dt": "2025-08-20", "due": "2025-09-02", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 3000.0, "paid": 3000.0, "st": "paid", "qid": "2759", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "96212e7c-b586-577e-bea2-b873f47ab36c", "ln": "QB invoice 100845(192) (id 2759), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. QuickBooks memo names the month. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(256)", "num": "100845(256)-GH", "dt": "2025-11-20", "due": "2025-12-03", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 3000.0, "paid": 3000.0, "st": "paid", "qid": "3120", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "96212e7c-b586-577e-bea2-b873f47ab36c", "ln": "QB invoice 100845(256) (id 3120), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100845(91)-GH", "d": "Board & Care Services - private pay - Jun 2025", "ct": "room_and_board", "q": 1, "u": 3000.0, "a": 3000.0, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100845(156)-GH", "d": "Board & Care Services - private pay - Jul 2025", "ct": "room_and_board", "q": 1, "u": 3000.0, "a": 3000.0, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100845(157)-GH", "d": "Board & Care Services - private pay - Aug 2025", "ct": "room_and_board", "q": 1, "u": 3000.0, "a": 3000.0, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "100845(192)-GH", "d": "Board & Care Services - private pay - Sep 2025", "ct": "room_and_board", "q": 1, "u": 3000.0, "a": 3000.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "100845(256)-GH", "d": "Board & Care Services - private pay - Dec 2025", "ct": "room_and_board", "q": 1, "u": 3000.0, "a": 3000.0, "ps": "2025-12-01", "pe": "2025-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2467", "num": "100845(91)-GH", "a": 3000.0, "d": "2025-06-20", "m": "check", "ref": "1237", "n": "Check #1237, deposited to WF Checking x9419"}, {"qb": "2723", "num": "100845(156)-GH", "a": 3000.0, "d": "2025-09-05", "m": "check", "ref": "1240", "n": "Check #1240, deposited to WF Checking x9419"}, {"qb": "2767", "num": "100845(157)-GH", "a": 3000.0, "d": "2025-09-19", "m": "check", "ref": "1241", "n": "Check #1241, deposited to WF Checking x9419"}, {"qb": "2854", "num": "100845(192)-GH", "a": 3000.0, "d": "2025-10-10", "m": "check", "ref": "1259", "n": "Check #1259; QuickBooks deposit account Cash & Cash Equivalents; matches the WF x9419 mobile deposit of $3,000.00 on 10/14/2025 (QB deposit 3076)"}, {"qb": "3795", "num": "100845(256)-GH", "a": 3000.0, "d": "2026-05-06", "m": "check", "ref": "1263", "n": "Check #1263 for $6,000.00, deposited to WF Checking x9419; QuickBooks applies $3,000.00 here and $3,000.00 to 100845(322), which the CRM already has"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- identity: the existing resident by fixed id AND name fingerprint (no name in this file); the resident row is not changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('2bc135974d849205907a471a29eee389') and coalesce(is_soft_deleted,false)=false) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if not exists (select 1 from facility where id=v_fac) then raise exception 'ABORT home missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (EVERY LLC, EVERY status incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, this payer, an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and a.payer_alias_id=x.pa and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch and not (a.number = any(v_allow))) then raise exception 'ABORT overlapping invoice for the same payer already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(ref text, t text) where t.resident_id=v_res and t.deleted_at is null and x.t='deposit' and x.ref is not null and (t.reference_number = x.ref or t.reference_number = 'AR:'||x.ref)) then raise exception 'ABORT pni reference exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into as0 from assignment where resident_id=v_res; select count(*) into st0 from resident_stay where resident_id=v_res;
  select count(*) into n0 from resident_note where resident_id=v_res; select count(*) into bp0 from billing_profile where resident_id=v_res;
  if to_regclass('public.check_deposit_payment') is not null then execute 'select count(*) from public.check_deposit_payment' into cd0; end if;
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
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res)));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  -- ended, inactive historical profiles (an active profile or next_invoice_date is never touched)
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,x.bp,x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,0,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,st text,qid text,pa uuid,cu uuid,bp uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010)%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010) (imported 12/17/2026 by System)

QB customer 172 (private pay), CRM home #7. Imported: QuickBooks invoices 100845(91), (156), (157), (192) and (256) for Jun, Jul, Aug, Sep and Dec 2025 at $3,000.00. Check 1259 (Sep) is recorded in QuickBooks against Cash & Cash Equivalents; it matches the $3,000.00 mobile deposit to WF x9419 on 10/14/2025. Check 1263 ($6,000.00, 05/06/2026) paid Dec 2025 and 100845(322); the CRM already holds the 100845(322) half. Held for the office (not imported): Oct and Nov 2025, 100845(196) and 100845(230), paid in QuickBooks by checks 1260 and 1261 recorded against Cash & Cash Equivalents with no matching bank deposit.',v_llc,false,'app_manager');
    note_new := 1;
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case: put it back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.last_activity_at is distinct from (x->>'la')::timestamptz;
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
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res)));
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;
  if to_regclass('public.check_deposit_payment') is not null then execute 'select count(*) from public.check_deposit_payment' into cd1; end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'checksum_existing', v_ck1,
    'new_profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount,rate_type) order by start_date) from billing_profile b where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'new_profiles_not_ended', (select count(*) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x) and (status<>'ended' or billing_active or recurring_enabled or next_invoice_date is not null)),
    'profile_count_delta', (select count(*) from billing_profile where resident_id=v_res)-bp0,
    'inv[n,date,due,period,total,paid,bal,status,late_fee]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status,late_fee_applied) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null or due_date is null or llc_id<>v_llc or facility_id<>v_fac)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (total <> amount_paid+credits_applied+write_offs_applied+balance or status<>'paid')),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id or i.import_batch_id is distinct from v_batch)),
    'pay_extra_rows', (select count(*) from accounting_payment p where p.invoice_id in (select id from accounting_invoice where resident_id=v_res and import_batch_id=v_batch) and p.import_batch_id is distinct from v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id and coalesce(is_soft_deleted,false)=false),0)),
    'note_delta', (select count(*) from resident_note where resident_id=v_res)-n0, 'note_new', note_new,
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010)%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments_delta', (select count(*) from assignment where resident_id=v_res)-as0,
    'stays_delta', (select count(*) from resident_stay where resident_id=v_res)-st0,
    'check_deposit_rows_new', cd1-cd0,
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'overlap_existing', (select count(*) from accounting_invoice i join accounting_invoice a on a.resident_id=i.resident_id and a.payer_alias_id=i.payer_alias_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and coalesce(a.is_soft_deleted,false)=false and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') and not (a.number = any(v_allow)) where i.resident_id=v_res and i.import_batch_id=v_batch),
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 15000.0 or (v_out->>'pay_total')::numeric <> 15000.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 15000.0 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or (v_out->>'line_vs_invoice_mismatch')::int <> 0
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 5}'::jsonb
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments_delta')::int <> 0 or (v_out->>'stays_delta')::int <> 0 or (v_out->>'note_delta')::int <> note_new or (v_out->>'note_count')::int <> 1
     or (v_out->>'profile_count_delta')::int <> 1 or (v_out->>'new_profiles_not_ended')::int <> 0 or (v_out->>'overlap_existing')::int <> 0 or (v_out->>'check_deposit_rows_new')::int <> 0
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person GH committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person GH skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

-- person JJ (existing CRM resident 232954fc-d26e-40de-b57c-6e6c67ddbcbb): fill-in of Sacramento Senior Living QuickBooks history the CRM lacks.
do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B06';
  v_llc text := 'LLC-0010';
  v_fac uuid := '479f5fa0-b084-4488-9a04-75c1a29e30af';
  v_res uuid := '232954fc-d26e-40de-b57c-6e6c67ddbcbb';
  v_note uuid := 'cae6fd06-ee87-5486-a193-390a5a717ad5';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; as0 int; st0 int; n0 int; bp0 int; cd0 int := 0; cd1 int := 0;
  v_ck0 text; v_ck1 text; note_new int := 0;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 200 | batch B06';
  v_allow text[] := array[]::text[];
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2025-08-20", "e": "2025-11-18", "rt": "daily", "id": "0d6bbc6d-e082-5330-8a44-0ca4ddcb07bd", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, QB customer 200, batch B06). MasterCare Recuperative; daily rate 202.70, 2025-08-20 to 2025-11-18. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100845(187)", "num": "100845(187)-JJ", "dt": "2025-08-21", "due": "2025-10-20", "ps": "2025-08-20", "pe": "2025-08-31", "tot": 2229.7, "paid": 2229.7, "st": "paid", "qid": "2691", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "bp": "0d6bbc6d-e082-5330-8a44-0ca4ddcb07bd", "ln": "QB invoice 100845(187) (id 2691), billed to MasterCare Recuperative, Sacramento Senior Living QuickBooks. QuickBooks memo: Billing for 08/20/2025-08/31/2025. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(218)", "num": "100845(218)-JJ", "dt": "2025-09-20", "due": "2025-11-19", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 6081.0, "paid": 6081.0, "st": "paid", "qid": "2829", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "bp": "0d6bbc6d-e082-5330-8a44-0ca4ddcb07bd", "ln": "QB invoice 100845(218) (id 2829), billed to MasterCare Recuperative, Sacramento Senior Living QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(225)", "num": "100845(225)-JJ", "dt": "2025-10-16", "due": "2025-12-15", "ps": "2025-10-01", "pe": "2025-10-15", "tot": 3040.5, "paid": 3040.5, "st": "paid", "qid": "2857", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "bp": "0d6bbc6d-e082-5330-8a44-0ca4ddcb07bd", "ln": "QB invoice 100845(225) (id 2857), billed to MasterCare Recuperative, Sacramento Senior Living QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(246)", "num": "100845(246)-JJ", "dt": "2025-10-31", "due": "2025-12-30", "ps": "2025-10-16", "pe": "2025-10-31", "tot": 3243.2, "paid": 3243.2, "st": "paid", "qid": "3027", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "bp": "0d6bbc6d-e082-5330-8a44-0ca4ddcb07bd", "ln": "QB invoice 100845(246) (id 3027), billed to MasterCare Recuperative, Sacramento Senior Living QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(248)", "num": "100845(248)-JJ", "dt": "2025-11-18", "due": "2026-01-17", "ps": "2025-11-01", "pe": "2025-11-18", "tot": 3648.6, "paid": 3648.6, "st": "paid", "qid": "3110", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "bp": "0d6bbc6d-e082-5330-8a44-0ca4ddcb07bd", "ln": "QB invoice 100845(248) (id 3110), billed to MasterCare Recuperative, Sacramento Senior Living QuickBooks. QuickBooks memo: Final Billing for 11/01/2025-11/18/2025. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100845(187)-JJ", "d": "Board & Care Services - MasterCare Recuperative per diem 08/20-08/31/2025 (11 days x $202.70, as QuickBooks bills it)", "ct": "room_and_board", "q": 1, "u": 2229.7, "a": 2229.7, "ps": "2025-08-20", "pe": "2025-08-31"}, {"num": "100845(218)-JJ", "d": "Board & Care Services - MasterCare Recuperative per diem 09/01-09/30/2025 (30 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 6081.0, "a": 6081.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "100845(225)-JJ", "d": "Board & Care Services - MasterCare Recuperative per diem 10/01-10/15/2025 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-10-01", "pe": "2025-10-15"}, {"num": "100845(246)-JJ", "d": "Board & Care Services - MasterCare Recuperative per diem 10/16-10/31/2025 (16 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3243.2, "a": 3243.2, "ps": "2025-10-16", "pe": "2025-10-31"}, {"num": "100845(248)-JJ", "d": "Board & Care Services - MasterCare Recuperative per diem 11/01-11/18/2025, final billing (18 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3648.6, "a": 3648.6, "ps": "2025-11-01", "pe": "2025-11-18"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3259", "num": "100845(187)-JJ", "a": 2229.7, "d": "2026-01-15", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to WF Checking x9419 (QB memo: payment made 01/12/26)"}, {"qb": "3814", "num": "100845(218)-JJ", "a": 6081.0, "d": "2026-05-22", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to WF Checking x9419"}, {"qb": "3670", "num": "100845(225)-JJ", "a": 3040.5, "d": "2026-03-31", "m": "ach", "ref": "", "n": "One QB payment of $6,283.70 over 100845(225) and 100845(246); MasterCare ACH, deposited to WF Checking x9419"}, {"qb": "3670", "num": "100845(246)-JJ", "a": 3243.2, "d": "2026-03-31", "m": "ach", "ref": "", "n": "One QB payment of $6,283.70 over 100845(225) and 100845(246); MasterCare ACH, deposited to WF Checking x9419"}, {"qb": "3638", "num": "100845(248)-JJ", "a": 3648.6, "d": "2026-03-26", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to WF Checking x9419"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- identity: the existing resident by fixed id AND name fingerprint (no name in this file); the resident row is not changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('663bf53f65ddf1dba47581d54b177b68') and coalesce(is_soft_deleted,false)=false) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if not exists (select 1 from facility where id=v_fac) then raise exception 'ABORT home missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (EVERY LLC, EVERY status incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, this payer, an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and a.payer_alias_id=x.pa and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch and not (a.number = any(v_allow))) then raise exception 'ABORT overlapping invoice for the same payer already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(ref text, t text) where t.resident_id=v_res and t.deleted_at is null and x.t='deposit' and x.ref is not null and (t.reference_number = x.ref or t.reference_number = 'AR:'||x.ref)) then raise exception 'ABORT pni reference exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into as0 from assignment where resident_id=v_res; select count(*) into st0 from resident_stay where resident_id=v_res;
  select count(*) into n0 from resident_note where resident_id=v_res; select count(*) into bp0 from billing_profile where resident_id=v_res;
  if to_regclass('public.check_deposit_payment') is not null then execute 'select count(*) from public.check_deposit_payment' into cd0; end if;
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
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res)));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  -- ended, inactive historical profiles (an active profile or next_invoice_date is never touched)
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,x.bp,x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,0,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,st text,qid text,pa uuid,cu uuid,bp uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010)%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010) (imported 12/17/2026 by System)

QB customer 200 (MasterCare Recuperative), CRM home #7, at $202.70 a day. Imported: QuickBooks invoices 100845(187), (218), (225), (246) and the "Final Billing" 100845(248) for 08/20/2025-11/18/2025, each paid by MasterCare ACH into WF x9419. The MasterCare Long-Term history (QB customer 230) was already in the CRM. Held for the office (not imported): 100845(247), MasterCare Recuperative 11/01-11/15/2025 ($3,040.50), and its QuickBooks payment 3821 of 05/22/2026; the final bill 100845(248) already covers 11/01-11/18/2025, so November may have been billed and paid twice.',v_llc,false,'app_manager');
    note_new := 1;
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case: put it back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.last_activity_at is distinct from (x->>'la')::timestamptz;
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
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res)));
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;
  if to_regclass('public.check_deposit_payment') is not null then execute 'select count(*) from public.check_deposit_payment' into cd1; end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'checksum_existing', v_ck1,
    'new_profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount,rate_type) order by start_date) from billing_profile b where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'new_profiles_not_ended', (select count(*) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x) and (status<>'ended' or billing_active or recurring_enabled or next_invoice_date is not null)),
    'profile_count_delta', (select count(*) from billing_profile where resident_id=v_res)-bp0,
    'inv[n,date,due,period,total,paid,bal,status,late_fee]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status,late_fee_applied) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null or due_date is null or llc_id<>v_llc or facility_id<>v_fac)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (total <> amount_paid+credits_applied+write_offs_applied+balance or status<>'paid')),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id or i.import_batch_id is distinct from v_batch)),
    'pay_extra_rows', (select count(*) from accounting_payment p where p.invoice_id in (select id from accounting_invoice where resident_id=v_res and import_batch_id=v_batch) and p.import_batch_id is distinct from v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id and coalesce(is_soft_deleted,false)=false),0)),
    'note_delta', (select count(*) from resident_note where resident_id=v_res)-n0, 'note_new', note_new,
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010)%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments_delta', (select count(*) from assignment where resident_id=v_res)-as0,
    'stays_delta', (select count(*) from resident_stay where resident_id=v_res)-st0,
    'check_deposit_rows_new', cd1-cd0,
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'overlap_existing', (select count(*) from accounting_invoice i join accounting_invoice a on a.resident_id=i.resident_id and a.payer_alias_id=i.payer_alias_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and coalesce(a.is_soft_deleted,false)=false and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') and not (a.number = any(v_allow)) where i.resident_id=v_res and i.import_batch_id=v_batch),
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 18243.0 or (v_out->>'pay_total')::numeric <> 18243.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 18243.0 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or (v_out->>'line_vs_invoice_mismatch')::int <> 0
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 5}'::jsonb
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments_delta')::int <> 0 or (v_out->>'stays_delta')::int <> 0 or (v_out->>'note_delta')::int <> note_new or (v_out->>'note_count')::int <> 1
     or (v_out->>'profile_count_delta')::int <> 1 or (v_out->>'new_profiles_not_ended')::int <> 0 or (v_out->>'overlap_existing')::int <> 0 or (v_out->>'check_deposit_rows_new')::int <> 0
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JJ committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JJ skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

-- person HC (existing CRM resident 4510880f-bef5-44f7-a3e2-bfb22ab78aa3): fill-in of Sacramento Senior Living QuickBooks history the CRM lacks.
do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B06';
  v_llc text := 'LLC-0010';
  v_fac uuid := '0df788e6-131c-4e3e-bbec-31ba29c43026';
  v_res uuid := '4510880f-bef5-44f7-a3e2-bfb22ab78aa3';
  v_note uuid := 'e6d9a5e8-5f39-5a64-85cf-283e4fef034a';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; as0 int; st0 int; n0 int; bp0 int; cd0 int := 0; cd1 int := 0;
  v_ck0 text; v_ck1 text; note_new int := 0;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 187 | batch B06';
  v_allow text[] := array[]::text[];
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-04-28", "e": "2025-06-19", "rt": "daily", "id": "1047c696-1dea-5727-a006-d1608f8d6848", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, QB customer 187, batch B06). MasterCare Recuperative; daily rate 202.07, 2025-04-28 to 2025-06-19. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "100845(99)", "num": "100845(99)-HC", "dt": "2025-06-16", "due": "2025-06-29", "ps": "2025-04-28", "pe": "2025-04-30", "tot": 606.21, "paid": 606.21, "st": "paid", "qid": "2284", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "bp": "1047c696-1dea-5727-a006-d1608f8d6848", "ln": "QB invoice 100845(99) (id 2284), billed to MasterCare Recuperative, Sacramento Senior Living QuickBooks. QuickBooks memo: Billing for 04/28/25-04/30/25. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(100)", "num": "100845(100)-HC", "dt": "2025-06-16", "due": "2025-07-10", "ps": "2025-05-01", "pe": "2025-05-31", "tot": 6264.17, "paid": 6264.17, "st": "paid", "qid": "2285", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "bp": "1047c696-1dea-5727-a006-d1608f8d6848", "ln": "QB invoice 100845(100) (id 2285), billed to MasterCare Recuperative, Sacramento Senior Living QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(101)", "num": "100845(101)-HC", "dt": "2025-06-16", "due": "2025-06-29", "ps": "2025-06-01", "pe": "2025-06-19", "tot": 3839.33, "paid": 3839.33, "st": "paid", "qid": "2286", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "bp": "1047c696-1dea-5727-a006-d1608f8d6848", "ln": "QB invoice 100845(101) (id 2286), billed to MasterCare Recuperative, Sacramento Senior Living QuickBooks. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100845(99)-HC", "d": "Board & Care Services - MasterCare Recuperative per diem 04/28-04/30/2025 (3 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 606.21, "a": 606.21, "ps": "2025-04-28", "pe": "2025-04-30"}, {"num": "100845(100)-HC", "d": "Board & Care Services - MasterCare Recuperative per diem 05/01-05/15/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-05-01", "pe": "2025-05-31"}, {"num": "100845(100)-HC", "d": "Board & Care Services - MasterCare Recuperative per diem 05/16-05/31/2025 (16 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-05-01", "pe": "2025-05-31"}, {"num": "100845(101)-HC", "d": "Board & Care Services - MasterCare Recuperative per diem 06/01-06/15/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-19"}, {"num": "100845(101)-HC", "d": "Board & Care Services - MasterCare Recuperative per diem 06/16-06/19/2025 (4 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 808.28, "a": 808.28, "ps": "2025-06-01", "pe": "2025-06-19"}]'::jsonb;
  j_pay jsonb := '[{"qb": "3135", "num": "100845(99)-HC", "a": 606.21, "d": "2025-11-24", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to WF Checking x9419"}, {"qb": "3136", "num": "100845(100)-HC", "a": 6264.17, "d": "2025-11-24", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to WF Checking x9419"}, {"qb": "3137", "num": "100845(101)-HC", "a": 3839.33, "d": "2025-11-24", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to WF Checking x9419"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- identity: the existing resident by fixed id AND name fingerprint (no name in this file); the resident row is not changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('df9f19a32a2b03f7309dd23c8a491915') and coalesce(is_soft_deleted,false)=false) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if not exists (select 1 from facility where id=v_fac) then raise exception 'ABORT home missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (EVERY LLC, EVERY status incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, this payer, an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and a.payer_alias_id=x.pa and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch and not (a.number = any(v_allow))) then raise exception 'ABORT overlapping invoice for the same payer already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(ref text, t text) where t.resident_id=v_res and t.deleted_at is null and x.t='deposit' and x.ref is not null and (t.reference_number = x.ref or t.reference_number = 'AR:'||x.ref)) then raise exception 'ABORT pni reference exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into as0 from assignment where resident_id=v_res; select count(*) into st0 from resident_stay where resident_id=v_res;
  select count(*) into n0 from resident_note where resident_id=v_res; select count(*) into bp0 from billing_profile where resident_id=v_res;
  if to_regclass('public.check_deposit_payment') is not null then execute 'select count(*) from public.check_deposit_payment' into cd0; end if;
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
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res)));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  -- ended, inactive historical profiles (an active profile or next_invoice_date is never touched)
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,x.bp,x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,0,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,st text,qid text,pa uuid,cu uuid,bp uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010)%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010) (imported 12/17/2026 by System)

QB customer 187 (MasterCare Recuperative, deleted in QuickBooks), CRM home #24, at $202.07 a day. Imported: QuickBooks invoices 100845(99), (100) and (101) for 04/28/2025-06/19/2025, paid by MasterCare ACH into WF x9419 on 11/24/2025. Not imported: the two voided $0.00 invoices 100845(136) and 100845(138), and the Charity customer (QB 214). The MasterCare Long-Term history (QB 196) was already in the CRM.',v_llc,false,'app_manager');
    note_new := 1;
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case: put it back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.last_activity_at is distinct from (x->>'la')::timestamptz;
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
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res)));
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;
  if to_regclass('public.check_deposit_payment') is not null then execute 'select count(*) from public.check_deposit_payment' into cd1; end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'checksum_existing', v_ck1,
    'new_profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount,rate_type) order by start_date) from billing_profile b where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'new_profiles_not_ended', (select count(*) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x) and (status<>'ended' or billing_active or recurring_enabled or next_invoice_date is not null)),
    'profile_count_delta', (select count(*) from billing_profile where resident_id=v_res)-bp0,
    'inv[n,date,due,period,total,paid,bal,status,late_fee]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status,late_fee_applied) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null or due_date is null or llc_id<>v_llc or facility_id<>v_fac)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (total <> amount_paid+credits_applied+write_offs_applied+balance or status<>'paid')),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id or i.import_batch_id is distinct from v_batch)),
    'pay_extra_rows', (select count(*) from accounting_payment p where p.invoice_id in (select id from accounting_invoice where resident_id=v_res and import_batch_id=v_batch) and p.import_batch_id is distinct from v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id and coalesce(is_soft_deleted,false)=false),0)),
    'note_delta', (select count(*) from resident_note where resident_id=v_res)-n0, 'note_new', note_new,
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010)%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments_delta', (select count(*) from assignment where resident_id=v_res)-as0,
    'stays_delta', (select count(*) from resident_stay where resident_id=v_res)-st0,
    'check_deposit_rows_new', cd1-cd0,
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'overlap_existing', (select count(*) from accounting_invoice i join accounting_invoice a on a.resident_id=i.resident_id and a.payer_alias_id=i.payer_alias_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and coalesce(a.is_soft_deleted,false)=false and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') and not (a.number = any(v_allow)) where i.resident_id=v_res and i.import_batch_id=v_batch),
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 10709.71 or (v_out->>'pay_total')::numeric <> 10709.71
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 10709.71 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or (v_out->>'line_vs_invoice_mismatch')::int <> 0
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 3}'::jsonb
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments_delta')::int <> 0 or (v_out->>'stays_delta')::int <> 0 or (v_out->>'note_delta')::int <> note_new or (v_out->>'note_count')::int <> 1
     or (v_out->>'profile_count_delta')::int <> 1 or (v_out->>'new_profiles_not_ended')::int <> 0 or (v_out->>'overlap_existing')::int <> 0 or (v_out->>'check_deposit_rows_new')::int <> 0
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person HC committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person HC skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

-- person MB (existing CRM resident e609537a-9542-4566-ba88-22f31c6bd00a): fill-in of Sacramento Senior Living QuickBooks history the CRM lacks.
do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B06';
  v_llc text := 'LLC-0010';
  v_fac uuid := '73b2db90-3961-4e3e-9df7-3289eb0c9412';
  v_res uuid := 'e609537a-9542-4566-ba88-22f31c6bd00a';
  v_note uuid := '3183384a-79c6-5520-a215-bac14dee93a4';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; as0 int; st0 int; n0 int; bp0 int; cd0 int := 0; cd1 int := 0;
  v_ck0 text; v_ck1 text; note_new int := 0;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 128 and 122 | batch B06';
  v_allow text[] := array[]::text[];
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4000.0, "s": "2024-05-27", "e": "2025-12-31", "rt": "monthly", "id": "519faf95-6acb-5b22-b125-a3b8476d858a", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, QB customer 128 and 122, batch B06). Private Pay (Full); monthly rate 4,000.00, 2024-05-27 to 2025-12-31. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1167178", "num": "1167178-MB", "dt": "2024-05-28", "due": "2024-05-28", "ps": "2024-05-27", "pe": "2024-06-30", "tot": 4645.16, "paid": 4645.16, "st": "paid", "qid": "971", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 1167178 (id 971), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. QuickBooks memo: May & June. Paid in full in QuickBooks. QuickBooks shows the number with commas (1,167,178)."}, {"lf": false, "leg": "2171034", "num": "2171034-MB", "dt": "2024-07-08", "due": "2024-07-21", "ps": "2024-07-01", "pe": "2024-07-31", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "1082", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 2171034 (id 1082), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,034)."}, {"lf": false, "leg": "2171049", "num": "2171049-MB", "dt": "2024-07-20", "due": "2024-08-10", "ps": "2024-08-01", "pe": "2024-08-31", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "1244", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 2171049 (id 1244), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,049)."}, {"lf": false, "leg": "2171050", "num": "2171050-MB", "dt": "2024-08-20", "due": "2024-09-01", "ps": "2024-09-01", "pe": "2024-09-30", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "1248", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 2171050 (id 1248), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,050)."}, {"lf": false, "leg": "2171067", "num": "2171067-MB", "dt": "2024-09-20", "due": "2024-10-01", "ps": "2024-10-01", "pe": "2024-10-31", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "1317", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 2171067 (id 1317), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,067)."}, {"lf": false, "leg": "2171086", "num": "2171086-MB", "dt": "2024-10-18", "due": "2024-10-31", "ps": "2024-11-01", "pe": "2024-11-30", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "1487", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 2171086 (id 1487), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,086)."}, {"lf": false, "leg": "2171106", "num": "2171106-MB", "dt": "2024-11-20", "due": "2024-12-10", "ps": "2024-12-01", "pe": "2024-12-31", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "1589", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 2171106 (id 1589), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,106)."}, {"lf": false, "leg": "2171118", "num": "2171118-MB", "dt": "2024-12-18", "due": "2024-12-31", "ps": "2025-01-01", "pe": "2025-01-31", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "1685", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 2171118 (id 1685), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,118)."}, {"lf": false, "leg": "2171130", "num": "2171130-MB", "dt": "2025-01-20", "due": "2025-02-01", "ps": "2025-02-01", "pe": "2025-02-28", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "1750", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 2171130 (id 1750), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,130)."}, {"lf": false, "leg": "2171152", "num": "2171152-MB", "dt": "2025-02-20", "due": "2025-03-01", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "1918", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 2171152 (id 1918), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,152)."}, {"lf": false, "leg": "2171178", "num": "2171178-MB", "dt": "2025-03-20", "due": "2025-04-10", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "2024", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 2171178 (id 2024), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,178)."}, {"lf": false, "leg": "2171226", "num": "2171226-MB", "dt": "2025-05-20", "due": "2025-06-01", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "2213", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 2171226 (id 2213), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,226)."}, {"lf": false, "leg": "100845(106)", "num": "100845(106)-MB", "dt": "2025-06-20", "due": "2025-07-01", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "2291", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 100845(106) (id 2291), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(145)", "num": "100845(145)-MB", "dt": "2025-07-20", "due": "2025-08-01", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "2524", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 100845(145) (id 2524), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(176)", "num": "100845(176)-MB", "dt": "2025-08-20", "due": "2025-09-01", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "2677", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 100845(176) (id 2677), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(197)", "num": "100845(197)-MB", "dt": "2025-09-20", "due": "2025-10-01", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "2771", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 100845(197) (id 2771), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(231)", "num": "100845(231)-MB", "dt": "2025-10-20", "due": "2025-11-01", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "2863", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 100845(231) (id 2863), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(257)", "num": "100845(257)-MB", "dt": "2025-11-20", "due": "2025-12-01", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 4000.0, "paid": 4000.0, "st": "paid", "qid": "3121", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "bp": "519faf95-6acb-5b22-b125-a3b8476d858a", "ln": "QB invoice 100845(257) (id 3121), billed to Private Pay (Full), Sacramento Senior Living QuickBooks. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1167178-MB", "d": "Board & Care Services - Shared Room, 05/27-05/31/2024 prorated (5 days)", "ct": "room_and_board", "q": 1, "u": 645.16, "a": 645.16, "ps": "2024-05-27", "pe": "2024-06-30"}, {"num": "1167178-MB", "d": "Board & Care Services - Shared Room - Jun 2024", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-05-27", "pe": "2024-06-30"}, {"num": "2171034-MB", "d": "Board & Care Services - private pay - Jul 2024", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-07-01", "pe": "2024-07-31"}, {"num": "2171049-MB", "d": "Board & Care Services - private pay - Aug 2024", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-08-01", "pe": "2024-08-31"}, {"num": "2171050-MB", "d": "Board & Care Services - private pay - Sep 2024", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-09-01", "pe": "2024-09-30"}, {"num": "2171067-MB", "d": "Board & Care Services - private pay - Oct 2024", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-10-01", "pe": "2024-10-31"}, {"num": "2171086-MB", "d": "Board & Care Services - private pay - Nov 2024", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-11-01", "pe": "2024-11-30"}, {"num": "2171106-MB", "d": "Board & Care Services - private pay - Dec 2024", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-12-01", "pe": "2024-12-31"}, {"num": "2171118-MB", "d": "Board & Care Services - private pay - Jan 2025", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2025-01-01", "pe": "2025-01-31"}, {"num": "2171130-MB", "d": "Board & Care Services - private pay - Feb 2025", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2025-02-01", "pe": "2025-02-28"}, {"num": "2171152-MB", "d": "Board & Care Services - private pay - Mar 2025", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2025-03-01", "pe": "2025-03-31"}, {"num": "2171178-MB", "d": "Board & Care Services - private pay - Apr 2025", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "2171226-MB", "d": "Board & Care Services - private pay - Jun 2025", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100845(106)-MB", "d": "Board & Care Services - private pay - Jul 2025", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100845(145)-MB", "d": "Board & Care Services - private pay - Aug 2025", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "100845(176)-MB", "d": "Board & Care Services - private pay - Sep 2025", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "100845(197)-MB", "d": "Board & Care Services - private pay - Oct 2025", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "100845(231)-MB", "d": "Board & Care Services - private pay - Nov 2025", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "100845(257)-MB", "d": "Board & Care Services - private pay - Dec 2025", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2025-12-01", "pe": "2025-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "972", "num": "1167178-MB", "a": 500.0, "d": "2024-05-28", "m": "check", "ref": "541", "n": "Check #541, deposited to WF Checking x9419 (QB memo: Deposit for the resident)"}, {"qb": "1004", "num": "1167178-MB", "a": 4000.0, "d": "2024-06-04", "m": "check", "ref": "504", "n": "Check #504, deposited to WF Checking x9419"}, {"qb": "1005", "num": "1167178-MB", "a": 145.16, "d": "2024-06-04", "m": "check", "ref": "543", "n": "Check #543, deposited to WF Checking x9419"}, {"qb": "1083", "num": "2171034-MB", "a": 4000.0, "d": "2024-07-08", "m": "check", "ref": "505", "n": "Check #505, deposited to WF Checking x9419"}, {"qb": "1246", "num": "2171049-MB", "a": 2300.0, "d": "2024-07-20", "m": "check", "ref": "506", "n": "Check #506, deposited to WF Checking x9419"}, {"qb": "1245", "num": "2171049-MB", "a": 1700.0, "d": "2024-07-20", "m": "check", "ref": "548", "n": "Check #548, deposited to WF Checking x9419"}, {"qb": "1301", "num": "2171050-MB", "a": 4000.0, "d": "2024-09-10", "m": "check", "ref": "", "n": "No check number in QuickBooks; deposited to WF Checking x9419"}, {"qb": "1468", "num": "2171067-MB", "a": 4000.0, "d": "2024-10-04", "m": "check", "ref": "508", "n": "Check #508, deposited to WF Checking x9419"}, {"qb": "1567", "num": "2171086-MB", "a": 4000.0, "d": "2024-11-08", "m": "check", "ref": "509", "n": "Check #509, deposited to WF Checking x9419"}, {"qb": "1668", "num": "2171106-MB", "a": 4000.0, "d": "2024-12-12", "m": "check", "ref": "510", "n": "Check #510, deposited to WF Checking x9419"}, {"qb": "1737", "num": "2171118-MB", "a": 4000.0, "d": "2025-01-10", "m": "check", "ref": "511", "n": "Check #511, deposited to WF Checking x9419"}, {"qb": "1878", "num": "2171130-MB", "a": 4000.0, "d": "2025-02-10", "m": "check", "ref": "513", "n": "Check #513, deposited to WF Checking x9419"}, {"qb": "2066", "num": "2171152-MB", "a": 4000.0, "d": "2025-03-07", "m": "check", "ref": "515", "n": "Check #515, deposited to WF Checking x9419"}, {"qb": "2068", "num": "2171178-MB", "a": 4000.0, "d": "2025-04-05", "m": "check", "ref": "516", "n": "Check #516, deposited to WF Checking x9419"}, {"qb": "2281", "num": "2171226-MB", "a": 4000.0, "d": "2025-06-16", "m": "check", "ref": "519", "n": "Check #519, deposited to WF Checking x9419"}, {"qb": "2452", "num": "100845(106)-MB", "a": 4000.0, "d": "2025-07-08", "m": "check", "ref": "520", "n": "Check #520, deposited to WF Checking x9419"}, {"qb": "2650", "num": "100845(145)-MB", "a": 4000.0, "d": "2025-08-08", "m": "check", "ref": "521", "n": "Check #521, deposited to WF Checking x9419"}, {"qb": "2735", "num": "100845(176)-MB", "a": 4000.0, "d": "2025-09-09", "m": "check", "ref": "522", "n": "Check #522, deposited to WF Checking x9419"}, {"qb": "2855", "num": "100845(197)-MB", "a": 4000.0, "d": "2025-10-10", "m": "check", "ref": "523", "n": "Check #523; QuickBooks deposit account Cash & Cash Equivalents; matches the WF x9419 mobile deposit of $4,000.00 on 10/14/2025 (QB deposit 3077)"}, {"qb": "3115", "num": "100845(231)-MB", "a": 4000.0, "d": "2025-11-19", "m": "check", "ref": "524", "n": "Check #524, deposited to WF Checking x9419"}, {"qb": "3214", "num": "100845(257)-MB", "a": 4000.0, "d": "2025-12-22", "m": "check", "ref": "525", "n": "Check #525, deposited to WF Checking x9419"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- identity: the existing resident by fixed id AND name fingerprint (no name in this file); the resident row is not changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('64d4b38e40e90500ec8e44e6c0ecbd5f') and coalesce(is_soft_deleted,false)=false) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if not exists (select 1 from facility where id=v_fac) then raise exception 'ABORT home missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (EVERY LLC, EVERY status incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, this payer, an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and a.payer_alias_id=x.pa and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch and not (a.number = any(v_allow))) then raise exception 'ABORT overlapping invoice for the same payer already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(ref text, t text) where t.resident_id=v_res and t.deleted_at is null and x.t='deposit' and x.ref is not null and (t.reference_number = x.ref or t.reference_number = 'AR:'||x.ref)) then raise exception 'ABORT pni reference exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into as0 from assignment where resident_id=v_res; select count(*) into st0 from resident_stay where resident_id=v_res;
  select count(*) into n0 from resident_note where resident_id=v_res; select count(*) into bp0 from billing_profile where resident_id=v_res;
  if to_regclass('public.check_deposit_payment') is not null then execute 'select count(*) from public.check_deposit_payment' into cd0; end if;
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
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res)));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  -- ended, inactive historical profiles (an active profile or next_invoice_date is never touched)
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,x.bp,x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,0,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,st text,qid text,pa uuid,cu uuid,bp uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010)%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010) (imported 12/17/2026 by System)

QB customer 128 (private pay; 122 is a deleted duplicate), CRM home #25, $4,000.00 a month from 05/27/2024 (May prorated 5 days, $645.16). Imported: QuickBooks invoice 1,167,178 (May-June 2024) and the monthly invoices 2171034 to 100845(257) (Jul 2024 - Dec 2025, except May 2025, which the CRM already has as 2171195-MB). Check 523 (Oct 2025) is recorded in QuickBooks against Cash & Cash Equivalents; it matches the $4,000.00 mobile deposit to WF x9419 on 10/14/2025. Not imported: a $500.00 "Deposit" sales receipt of 05/07/2024 on the deleted customer (possibly the same $500.00 as check 541 of 05/28/2024).',v_llc,false,'app_manager');
    note_new := 1;
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case: put it back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.last_activity_at is distinct from (x->>'la')::timestamptz;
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
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res)));
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;
  if to_regclass('public.check_deposit_payment') is not null then execute 'select count(*) from public.check_deposit_payment' into cd1; end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'checksum_existing', v_ck1,
    'new_profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount,rate_type) order by start_date) from billing_profile b where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'new_profiles_not_ended', (select count(*) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x) and (status<>'ended' or billing_active or recurring_enabled or next_invoice_date is not null)),
    'profile_count_delta', (select count(*) from billing_profile where resident_id=v_res)-bp0,
    'inv[n,date,due,period,total,paid,bal,status,late_fee]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status,late_fee_applied) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null or due_date is null or llc_id<>v_llc or facility_id<>v_fac)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (total <> amount_paid+credits_applied+write_offs_applied+balance or status<>'paid')),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id or i.import_batch_id is distinct from v_batch)),
    'pay_extra_rows', (select count(*) from accounting_payment p where p.invoice_id in (select id from accounting_invoice where resident_id=v_res and import_batch_id=v_batch) and p.import_batch_id is distinct from v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id and coalesce(is_soft_deleted,false)=false),0)),
    'note_delta', (select count(*) from resident_note where resident_id=v_res)-n0, 'note_new', note_new,
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010)%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments_delta', (select count(*) from assignment where resident_id=v_res)-as0,
    'stays_delta', (select count(*) from resident_stay where resident_id=v_res)-st0,
    'check_deposit_rows_new', cd1-cd0,
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'overlap_existing', (select count(*) from accounting_invoice i join accounting_invoice a on a.resident_id=i.resident_id and a.payer_alias_id=i.payer_alias_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and coalesce(a.is_soft_deleted,false)=false and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') and not (a.number = any(v_allow)) where i.resident_id=v_res and i.import_batch_id=v_batch),
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 18 or (v_out->>'inv_total')::numeric <> 72645.16 or (v_out->>'pay_total')::numeric <> 72645.16
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 72645.16 or (v_out->>'line_count')::int <> 19 or (v_out->>'pay_count')::int <> 21
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or (v_out->>'line_vs_invoice_mismatch')::int <> 0
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 18}'::jsonb
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'assignments_delta')::int <> 0 or (v_out->>'stays_delta')::int <> 0 or (v_out->>'note_delta')::int <> note_new or (v_out->>'note_count')::int <> 1
     or (v_out->>'profile_count_delta')::int <> 1 or (v_out->>'new_profiles_not_ended')::int <> 0 or (v_out->>'overlap_existing')::int <> 0 or (v_out->>'check_deposit_rows_new')::int <> 0
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person MB committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person MB skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

-- person DC (existing CRM resident a172bfa0-dabc-4318-b7f2-aa395a41d4fb): fill-in of Sacramento Senior Living QuickBooks history the CRM lacks.
do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0010-P3-B06';
  v_llc text := 'LLC-0010';
  v_fac uuid := '0df788e6-131c-4e3e-bbec-31ba29c43026';
  v_res uuid := 'a172bfa0-dabc-4318-b7f2-aa395a41d4fb';
  v_note uuid := 'b090326f-4925-5171-b2a8-e25575b21a11';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; as0 int; st0 int; n0 int; bp0 int; cd0 int := 0; cd1 int := 0;
  v_ck0 text; v_ck1 text; note_new int := 0;
  v_tag text := 'QB legacy import 2026-12-17 | Sacramento Senior Living QB customer 153 and 154 | batch B06';
  v_allow text[] := array[]::text[];
  j_prof jsonb := '[{"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 4256.46, "s": "2025-03-01", "e": "2025-09-30", "rt": "monthly", "id": "cbcc3c18-98e3-5100-8e74-466b3297288f", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, QB customer 153 and 154, batch B06). MasterCare Long-Term; monthly rate 4,256.46, 2025-03-01 to 2025-09-30. Never billed by the CRM."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1343.54, "s": "2025-02-01", "e": "2025-12-31", "rt": "monthly", "id": "36ed1c0a-916e-5536-9182-1fec0c7bb3c4", "n": "Historical profile from QuickBooks legacy import (Sacramento Senior Living, CRM LLC-0010, QB customer 153 and 154, batch B06). Private Pay (Resident''s Portion); monthly rate 1,343.54, 2025-02-01 to 2025-12-31. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "2171129", "num": "2171129-DC", "dt": "2025-02-20", "due": "2025-03-01", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 4256.46, "paid": 4256.46, "st": "paid", "qid": "1749", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "bp": "cbcc3c18-98e3-5100-8e74-466b3297288f", "ln": "QB invoice 2171129 (id 1749), billed to MasterCare Long-Term, Sacramento Senior Living QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,129)."}, {"lf": false, "leg": "2171196", "num": "2171196-DC", "dt": "2025-04-20", "due": "2025-05-01", "ps": "2025-05-01", "pe": "2025-05-31", "tot": 4256.46, "paid": 4256.46, "st": "paid", "qid": "2128", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "bp": "cbcc3c18-98e3-5100-8e74-466b3297288f", "ln": "QB invoice 2171196 (id 2128), billed to MasterCare Long-Term, Sacramento Senior Living QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,196)."}, {"lf": false, "leg": "2171227", "num": "2171227-DC", "dt": "2025-05-20", "due": "2025-06-01", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 4256.46, "paid": 4256.46, "st": "paid", "qid": "2214", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "bp": "cbcc3c18-98e3-5100-8e74-466b3297288f", "ln": "QB invoice 2171227 (id 2214), billed to MasterCare Long-Term, Sacramento Senior Living QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,227)."}, {"lf": false, "leg": "100845(107)", "num": "100845(107)-DC", "dt": "2025-06-20", "due": "2025-07-01", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 4256.46, "paid": 4256.46, "st": "paid", "qid": "2292", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "bp": "cbcc3c18-98e3-5100-8e74-466b3297288f", "ln": "QB invoice 100845(107) (id 2292), billed to MasterCare Long-Term, Sacramento Senior Living QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(177)", "num": "100845(177)-DC", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 4256.46, "paid": 4256.46, "st": "paid", "qid": "2678", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "bp": "cbcc3c18-98e3-5100-8e74-466b3297288f", "ln": "QB invoice 100845(177) (id 2678), billed to MasterCare Long-Term, Sacramento Senior Living QuickBooks. Paid in full in QuickBooks."}, {"lf": true, "leg": "2171180", "num": "2171180-DC", "dt": "2025-03-20", "due": "2025-04-01", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 4356.46, "paid": 4356.46, "st": "paid", "qid": "2026", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "bp": "cbcc3c18-98e3-5100-8e74-466b3297288f", "ln": "QB invoice 2171180 (id 2026), billed to MasterCare Long-Term, Sacramento Senior Living QuickBooks. The $100.00 QuickBooks late-fee line is kept as its own line and the invoice is flagged late_fee_applied. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,180)."}, {"lf": false, "leg": "2171164", "num": "2171164-DC", "dt": "2025-02-20", "due": "2025-03-05", "ps": "2025-02-01", "pe": "2025-02-28", "tot": 1343.54, "paid": 1343.54, "st": "paid", "qid": "1955", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "bp": "36ed1c0a-916e-5536-9182-1fec0c7bb3c4", "ln": "QB invoice 2171164 (id 1955), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks. QuickBooks customer: the conservator account. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,164)."}, {"lf": false, "leg": "2171165", "num": "2171165-DC", "dt": "2025-02-20", "due": "2025-03-10", "ps": "2025-03-01", "pe": "2025-03-31", "tot": 1343.54, "paid": 1343.54, "st": "paid", "qid": "1956", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "bp": "36ed1c0a-916e-5536-9182-1fec0c7bb3c4", "ln": "QB invoice 2171165 (id 1956), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks. QuickBooks customer: the conservator account. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,165)."}, {"lf": false, "leg": "2171202", "num": "2171202-DC", "dt": "2025-04-21", "due": "2025-05-10", "ps": "2025-04-01", "pe": "2025-04-30", "tot": 1343.54, "paid": 1343.54, "st": "paid", "qid": "2134", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "bp": "36ed1c0a-916e-5536-9182-1fec0c7bb3c4", "ln": "QB invoice 2171202 (id 2134), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks. QuickBooks customer: the conservator account. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,202)."}, {"lf": false, "leg": "2171203", "num": "2171203-DC", "dt": "2025-04-21", "due": "2025-05-10", "ps": "2025-05-01", "pe": "2025-05-31", "tot": 1343.54, "paid": 1343.54, "st": "paid", "qid": "2135", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "bp": "36ed1c0a-916e-5536-9182-1fec0c7bb3c4", "ln": "QB invoice 2171203 (id 2135), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks. QuickBooks customer: the conservator account. Paid in full in QuickBooks. QuickBooks shows the number with commas (2,171,203)."}, {"lf": false, "leg": "100845(83)", "num": "100845(83)-DC", "dt": "2025-05-20", "due": "2025-06-10", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 1343.54, "paid": 1343.54, "st": "paid", "qid": "2222", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "bp": "36ed1c0a-916e-5536-9182-1fec0c7bb3c4", "ln": "QB invoice 100845(83) (id 2222), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks. QuickBooks customer: the conservator account. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(154)", "num": "100845(154)-DC", "dt": "2025-06-20", "due": "2025-07-10", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 1343.54, "paid": 1343.54, "st": "paid", "qid": "2541", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "bp": "36ed1c0a-916e-5536-9182-1fec0c7bb3c4", "ln": "QB invoice 100845(154) (id 2541), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks. QuickBooks customer: the conservator account. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(155)", "num": "100845(155)-DC", "dt": "2025-07-20", "due": "2025-08-10", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 1343.54, "paid": 1343.54, "st": "paid", "qid": "2542", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "bp": "36ed1c0a-916e-5536-9182-1fec0c7bb3c4", "ln": "QB invoice 100845(155) (id 2542), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks. QuickBooks customer: the conservator account. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(235)", "num": "100845(235)-DC", "dt": "2025-10-20", "due": "2025-11-02", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 1343.54, "paid": 1343.54, "st": "paid", "qid": "2867", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "bp": "36ed1c0a-916e-5536-9182-1fec0c7bb3c4", "ln": "QB invoice 100845(235) (id 2867), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks. QuickBooks customer: the conservator account. Paid in full in QuickBooks."}, {"lf": false, "leg": "100845(262)", "num": "100845(262)-DC", "dt": "2025-11-20", "due": "2025-12-03", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 1343.54, "paid": 1343.54, "st": "paid", "qid": "3126", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "bp": "36ed1c0a-916e-5536-9182-1fec0c7bb3c4", "ln": "QB invoice 100845(262) (id 3126), billed to Private Pay (Resident''s Portion), Sacramento Senior Living QuickBooks. QuickBooks customer: the conservator account. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "2171129-DC", "d": "Board & Care Services - MasterCare Long-Term - Mar 2025", "ct": "room_and_board", "q": 1, "u": 4256.46, "a": 4256.46, "ps": "2025-03-01", "pe": "2025-03-31"}, {"num": "2171196-DC", "d": "Board & Care Services - MasterCare Long-Term - May 2025", "ct": "room_and_board", "q": 1, "u": 4256.46, "a": 4256.46, "ps": "2025-05-01", "pe": "2025-05-31"}, {"num": "2171227-DC", "d": "Board & Care Services - MasterCare Long-Term - Jun 2025", "ct": "room_and_board", "q": 1, "u": 4256.46, "a": 4256.46, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100845(107)-DC", "d": "Board & Care Services - MasterCare Long-Term - Jul 2025", "ct": "room_and_board", "q": 1, "u": 4256.46, "a": 4256.46, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100845(177)-DC", "d": "Board & Care Services - MasterCare Long-Term - Sep 2025", "ct": "room_and_board", "q": 1, "u": 4256.46, "a": 4256.46, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "2171180-DC", "d": "Board & Care Services - MasterCare Long-Term - Apr 2025", "ct": "room_and_board", "q": 1, "u": 4256.46, "a": 4256.46, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "2171180-DC", "d": "Late fee (QB line \"Flat fee - Applied on Apr 2, 2025\")", "ct": "other", "q": 1, "u": 100.0, "a": 100.0, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "2171164-DC", "d": "Board & Care Services - resident''s portion (paid by the conservator) - Feb 2025", "ct": "room_and_board", "q": 1, "u": 1343.54, "a": 1343.54, "ps": "2025-02-01", "pe": "2025-02-28"}, {"num": "2171165-DC", "d": "Board & Care Services - resident''s portion (paid by the conservator) - Mar 2025", "ct": "room_and_board", "q": 1, "u": 1343.54, "a": 1343.54, "ps": "2025-03-01", "pe": "2025-03-31"}, {"num": "2171202-DC", "d": "Board & Care Services - resident''s portion (paid by the conservator) - Apr 2025", "ct": "room_and_board", "q": 1, "u": 1343.54, "a": 1343.54, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "2171203-DC", "d": "Board & Care Services - resident''s portion (paid by the conservator) - May 2025", "ct": "room_and_board", "q": 1, "u": 1343.54, "a": 1343.54, "ps": "2025-05-01", "pe": "2025-05-31"}, {"num": "100845(83)-DC", "d": "Board & Care Services - resident''s portion (paid by the conservator) - Jun 2025", "ct": "room_and_board", "q": 1, "u": 1343.54, "a": 1343.54, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100845(154)-DC", "d": "Board & Care Services - resident''s portion (paid by the conservator) - Jul 2025", "ct": "room_and_board", "q": 1, "u": 1343.54, "a": 1343.54, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100845(155)-DC", "d": "Board & Care Services - resident''s portion (paid by the conservator) - Aug 2025", "ct": "room_and_board", "q": 1, "u": 1343.54, "a": 1343.54, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "100845(235)-DC", "d": "Board & Care Services - resident''s portion (paid by the conservator) - Nov 2025", "ct": "room_and_board", "q": 1, "u": 1343.54, "a": 1343.54, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "100845(262)-DC", "d": "Board & Care Services - resident''s portion (paid by the conservator) - Dec 2025", "ct": "room_and_board", "q": 1, "u": 1343.54, "a": 1343.54, "ps": "2025-12-01", "pe": "2025-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "2150", "num": "2171129-DC", "a": 4256.46, "d": "2025-04-23", "m": "ach", "ref": "4.24.25", "n": "MasterCare ACH, deposited to WF Checking x9419"}, {"qb": "2252", "num": "2171180-DC", "a": 4356.46, "d": "2025-06-02", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to WF Checking x9419 (includes the $100.00 late fee)"}, {"qb": "2555", "num": "2171196-DC", "a": 4256.46, "d": "2025-07-25", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to WF Checking x9419"}, {"qb": "2554", "num": "2171227-DC", "a": 4256.46, "d": "2025-07-25", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to WF Checking x9419"}, {"qb": "2762", "num": "100845(107)-DC", "a": 4256.46, "d": "2025-09-08", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to WF Checking x9419"}, {"qb": "3004", "num": "100845(177)-DC", "a": 4256.46, "d": "2025-09-29", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to WF Checking x9419"}, {"qb": "1997", "num": "2171164-DC", "a": 1343.54, "d": "2025-03-10", "m": "check", "ref": "1087", "n": "Check #1087 from the conservator, deposited to WF Checking x9419"}, {"qb": "1998", "num": "2171165-DC", "a": 1343.54, "d": "2025-03-10", "m": "check", "ref": "1086", "n": "Check #1086 from the conservator, deposited to WF Checking x9419"}, {"qb": "2173", "num": "2171202-DC", "a": 1343.54, "d": "2025-05-05", "m": "check", "ref": "1092", "n": "Check #1092 from the conservator, deposited to WF Checking x9419"}, {"qb": "2172", "num": "2171203-DC", "a": 1343.54, "d": "2025-05-05", "m": "check", "ref": "1091", "n": "Check #1091 from the conservator, deposited to WF Checking x9419"}, {"qb": "2261", "num": "100845(83)-DC", "a": 1343.54, "d": "2025-06-04", "m": "check", "ref": "1093", "n": "Check #1093 from the conservator, deposited to WF Checking x9419"}, {"qb": "2643", "num": "100845(154)-DC", "a": 1343.54, "d": "2025-08-07", "m": "check", "ref": "1095", "n": "Check #1095 from the conservator, deposited to WF Checking x9419"}, {"qb": "2585", "num": "100845(155)-DC", "a": 1343.54, "d": "2025-08-04", "m": "check", "ref": "1094", "n": "Check #1094 from the conservator, deposited to WF Checking x9419"}, {"qb": "3047", "num": "100845(235)-DC", "a": 1343.54, "d": "2025-11-05", "m": "check", "ref": "1100", "n": "Check #1100 from the conservator, deposited to WF Checking x9419"}, {"qb": "3168", "num": "100845(262)-DC", "a": 1343.54, "d": "2025-12-05", "m": "check", "ref": "1102", "n": "Check #1102 from the conservator, deposited to WF Checking x9419"}]'::jsonb;
  j_pni jsonb := '[{"k": "QB invoice 2171127 line 1", "t": "purchase", "a": 150.0, "d": "2025-01-09", "ds": "Transportation to an appointment (QB invoice 2171127)", "src": "Sacramento Senior Living", "ref": "2171127", "m": "other", "n": ""}, {"k": "QB invoice 2171127 line 2", "t": "purchase", "a": 48.63, "d": "2024-12-31", "ds": "Cigarettes (QB invoice 2171127)", "src": "Sacramento Senior Living", "ref": "2171127", "m": "other", "n": ""}, {"k": "QB invoice 2171127 line 3", "t": "purchase", "a": 49.21, "d": "2024-12-13", "ds": "Cigarettes (QB invoice 2171127)", "src": "Sacramento Senior Living", "ref": "2171127", "m": "other", "n": ""}, {"k": "QB invoice 2171148 line 1", "t": "purchase", "a": 76.5, "d": "2025-02-14", "ds": "Store purchase (QB invoice 2171148)", "src": "Sacramento Senior Living", "ref": "2171148", "m": "other", "n": ""}, {"k": "QB invoice 2171148 line 2", "t": "purchase", "a": 150.0, "d": "2025-02-14", "ds": "Transportation (QB invoice 2171148)", "src": "Sacramento Senior Living", "ref": "2171148", "m": "other", "n": ""}, {"k": "QB payment 1761", "t": "deposit", "a": 150.0, "d": "2025-01-20", "ds": "Reimbursed by the conservator, check #1083 (QB payment 1761, invoice 2171127)", "src": "Conservator", "ref": "1083", "m": "check", "n": "deposited to WF Checking x9419"}, {"k": "QB payment 1999", "t": "deposit", "a": 97.84, "d": "2025-03-10", "ds": "Reimbursed by the conservator, check #1085 (QB payment 1999, invoice 2171127)", "src": "Conservator", "ref": "1085", "m": "check", "n": "deposited to WF Checking x9419"}, {"k": "QB payment 2000", "t": "deposit", "a": 226.5, "d": "2025-03-10", "ds": "Reimbursed by the conservator, check #1084 (QB payment 2000, invoice 2171148)", "src": "Conservator", "ref": "1084", "m": "check", "n": "deposited to WF Checking x9419"}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- identity: the existing resident by fixed id AND name fingerprint (no name in this file); the resident row is not changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('d70a851f4de9df19d2d376207c131d62') and coalesce(is_soft_deleted,false)=false) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if not exists (select 1 from facility where id=v_fac) then raise exception 'ABORT home missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (EVERY LLC, EVERY status incl. void): the suffixed CRM number, the bare QB number (also as the prefix of a
  -- suffixed number) or either as legacy_qb_invoice_number
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(a.number,',','') in (x.num, x.leg)
                    or split_part(replace(a.number,',',''),'-',1) = x.leg
                    or replace(coalesce(a.legacy_qb_invoice_number,''),',','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, this payer, an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and a.payer_alias_id=x.pa and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch and not (a.number = any(v_allow))) then raise exception 'ABORT overlapping invoice for the same payer already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(ref text, t text) where t.resident_id=v_res and t.deleted_at is null and x.t='deposit' and x.ref is not null and (t.reference_number = x.ref or t.reference_number = 'AR:'||x.ref)) then raise exception 'ABORT pni reference exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into as0 from assignment where resident_id=v_res; select count(*) into st0 from resident_stay where resident_id=v_res;
  select count(*) into n0 from resident_note where resident_id=v_res; select count(*) into bp0 from billing_profile where resident_id=v_res;
  if to_regclass('public.check_deposit_payment') is not null then execute 'select count(*) from public.check_deposit_payment' into cd0; end if;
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
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res)));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  -- ended, inactive historical profiles (an active profile or next_invoice_date is never touched)
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);

  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,x.bp,x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,0,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,dt date,due date,ps date,pe date,tot numeric,paid numeric,st text,qid text,pa uuid,cu uuid,bp uuid,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010)%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010) (imported 12/17/2026 by System)

QB customers 153 (MasterCare Long-Term, $4,256.46 a month) and 154 (resident''s portion paid by the conservator, $1,343.54 a month; deleted in QuickBooks), CRM home #24. Imported: MasterCare invoices 2171129 to 100845(177) for Mar-Sep 2025 except August (Apr 2025 carries a $100.00 late fee), the conservator''s invoices for Feb-Aug and Nov-Dec 2025, and two small transport/purchase invoices as PNI (2171127, 2171148). Held for the office (not imported): MasterCare August 2025, 100845(146), with QuickBooks payment 2876 (Cash & Cash Equivalents, same day and amount as the WF deposit that pays September); and the conservator''s Sep and Oct 2025, 100845(220) and 100845(221), with checks 1098 and 1099 (Cash & Cash Equivalents, no matching bank deposit). The CRM already had Jan 2025 (1138550-DC, LLC-0012) and Oct 2025 onward.',v_llc,false,'app_manager');
    note_new := 1;
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case: put it back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.last_activity_at is distinct from (x->>'la')::timestamptz;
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
    (select string_agg((to_jsonb(g)-'updated_at')::text, ',' order by g.id) from assignment g where g.resident_id=v_res)));
  if v_ck1 is distinct from v_ck0 then raise exception 'ABORT existing rows of this person changed (checksum % -> %)', v_ck0, v_ck1; end if;
  if to_regclass('public.check_deposit_payment') is not null then execute 'select count(*) from public.check_deposit_payment' into cd1; end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'checksum_existing', v_ck1,
    'new_profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount,rate_type) order by start_date) from billing_profile b where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'new_profiles_not_ended', (select count(*) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x) and (status<>'ended' or billing_active or recurring_enabled or next_invoice_date is not null)),
    'profile_count_delta', (select count(*) from billing_profile where resident_id=v_res)-bp0,
    'inv[n,date,due,period,total,paid,bal,status,late_fee]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,balance,status,late_fee_applied) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null or due_date is null or llc_id<>v_llc or facility_id<>v_fac)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (total <> amount_paid+credits_applied+write_offs_applied+balance or status<>'paid')),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id or i.import_batch_id is distinct from v_batch)),
    'pay_extra_rows', (select count(*) from accounting_payment p where p.invoice_id in (select id from accounting_invoice where resident_id=v_res and import_batch_id=v_batch) and p.import_batch_id is distinct from v_batch),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id and coalesce(is_soft_deleted,false)=false),0)),
    'note_delta', (select count(*) from resident_note where resident_id=v_res)-n0, 'note_new', note_new,
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Sacramento Senior Living (LLC-0010)%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'assignments_delta', (select count(*) from assignment where resident_id=v_res)-as0,
    'stays_delta', (select count(*) from resident_stay where resident_id=v_res)-st0,
    'check_deposit_rows_new', cd1-cd0,
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'overlap_existing', (select count(*) from accounting_invoice i join accounting_invoice a on a.resident_id=i.resident_id and a.payer_alias_id=i.payer_alias_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and coalesce(a.is_soft_deleted,false)=false and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') and not (a.number = any(v_allow)) where i.resident_id=v_res and i.import_batch_id=v_batch),
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 15 or (v_out->>'inv_total')::numeric <> 37730.62 or (v_out->>'pay_total')::numeric <> 37730.62
     or (v_out->>'inv_late_fee_count')::int <> 1 or (v_out->>'line_total')::numeric <> 37730.62 or (v_out->>'line_count')::int <> 16 or (v_out->>'pay_count')::int <> 15
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or (v_out->>'line_vs_invoice_mismatch')::int <> 0
     or (v_out->'inv_by_payer') <> '{"70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 6, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 9}'::jsonb
     or (v_out->>'pni_count')::int <> 8 or (v_out->>'pni_deposits')::numeric <> 474.34 or (v_out->>'pni_purchases')::numeric <> 474.34
     or (v_out->>'assignments_delta')::int <> 0 or (v_out->>'stays_delta')::int <> 0 or (v_out->>'note_delta')::int <> note_new or (v_out->>'note_count')::int <> 1
     or (v_out->>'profile_count_delta')::int <> 2 or (v_out->>'new_profiles_not_ended')::int <> 0 or (v_out->>'overlap_existing')::int <> 0 or (v_out->>'check_deposit_rows_new')::int <> 0
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person DC committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person DC skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
