-- QuickBooks legacy import, Golden Heritage Senior Care (CRM LLC-0003). Batch QB-LEGACY-2026-12-LLC0003-P3-B13: FILL-IN.
-- Migration version stamp: placeholder, the committer picks it (later than the live ledger max).
-- People who ALREADY are CRM residents. Only QuickBooks invoices / payments the CRM does not have are added; no existing row is
-- changed or deleted, and no resident, assignment, bed, current stay or active billing profile is touched.
-- Each block checks the existing resident by fixed id AND name fingerprint (md5 of the lower-case name; no name is written here),
-- then adds ended historical billing profiles (never billed, recurring off), one internal note, and the missing invoices and
-- payments (llc_id LLC-0003):
--   person AH: 1 invoices $3,500.00 (1 lines), 3 payment rows $3,500.00, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person SNL: 5 invoices $4,956.40 (5 lines), 10 payment rows $4,956.40, 0 write-offs $0.00, 1 ended profiles, 4 PNI rows, open balance $0.00.
--   person VP: 5 invoices $18,052.43 (6 lines), 6 payment rows $18,052.43, 0 write-offs $0.00, 2 ended profiles, 0 PNI rows, open balance $0.00.
-- AH: nothing held. Not imported: QuickBooks credit memo 11200522 (08/07/2025, -$4,594.22); the CRM already carries that money as the
-- write-off on 391403-AH and the write-offs on 115253-AH / 391366-AH (see REPORT.md).
-- SNL: nothing held. Not imported (already in the CRM): 11200620-SN (Jun 2026) and the native invoices after it; the CEPS TV and
-- cigarette charges and the deposits 1421031 / 1424574 / 1428172 / 1431497 (CRM PNI rows).
-- VP: nothing held. Not imported: the recuperative QuickBooks customer (the CRM MASTER INVOICE covers 10/14/2025-01/15/2026).
-- Guards (each block is all-or-nothing): invoice number / bare QB number / legacy number in ANY company and ANY status (commas,
-- spaces, leading zeros ignored; only the listed rows of other people in other companies that share a QB number are exempt);
-- a CRM invoice of the same person, same payer TYPE (MasterCare / private pay) and an overlapping period (any company, not void; a missing, backwards or typo
-- period end counts as the period-start month); a payment of the person (any company, soft-deleted too) with the same check
-- number, or the same amount within 3 days; an existing QuickBooks payment id in LLC-0003 (as qb_payment_id, or as a reference
-- number; exact rows of other people exempt), or a payment with the same check reference and date; any post-check mismatch; and a checksum of every row the person already has (resident,
-- stays, profiles, invoices, lines, payments, PNI, notes, collection cases and efforts, assignments, bed-lease obligations)
-- taken before and after the block, which must match. The payment trigger payment_clears_collections_queue refreshes an open
-- collection case of the same person and payer; the block puts back last_activity_at, and balance_due only when the trigger's
-- recomputation equals an unchanged open balance (fixed restore from legacylane fix7). A failed block rolls back with a WARNING
-- (never fails the deploy; re-running writes nothing). Attribution: System. Nothing here bills, schedules or emails.
-- One exact exception (AH only): QuickBooks payment 2573 (check 295051, $2,071.00) was split over four invoices and the CRM already
-- holds three pieces of it ($1,454.00) as rows of AH; the block first checks that those are exactly AH's three rows, then lets the fourth
-- piece ($617.00) through the payment-id, check-number and reference+date guards for those three rows only.
-- Proof: b13/migration.localproof.txt.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0003-P3-B13';
  v_llc text := 'LLC-0003';
  v_fac uuid := '7feffb08-9314-4cff-9ba5-c15422b500b2';
  v_res uuid := 'b41f92c2-1af2-43ad-9b8e-242a356bbaa7';
  v_note uuid := '1b39b490-a767-5bc0-b43c-c4d09eeab8e8';
  v_stay uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B13) | Golden Heritage Senior Care QB customer 1 (private pay)';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 3500.0, "s": "2024-11-01", "e": "2024-11-30", "rt": "monthly", "id": "8ac193cc-9b9d-5409-b926-52f4dd628956", "n": "Historical profile from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003, QB customer 1 (private pay)). Private Pay (Full Private Pay); monthly rate 3,500.00, 2024-11-01 to 2024-11-30. Ended; never billed by the CRM (fill-in B13)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "115098", "num": "115098-AH", "dt": "2024-10-18", "due": "2024-11-17", "ps": "2024-11-01", "pe": "2024-11-30", "tot": 3500.0, "paid": 3500.0, "wo": 0.0, "st": "paid", "qid": "896", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 115098 (id 896), billed to Private Pay (Full Private Pay), Golden Heritage Senior Care QuickBooks (fill-in B13). QuickBooks memo \"NOV\" (Shared Room, with level of care). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "115098-AH", "d": "Board & Care Services - Private Pay (Full Private Pay), Nov 2024", "ct": "room_and_board", "q": 1, "u": 3500.0, "a": 3500.0, "ps": "2024-11-01", "pe": "2024-11-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "928", "num": "115098-AH", "a": 812.0, "d": "2024-11-04", "m": "check", "ref": "0046", "n": "QuickBooks payment 928, method check 0046, deposited to checking."}, {"qb": "1300", "num": "115098-AH", "a": 2071.0, "d": "2024-11-13", "m": "check", "ref": "", "n": "QuickBooks payment 1300, method check, deposited to checking. QuickBooks memo: check number field in QuickBooks reads \"Missing Check #\"."}, {"qb": "2573", "num": "115098-AH", "a": 617.0, "d": "2025-09-10", "m": "check", "ref": "295051", "n": "QuickBooks payment 2573, method check 295051, deposited to checking (QuickBooks payment total $2,071.00; $617.00 applied to this invoice). The other three pieces of this check are already CRM payment rows with QuickBooks payment id 2573 (115080-AH $662.00, 115062-AH $352.22, 115122-AH $439.78)."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('3dd4882f95a745fa4fc32141251c3c0d')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id),
  -- and rows of OTHER people added by this same batch id (QB numbers are unique within one QuickBooks file).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg)
               and (a.import_batch_id is distinct from v_batch or a.resident_id=v_res))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted). A NULL, backwards or typo period_end counts as the
  -- period_start month; a NULL period_start uses the invoice date.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and coalesce(a.period_start,a.date)<=x.pe and coalesce((case when a.period_end is null or a.period_end<a.period_start or a.period_end>a.period_start+400 then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end),(date_trunc('month',a.date)+interval '1 month -1 day')::date)>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0003; a LLC-0003 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0003 payment or a payment of this person with the
  -- same check / reference number and date; and any payment of this person (any company, soft-deleted too, not this batch) with the
  -- same check number, or the same amount within 3 days (catches one keyed by hand with no QuickBooks id or reference).
  if (select count(*)||'|'||coalesce(sum(amount),0) from accounting_payment where qb_payment_id='2573' and llc_id=v_llc and import_batch_id is distinct from v_batch) is distinct from '3|1454.00'
     or exists (select 1 from accounting_payment where qb_payment_id='2573' and llc_id=v_llc and import_batch_id is distinct from v_batch and (resident_id is distinct from v_res or reference_number is distinct from '295051' or coalesce(is_soft_deleted,false)))
    then raise exception 'ABORT QuickBooks payment 2573: the CRM rows already holding its other pieces are not the expected 3 rows of this person ($1,454.00, check 295051)'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb and not (a.resident_id=v_res and a.qb_payment_id='2573' and a.reference_number='295051' and a.import_batch_id is distinct from v_batch)) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res) and a.import_batch_id is distinct from v_batch and not (a.resident_id=v_res and a.qb_payment_id='2573' and a.reference_number='295051' and a.import_batch_id is distinct from v_batch)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text) where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3)) and not (a.resident_id=v_res and a.qb_payment_id='2573' and a.reference_number='295051' and a.import_batch_id is distinct from v_batch)) then raise exception 'ABORT a payment of this person with the same check number, or the same amount within 3 days, exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay),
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
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'la',c.last_activity_at,'bd',c.balance_due::text,'st',c.status,
    'op',(select coalesce(sum(ai.balance),0) from accounting_invoice ai where ai.resident_id=c.resident_id and ai.payer_alias_id=c.payer_alias_id
           and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null)::text)),'[]'::jsonb)
    into v_cc from collection_case c where c.resident_id=v_res;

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - fill-in B13%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - fill-in B13 (imported 12/22/2026)

Fill-in B13 (Golden Heritage QuickBooks, home #13). Added the one QuickBooks invoice the CRM did not have: 115098, Private Pay (Full Private Pay) Nov 2024, $3,500.00, paid in full in QuickBooks by check 0046 ($812.00, 11/04/2024), a check with no number ($2,071.00, 11/13/2024) and $617.00 of check 295051 (09/10/2025). That check ($2,071.00) was split over four invoices in QuickBooks; the CRM already had the other three pieces ($662.00, $352.22, $439.78) on the Sep, Oct and Dec 2024 invoices.',v_llc,false,'app_manager');
  end if;
  -- The payment trigger payment_clears_collections_queue runs on every new payment row: on each NOT-closed collection case of
  -- this person with the same payer alias it sets last_activity_at = now() and balance_due = the open balance of that payer
  -- (sum of invoice.balance, status not paid/void). On live the stored balance_due of such a case is often not that sum (it
  -- carries only part of the open invoices), so the trigger rewrote it and the old block aborted. Put back exactly what the
  -- trigger wrote: last_activity_at, and balance_due ONLY when (a) it is unchanged in value, or (b) it now equals the trigger's
  -- recomputation, that open balance is the same before and after this block (the new invoices are all paid), the case is still
  -- in the status it had and is not closed. Any other change (a case closed, a real balance change, notes, efforts, worklist)
  -- is not touched and fails the checksum below.
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid
     and (c.balance_due is not distinct from (x->>'bd')::numeric
          or (c.status is not distinct from x->>'st' and coalesce(c.status,'')<>'closed' and c.payer_alias_id is not null
              and c.balance_due = greatest((x->>'op')::numeric,0)
              and (x->>'op')::numeric = (select coalesce(sum(ai.balance),0) from accounting_invoice ai where ai.resident_id=c.resident_id
                     and ai.payer_alias_id=c.payer_alias_id and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false
                     and ai.voided_at is null)))
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay),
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and coalesce(a.period_start,a.period_end)<=i.period_end and coalesce(a.period_end,a.period_start)>=i.period_start where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - fill-in B13%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 3500.0 or (v_out->>'pay_total')::numeric <> 3500.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 3500.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or jsonb_typeof(v_out->'new_stay') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 3500.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person AH committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person AH skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0003-P3-B13';
  v_llc text := 'LLC-0003';
  v_fac uuid := '7feffb08-9314-4cff-9ba5-c15422b500b2';
  v_res uuid := 'cad8b17c-1a3b-43a2-9b06-a7a8a36a2ea1';
  v_note uuid := '946b66a4-fe8c-5316-b137-2a904ed376b2';
  v_stay uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B13) | Golden Heritage Senior Care QB customer 222 (private pay) and 255 (CEPS, personal needs)';
  j_prof jsonb := '[{"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1071.34, "s": "2026-01-16", "e": "2026-05-31", "rt": "monthly", "id": "27c9f92e-f12a-55c0-bebc-3eb8cc491926", "n": "Historical profile from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003, QB customer 222 (private pay) and 255 (CEPS, personal needs)). Private Pay (Resident''s Portion); monthly rate 1,071.34, 2026-01-16 to 2026-05-31. Ended; never billed by the CRM (fill-in B13)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "11200524", "num": "11200524-SNL", "dt": "2026-03-25", "due": "2026-04-24", "ps": "2026-01-16", "pe": "2026-01-31", "tot": 671.04, "paid": 671.04, "wo": 0.0, "st": "paid", "qid": "4429", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200524 (id 4429), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (fill-in B13). QuickBooks line \"01/15-01/31/2026\", 16 days x $41.94; recorded as 01/16-01/31/2026 (16 days), MasterCare Recuperative billed through 01/15/2026. Paid in full in QuickBooks."}, {"lf": false, "leg": "11200525", "num": "11200525-SNL", "dt": "2026-01-20", "due": "2026-02-19", "ps": "2026-02-01", "pe": "2026-02-28", "tot": 1071.34, "paid": 1071.34, "wo": 0.0, "st": "paid", "qid": "4430", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200525 (id 4430), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (fill-in B13). Feb 2026 (billed on the 20th for the next month). Paid in full in QuickBooks."}, {"lf": false, "leg": "11200526", "num": "11200526-SNL", "dt": "2026-02-20", "due": "2026-03-22", "ps": "2026-03-01", "pe": "2026-03-31", "tot": 1071.34, "paid": 1071.34, "wo": 0.0, "st": "paid", "qid": "4431", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200526 (id 4431), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (fill-in B13). Mar 2026. Paid in full in QuickBooks."}, {"lf": false, "leg": "11200527", "num": "11200527-SNL", "dt": "2026-03-20", "due": "2026-04-04", "ps": "2026-04-01", "pe": "2026-04-30", "tot": 1071.34, "paid": 1071.34, "wo": 0.0, "st": "paid", "qid": "4432", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200527 (id 4432), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (fill-in B13). Apr 2026. Paid in full in QuickBooks."}, {"lf": false, "leg": "11200571", "num": "11200571-SNL", "dt": "2026-04-20", "due": "2026-05-05", "ps": "2026-05-01", "pe": "2026-05-31", "tot": 1071.34, "paid": 1071.34, "wo": 0.0, "st": "paid", "qid": "4544", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200571 (id 4544), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (fill-in B13). May 2026 (Jun 2026 onward is already in the CRM). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "11200524-SNL", "d": "Board & Care Services - Private Pay (Resident''s Portion), 01/16/2026-01/31/2026 (16 days x $41.94)", "ct": "room_and_board", "q": 1, "u": 671.04, "a": 671.04, "ps": "2026-01-16", "pe": "2026-01-31"}, {"num": "11200525-SNL", "d": "Board & Care Services - Private Pay (Resident''s Portion), Feb 2026", "ct": "room_and_board", "q": 1, "u": 1071.34, "a": 1071.34, "ps": "2026-02-01", "pe": "2026-02-28"}, {"num": "11200526-SNL", "d": "Board & Care Services - Private Pay (Resident''s Portion), Mar 2026", "ct": "room_and_board", "q": 1, "u": 1071.34, "a": 1071.34, "ps": "2026-03-01", "pe": "2026-03-31"}, {"num": "11200527-SNL", "d": "Board & Care Services - Private Pay (Resident''s Portion), Apr 2026", "ct": "room_and_board", "q": 1, "u": 1071.34, "a": 1071.34, "ps": "2026-04-01", "pe": "2026-04-30"}, {"num": "11200571-SNL", "d": "Board & Care Services - Private Pay (Resident''s Portion), May 2026", "ct": "room_and_board", "q": 1, "u": 1071.34, "a": 1071.34, "ps": "2026-05-01", "pe": "2026-05-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "4534", "num": "11200524-SNL", "a": 257.68, "d": "2026-04-20", "m": "check", "ref": "4832567", "n": "QuickBooks payment 4534, method check 4832567, deposited to checking (QuickBooks payment total $1,300.33; $257.68 applied to this invoice)."}, {"qb": "4546", "num": "11200524-SNL", "a": 213.36, "d": "2026-04-27", "m": "check", "ref": "4832660", "n": "QuickBooks payment 4546, method check 4832660, deposited to Cash & Cash Equivalents (QuickBooks payment total $1,300.33; $213.36 applied to this invoice). QuickBooks left $15.63 of this check unapplied (a credit on the customer); it is not imported."}, {"qb": "4545", "num": "11200524-SNL", "a": 200.0, "d": "2026-04-27", "m": "check", "ref": "4832704", "n": "QuickBooks payment 4545, method check 4832704, deposited to Cash & Cash Equivalents. QuickBooks memo: PNI CHECK."}, {"qb": "4309", "num": "11200525-SNL", "a": 200.0, "d": "2026-02-23", "m": "check", "ref": "4831423", "n": "QuickBooks payment 4309, method check 4831423, deposited to Cash & Cash Equivalents. QuickBooks memo: PNI CHECK."}, {"qb": "4492", "num": "11200525-SNL", "a": 228.99, "d": "2026-04-02", "m": "check", "ref": "4832297", "n": "QuickBooks payment 4492, method check 4832297, deposited to checking (QuickBooks payment total $1,971.37; $228.99 applied to this invoice)."}, {"qb": "4534", "num": "11200525-SNL", "a": 642.35, "d": "2026-04-20", "m": "check", "ref": "4832567", "n": "QuickBooks payment 4534, method check 4832567, deposited to checking (QuickBooks payment total $1,300.33; $642.35 applied to this invoice)."}, {"qb": "4492", "num": "11200526-SNL", "a": 1071.34, "d": "2026-04-02", "m": "check", "ref": "4832297", "n": "QuickBooks payment 4492, method check 4832297, deposited to checking (QuickBooks payment total $1,971.37; $1,071.34 applied to this invoice)."}, {"qb": "4534", "num": "11200527-SNL", "a": 400.3, "d": "2026-04-20", "m": "check", "ref": "4832567", "n": "QuickBooks payment 4534, method check 4832567, deposited to checking (QuickBooks payment total $1,300.33; $400.30 applied to this invoice)."}, {"qb": "4492", "num": "11200527-SNL", "a": 671.04, "d": "2026-04-02", "m": "check", "ref": "4832297", "n": "QuickBooks payment 4492, method check 4832297, deposited to checking (QuickBooks payment total $1,971.37; $671.04 applied to this invoice)."}, {"qb": "4546", "num": "11200571-SNL", "a": 1071.34, "d": "2026-04-27", "m": "check", "ref": "4832660", "n": "QuickBooks payment 4546, method check 4832660, deposited to Cash & Cash Equivalents (QuickBooks payment total $1,300.33; $1,071.34 applied to this invoice). QuickBooks left $15.63 of this check unapplied (a credit on the customer); it is not imported."}]'::jsonb;
  j_pni jsonb := '[{"k": "SNL QB invoice 11200467 damages", "t": "purchase", "a": 100.0, "d": "2026-02-16", "ds": "Damages: broken TV (service 01/31/2026) (QuickBooks invoice 11200467)", "src": "QuickBooks legacy", "ref": "11200467", "m": "other", "n": "QuickBooks invoice 11200467 (id 4280), Damages: broken TV (service 01/31/2026)."}, {"k": "SNL QB invoice 11200467 transportation", "t": "purchase", "a": 150.0, "d": "2026-02-16", "ds": "Transportation to set up a PCP (01/20/2026) (QuickBooks invoice 11200467)", "src": "QuickBooks legacy", "ref": "11200467", "m": "other", "n": "QuickBooks invoice 11200467 (id 4280), Transportation to set up a PCP (01/20/2026)."}, {"k": "SNL QB payment 4308", "t": "deposit", "a": 250.0, "d": "2026-02-23", "ds": "Payment of QuickBooks invoice 11200467 (damages and transportation)", "src": "QuickBooks legacy", "ref": "4831424", "m": "check", "n": "QuickBooks payment 4308, $250.00 applied to invoice 11200467 (damages and transportation)."}, {"k": "SNL QB payment 4649", "t": "deposit", "a": 100.0, "d": "2026-06-04", "ds": "Payment of QuickBooks invoice 11200621 (broken TV; the $200.00 TV charge is already a CRM PNI purchase)", "src": "QuickBooks legacy", "ref": "1420951", "m": "check", "n": "QuickBooks payment 4649, $100.00 applied to invoice 11200621 (broken TV; the $200.00 TV charge is already a CRM PNI purchase)."}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('e5603fae4b0d2e0c2c0025866e1896dc')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 1 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id),
  -- and rows of OTHER people added by this same batch id (QB numbers are unique within one QuickBooks file).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg)
               and (a.import_batch_id is distinct from v_batch or a.resident_id=v_res))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted). A NULL, backwards or typo period_end counts as the
  -- period_start month; a NULL period_start uses the invoice date.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and coalesce(a.period_start,a.date)<=x.pe and coalesce((case when a.period_end is null or a.period_end<a.period_start or a.period_end>a.period_start+400 then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end),(date_trunc('month',a.date)+interval '1 month -1 day')::date)>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0003; a LLC-0003 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0003 payment or a payment of this person with the
  -- same check / reference number and date; and any payment of this person (any company, soft-deleted too, not this batch) with the
  -- same check number, or the same amount within 3 days (catches one keyed by hand with no QuickBooks id or reference).
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res) and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text) where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3))) then raise exception 'ABORT a payment of this person with the same check number, or the same amount within 3 days, exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay),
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
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'la',c.last_activity_at,'bd',c.balance_due::text,'st',c.status,
    'op',(select coalesce(sum(ai.balance),0) from accounting_invoice ai where ai.resident_id=c.resident_id and ai.payer_alias_id=c.payer_alias_id
           and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null)::text)),'[]'::jsonb)
    into v_cc from collection_case c where c.resident_id=v_res;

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - fill-in B13%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - fill-in B13 (imported 12/22/2026)

Fill-in B13 (Golden Heritage QuickBooks, home #13). Added Private Pay (Resident''s Portion) from the end of the MasterCare Recuperative stay to May 2026: 01/16-01/31/2026 (16 days x $41.94) and Feb to May 2026 ($1,071.34 a month), 5 invoices, all paid in QuickBooks by checks of 02/23, 04/02, 04/20 and 04/27/2026. Personal needs: the damaged TV ($100.00) and transportation to set up a PCP ($150.00) billed on QuickBooks invoice 11200467 and paid by check 4831424, and a $100.00 check (1420951, 06/04/2026) toward the TV charge already in the CRM, are PNI rows. QuickBooks left $15.63 of the 04/27/2026 check unapplied; it is not imported. The CRM already had private pay from Jun 2026.',v_llc,false,'app_manager');
  end if;
  -- The payment trigger payment_clears_collections_queue runs on every new payment row: on each NOT-closed collection case of
  -- this person with the same payer alias it sets last_activity_at = now() and balance_due = the open balance of that payer
  -- (sum of invoice.balance, status not paid/void). On live the stored balance_due of such a case is often not that sum (it
  -- carries only part of the open invoices), so the trigger rewrote it and the old block aborted. Put back exactly what the
  -- trigger wrote: last_activity_at, and balance_due ONLY when (a) it is unchanged in value, or (b) it now equals the trigger's
  -- recomputation, that open balance is the same before and after this block (the new invoices are all paid), the case is still
  -- in the status it had and is not closed. Any other change (a case closed, a real balance change, notes, efforts, worklist)
  -- is not touched and fails the checksum below.
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid
     and (c.balance_due is not distinct from (x->>'bd')::numeric
          or (c.status is not distinct from x->>'st' and coalesce(c.status,'')<>'closed' and c.payer_alias_id is not null
              and c.balance_due = greatest((x->>'op')::numeric,0)
              and (x->>'op')::numeric = (select coalesce(sum(ai.balance),0) from accounting_invoice ai where ai.resident_id=c.resident_id
                     and ai.payer_alias_id=c.payer_alias_id and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false
                     and ai.voided_at is null)))
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay),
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and coalesce(a.period_start,a.period_end)<=i.period_end and coalesce(a.period_end,a.period_start)>=i.period_start where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - fill-in B13%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 4956.4 or (v_out->>'pay_total')::numeric <> 4956.4
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 4956.4 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 10
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or jsonb_typeof(v_out->'new_stay') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 4956.4 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 4 or (v_out->>'pni_deposits')::numeric <> 350.0 or (v_out->>'pni_purchases')::numeric <> 250.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"8b9b9573-03e5-488f-80c8-a750ce08d6f2": 5}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person SNL committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person SNL skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0003-P3-B13';
  v_llc text := 'LLC-0003';
  v_fac uuid := '7feffb08-9314-4cff-9ba5-c15422b500b2';
  v_res uuid := '7ce15f53-79f2-4bbb-9c77-41c8690c73c5';
  v_note uuid := '59694858-4b25-5ead-9ff0-342d8222ea14';
  v_stay uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B13) | Golden Heritage Senior Care QB customer 223 (MasterCare) and 224 (private pay)';
  j_prof jsonb := '[{"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 8592.8, "s": "2026-02-10", "e": "2026-03-31", "rt": "monthly", "id": "8f06d5b1-258d-5192-ab96-5e66d3063abc", "n": "Historical profile from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003, QB customer 223 (MasterCare) and 224 (private pay)). MasterCare Long-Term; monthly rate 8,592.80, 2026-02-10 to 2026-03-31. Ended; never billed by the CRM (fill-in B13)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 907.2, "s": "2026-02-01", "e": "2026-05-31", "rt": "monthly", "id": "658ec636-a620-5241-9cd4-313e655338fa", "n": "Historical profile from QuickBooks legacy import (Golden Heritage Senior Care, CRM LLC-0003, QB customer 223 (MasterCare) and 224 (private pay)). Private Pay (Resident''s Portion); monthly rate 907.20, 2026-02-01 to 2026-05-31. Ended; never billed by the CRM (fill-in B13)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "11200549", "num": "11200549-VP", "dt": "2026-03-31", "due": "2026-05-15", "ps": "2026-02-10", "pe": "2026-03-31", "tot": 14423.63, "paid": 14423.63, "wo": 0.0, "st": "paid", "qid": "4486", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200549 (id 4486), billed to MasterCare Long-Term, Golden Heritage Senior Care QuickBooks (fill-in B13). Two QuickBooks lines: 02/10-02/28/2026 $5,830.83 and March 2026 $8,592.80. Paid in full in QuickBooks."}, {"lf": false, "leg": "11200552", "num": "11200552-VP", "dt": "2026-02-01", "due": "2026-04-02", "ps": "2026-02-01", "pe": "2026-02-28", "tot": 907.2, "paid": 907.2, "wo": 0.0, "st": "paid", "qid": "4496", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200552 (id 4496), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (fill-in B13). Feb 2026. Paid in full in QuickBooks."}, {"lf": false, "leg": "11200553", "num": "11200553-VP", "dt": "2026-02-20", "due": "2026-04-21", "ps": "2026-03-01", "pe": "2026-03-31", "tot": 907.2, "paid": 907.2, "wo": 0.0, "st": "paid", "qid": "4497", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200553 (id 4497), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (fill-in B13). Mar 2026. Paid in full in QuickBooks."}, {"lf": false, "leg": "11200554", "num": "11200554-VP", "dt": "2026-03-20", "due": "2026-05-19", "ps": "2026-04-01", "pe": "2026-04-30", "tot": 907.2, "paid": 907.2, "wo": 0.0, "st": "paid", "qid": "4498", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200554 (id 4498), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (fill-in B13). Apr 2026. Paid in full in QuickBooks."}, {"lf": false, "leg": "11200587", "num": "11200587-VP", "dt": "2026-04-20", "due": "2026-05-05", "ps": "2026-05-01", "pe": "2026-05-31", "tot": 907.2, "paid": 907.2, "wo": 0.0, "st": "paid", "qid": "4577", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200587 (id 4577), billed to Private Pay (Resident''s Portion), Golden Heritage Senior Care QuickBooks (fill-in B13). May 2026 (Jun 2026 onward is already in the CRM). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "11200549-VP", "d": "Board & Care Services - MasterCare Long-Term, 02/10/2026-02/28/2026", "ct": "room_and_board", "q": 1, "u": 5830.83, "a": 5830.83, "ps": "2026-02-10", "pe": "2026-03-31"}, {"num": "11200549-VP", "d": "Board & Care Services - MasterCare Long-Term, Mar 2026", "ct": "room_and_board", "q": 1, "u": 8592.8, "a": 8592.8, "ps": "2026-02-10", "pe": "2026-03-31"}, {"num": "11200552-VP", "d": "Board & Care Services - Private Pay (Resident''s Portion), Feb 2026", "ct": "room_and_board", "q": 1, "u": 907.2, "a": 907.2, "ps": "2026-02-01", "pe": "2026-02-28"}, {"num": "11200553-VP", "d": "Board & Care Services - Private Pay (Resident''s Portion), Mar 2026", "ct": "room_and_board", "q": 1, "u": 907.2, "a": 907.2, "ps": "2026-03-01", "pe": "2026-03-31"}, {"num": "11200554-VP", "d": "Board & Care Services - Private Pay (Resident''s Portion), Apr 2026", "ct": "room_and_board", "q": 1, "u": 907.2, "a": 907.2, "ps": "2026-04-01", "pe": "2026-04-30"}, {"num": "11200587-VP", "d": "Board & Care Services - Private Pay (Resident''s Portion), May 2026", "ct": "room_and_board", "q": 1, "u": 907.2, "a": 907.2, "ps": "2026-05-01", "pe": "2026-05-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "4571", "num": "11200549-VP", "a": 5830.83, "d": "2026-04-26", "m": "ach", "ref": "015WVBWEDRYUZ60", "n": "QuickBooks payment 4571, method ACH 015WVBWEDRYUZ60, deposited to Cash & Cash Equivalents. QuickBooks memo: Bill.com 015WVBWEDRYUZ60, paid into account 7959."}, {"qb": "4610", "num": "11200549-VP", "a": 8592.8, "d": "2026-05-19", "m": "ach", "ref": "016MKADJG106TWQ", "n": "QuickBooks payment 4610, method ACH 016MKADJG106TWQ, deposited to Cash & Cash Equivalents. QuickBooks memo: Bill.com 016MKADJG106TWQ."}, {"qb": "4499", "num": "11200552-VP", "a": 907.2, "d": "2026-04-03", "m": "credit_card", "ref": "", "n": "QuickBooks payment 4499, method credit card, taken through QuickBooks Payments (clearing account, then the Intuit deposit). QuickBooks memo: Intuit deposit 4502 ($2,721.60, 04/05/2026)."}, {"qb": "4500", "num": "11200553-VP", "a": 907.2, "d": "2026-04-03", "m": "credit_card", "ref": "", "n": "QuickBooks payment 4500, method credit card, taken through QuickBooks Payments (clearing account, then the Intuit deposit). QuickBooks memo: Intuit deposit 4502."}, {"qb": "4501", "num": "11200554-VP", "a": 907.2, "d": "2026-04-03", "m": "credit_card", "ref": "", "n": "QuickBooks payment 4501, method credit card, taken through QuickBooks Payments (clearing account, then the Intuit deposit). QuickBooks memo: Intuit deposit 4502."}, {"qb": "4579", "num": "11200587-VP", "a": 907.2, "d": "2026-05-05", "m": "credit_card", "ref": "", "n": "QuickBooks payment 4579, method QuickBooks Payments (credit card), taken through QuickBooks Payments (clearing account, then the Intuit deposit). QuickBooks memo: Intuit deposit 4580."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('0f40bda44221631e367b01708ae33627')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22, exact number + resident id),
  -- and rows of OTHER people added by this same batch id (QB numbers are unique within one QuickBooks file).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg)
               and (a.import_batch_id is distinct from v_batch or a.resident_id=v_res))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted). A NULL, backwards or typo period_end counts as the
  -- period_start month; a NULL period_start uses the invoice date.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and coalesce(a.period_start,a.date)<=x.pe and coalesce((case when a.period_end is null or a.period_end<a.period_start or a.period_end>a.period_start+400 then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end),(date_trunc('month',a.date)+interval '1 month -1 day')::date)>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0003; a LLC-0003 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0003 payment or a payment of this person with the
  -- same check / reference number and date; and any payment of this person (any company, soft-deleted too, not this batch) with the
  -- same check number, or the same amount within 3 days (catches one keyed by hand with no QuickBooks id or reference).
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res) and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text) where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3))) then raise exception 'ABORT a payment of this person with the same check number, or the same amount within 3 days, exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay),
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
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'la',c.last_activity_at,'bd',c.balance_due::text,'st',c.status,
    'op',(select coalesce(sum(ai.balance),0) from accounting_invoice ai where ai.resident_id=c.resident_id and ai.payer_alias_id=c.payer_alias_id
           and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false and ai.voided_at is null)::text)),'[]'::jsonb)
    into v_cc from collection_case c where c.resident_id=v_res;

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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - fill-in B13%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - fill-in B13 (imported 12/22/2026)

Fill-in B13 (Golden Heritage QuickBooks). Added MasterCare Long-Term 02/10/2026 to 03/31/2026 (one QuickBooks invoice, $14,423.63: 02/10-02/28 $5,830.83 and March $8,592.80, paid by two Bill.com ACH payments of 04/26 and 05/19/2026) and Private Pay (Resident''s Portion) Feb to May 2026 (4 invoices, $907.20 each, paid by card through QuickBooks Payments). The CRM already had MasterCare from Apr 2026 and private pay from Jun 2026. Home: #13, as on every CRM invoice of hers before Jun 2026 (her stay row says #17; see REPORT.md).',v_llc,false,'app_manager');
  end if;
  -- The payment trigger payment_clears_collections_queue runs on every new payment row: on each NOT-closed collection case of
  -- this person with the same payer alias it sets last_activity_at = now() and balance_due = the open balance of that payer
  -- (sum of invoice.balance, status not paid/void). On live the stored balance_due of such a case is often not that sum (it
  -- carries only part of the open invoices), so the trigger rewrote it and the old block aborted. Put back exactly what the
  -- trigger wrote: last_activity_at, and balance_due ONLY when (a) it is unchanged in value, or (b) it now equals the trigger's
  -- recomputation, that open balance is the same before and after this block (the new invoices are all paid), the case is still
  -- in the status it had and is not closed. Any other change (a case closed, a real balance change, notes, efforts, worklist)
  -- is not touched and fails the checksum below.
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid
     and (c.balance_due is not distinct from (x->>'bd')::numeric
          or (c.status is not distinct from x->>'st' and coalesce(c.status,'')<>'closed' and c.payer_alias_id is not null
              and c.balance_due = greatest((x->>'op')::numeric,0)
              and (x->>'op')::numeric = (select coalesce(sum(ai.balance),0) from accounting_invoice ai where ai.resident_id=c.resident_id
                     and ai.payer_alias_id=c.payer_alias_id and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false
                     and ai.voided_at is null)))
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
  v_ck1 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay),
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and coalesce(a.period_start,a.period_end)<=i.period_end and coalesce(a.period_end,a.period_start)>=i.period_start where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Heritage Senior Care (LLC-0003) - fill-in B13%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 5 or (v_out->>'inv_total')::numeric <> 18052.43 or (v_out->>'pay_total')::numeric <> 18052.43
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 18052.43 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or jsonb_typeof(v_out->'new_stay') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 18052.43 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 1, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person VP committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person VP skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
