-- QuickBooks legacy import, Loving Legacy (CRM LLC-0009). Batch QB-LEGACY-2026-12-LLC0009-P3-B04. Migration version stamp: 20261218074500 (the committer picks it).
-- People who ALREADY exist in the CRM (resident of another company, or of this company for a later period). No resident is created
-- and no existing row is changed: each block checks the existing resident by fixed id AND name fingerprint (md5 of the lower-case
-- name; no name is written here), then adds a billing-only stay (not current; no assignment, bed or occupancy), ended historical
-- billing profiles (never billed, recurring off), one internal note, and this company's QuickBooks invoices and payments (llc_id LLC-0009):
--   person DB: 10 invoices $66,552.37 (10 lines), 10 payment rows $66,552.37, 2 ended profiles, billing-only stay 2025-07-16 to 2026-04-30, open balance $0.00.
--   person IRO: 7 invoices $18,243.00 (7 lines), 7 payment rows $18,243.00, 1 ended profiles, billing-only stay 2025-10-07 to 2026-01-04, open balance $0.00.
--   person JMI: 10 invoices $33,970.00 (10 lines), 10 payment rows $33,970.00, 3 ended profiles, billing-only stay 2025-08-07 to 2026-01-31, open balance $0.00.
--   person TCH: 4 invoices $19,836.62 (5 lines), 4 payment rows $19,836.62, 2 ended profiles, billing-only stay 2025-05-27 to 2025-09-30, open balance $0.00.
-- Held / not imported (see REPORT.md): one questionable MasterCare invoice and its payment; MasterCare months the CRM already shows
-- paid under another company; the charity account; voided invoices; a QuickBooks transfer-clearing invoice.
-- Guards (each block is all-or-nothing): invoice number / bare QB number / legacy number in ANY LLC and ANY status, commas and spaces
-- ignored (the only exception: three named rows of other companies' QuickBooks files that reuse 11200366 and 227, each of another
-- resident); a CRM invoice of the same person, same payer TYPE (MasterCare / private pay) and an overlapping period (any company,
-- not void); an existing QuickBooks payment id (LLC-0009) or a payment of this person with the same reference number and date; any
-- post-check mismatch; and a checksum of every row the person already has (resident, stays, profiles, invoices, lines, payments,
-- PNI, notes, collection cases and efforts, assignments, bed-lease obligations) taken before and after the block, which must match.
-- The payment trigger refreshes last_activity_at / balance_due on an open MasterCare collection case of the same person; the block
-- puts the old values back. A failed block rolls back with a WARNING (never fails the deploy; re-running writes nothing).
-- Attribution: System. Nothing here bills, schedules or emails. Proof: local Postgres 16 (b04/migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0009-P3-B04';
  v_llc text := 'LLC-0009';
  v_fac uuid := '85be44d7-d53c-4e15-a4a8-ebd0b3d7dc61';
  v_allow uuid[] := array['968acc58-2710-4c84-b12c-21a34f7bbfc0','d32f2cb0-0cd6-482a-b79a-099ae2927611','fe41d9ab-9fcf-4c4e-8d33-d7efc50c89d8']::uuid[];
  v_res uuid := 'db276fec-d803-4264-8f3e-d331629cf6f5';
  v_stay uuid := 'b9b96d6f-05b2-5093-a8f0-50f842a411e1';
  v_note uuid := 'bd12aa0e-8054-55a4-8802-c7dadf878c03';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-17 | Loving Legacy QB customers 25 and 81';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2025-07-16", "e": "2025-10-14", "rt": "daily", "id": "7d55094c-70af-5380-8823-7149ef2aeafe", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, QB customers 25 and 81). MasterCare Recuperative; daily rate 202.70, 2025-07-16 to 2025-10-14. Never billed by the CRM."}, {"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 8800.0, "s": "2025-11-17", "e": "2026-04-30", "rt": "monthly", "id": "31206e44-efeb-5552-a8be-7c8fa629b992", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, QB customers 25 and 81). MasterCare Long-Term; monthly rate 8,800.00, 2025-11-17 to 2026-04-30. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "9221022", "num": "9221022-DB", "dt": "2025-07-17", "due": "2025-09-15", "ps": "2025-07-16", "pe": "2025-07-31", "tot": 3243.2, "paid": 3243.2, "wo": 0, "st": "paid", "qid": "259", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 9221022 (id 259), billed to MasterCare Recuperative, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,022)."}, {"lf": false, "leg": "9221054", "num": "9221054-DB", "dt": "2025-08-22", "due": "2025-10-21", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 6283.7, "paid": 6283.7, "wo": 0, "st": "paid", "qid": "319", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 9221054 (id 319), billed to MasterCare Recuperative, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,054)."}, {"lf": false, "leg": "9221076", "num": "9221076-DB", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 6081.0, "paid": 6081.0, "wo": 0, "st": "paid", "qid": "397", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 9221076 (id 397), billed to MasterCare Recuperative, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,076)."}, {"lf": false, "leg": "9221084", "num": "9221084-DB", "dt": "2025-10-16", "due": "2025-12-15", "ps": "2025-10-01", "pe": "2025-10-14", "tot": 2837.8, "paid": 2837.8, "wo": 0, "st": "paid", "qid": "449", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 9221084 (id 449), billed to MasterCare Recuperative, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,084)."}, {"lf": false, "leg": "11200332", "num": "11200332-DB", "dt": "2025-11-30", "due": "2026-01-14", "ps": "2025-11-17", "pe": "2025-11-30", "tot": 4106.67, "paid": 4106.67, "wo": 0, "st": "paid", "qid": "833", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200332 (id 833), billed to MasterCare Long-Term, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,332)."}, {"lf": false, "leg": "11200344", "num": "11200344-DB", "dt": "2025-12-31", "due": "2026-02-14", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 8800.0, "paid": 8800.0, "wo": 0, "st": "paid", "qid": "854", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200344 (id 854), billed to MasterCare Long-Term, Loving Legacy QuickBooks. Month inferred from the invoice date (no memo). Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,344)."}, {"lf": false, "leg": "11200366", "num": "11200366-DB", "dt": "2026-01-31", "due": "2026-03-17", "ps": "2026-01-01", "pe": "2026-01-31", "tot": 8800.0, "paid": 8800.0, "wo": 0, "st": "paid", "qid": "926", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200366 (id 926), billed to MasterCare Long-Term, Loving Legacy QuickBooks. Month inferred from the invoice date (no memo). Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,366)."}, {"lf": false, "leg": "11200383", "num": "11200383-DB", "dt": "2026-02-28", "due": "2026-04-14", "ps": "2026-02-01", "pe": "2026-02-28", "tot": 8800.0, "paid": 8800.0, "wo": 0, "st": "paid", "qid": "982", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200383 (id 982), billed to MasterCare Long-Term, Loving Legacy QuickBooks. Month inferred from the invoice date (no memo). Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,383)."}, {"lf": false, "leg": "11200399", "num": "11200399-DB", "dt": "2026-03-31", "due": "2026-05-15", "ps": "2026-03-01", "pe": "2026-03-31", "tot": 8800.0, "paid": 8800.0, "wo": 0, "st": "paid", "qid": "1036", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200399 (id 1036), billed to MasterCare Long-Term, Loving Legacy QuickBooks. Month inferred from the invoice date (no memo). Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,399)."}, {"lf": false, "leg": "227", "num": "227-DB", "dt": "2026-04-30", "due": "2026-06-14", "ps": "2026-04-01", "pe": "2026-04-30", "tot": 8800.0, "paid": 8800.0, "wo": 0, "st": "paid", "qid": "1076", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 227 (id 1076), billed to MasterCare Long-Term, Loving Legacy QuickBooks. Month inferred from the invoice date (no memo). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "9221022-DB", "d": "Board & Care Services - MasterCare Recuperative 07/16-07/31/2025 (16 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3243.2, "a": 3243.2, "ps": "2025-07-16", "pe": "2025-07-31"}, {"num": "9221054-DB", "d": "Board & Care Services - MasterCare Recuperative 08/01-08/31/2025 (31 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 6283.7, "a": 6283.7, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "9221076-DB", "d": "Board & Care Services - MasterCare Recuperative 09/01-09/30/2025 (30 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 6081.0, "a": 6081.0, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "9221084-DB", "d": "Board & Care Services - MasterCare Recuperative final 10/01-10/14/2025 (14 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 2837.8, "a": 2837.8, "ps": "2025-10-01", "pe": "2025-10-14"}, {"num": "11200332-DB", "d": "Board & Care Services - MasterCare Long-Term prorated 11/17-11/30/2025 (14 days)", "ct": "room_and_board", "q": 1, "u": 4106.67, "a": 4106.67, "ps": "2025-11-17", "pe": "2025-11-30"}, {"num": "11200344-DB", "d": "Board & Care Services - MasterCare Long-Term, Dec 2025", "ct": "room_and_board", "q": 1, "u": 8800.0, "a": 8800.0, "ps": "2025-12-01", "pe": "2025-12-31"}, {"num": "11200366-DB", "d": "Board & Care Services - MasterCare Long-Term, Jan 2026", "ct": "room_and_board", "q": 1, "u": 8800.0, "a": 8800.0, "ps": "2026-01-01", "pe": "2026-01-31"}, {"num": "11200383-DB", "d": "Board & Care Services - MasterCare Long-Term, Feb 2026", "ct": "room_and_board", "q": 1, "u": 8800.0, "a": 8800.0, "ps": "2026-02-01", "pe": "2026-02-28"}, {"num": "11200399-DB", "d": "Board & Care Services - MasterCare Long-Term, Mar 2026", "ct": "room_and_board", "q": 1, "u": 8800.0, "a": 8800.0, "ps": "2026-03-01", "pe": "2026-03-31"}, {"num": "227-DB", "d": "Board & Care Services - MasterCare Long-Term, Apr 2026", "ct": "room_and_board", "q": 1, "u": 8800.0, "a": 8800.0, "ps": "2026-04-01", "pe": "2026-04-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "883", "num": "9221022-DB", "a": 3243.2, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into acct. 4996\""}, {"qb": "884", "num": "9221054-DB", "a": 6283.7, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into acct. 4996\""}, {"qb": "885", "num": "9221076-DB", "a": 6081.0, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into acct. 4996\""}, {"qb": "886", "num": "9221084-DB", "a": 2837.8, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into acct. 4996\""}, {"qb": "990", "num": "11200332-DB", "a": 4106.67, "d": "2026-02-26", "m": "ach", "ref": "026TEPMZH1TV5L5", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into 7959\": the MasterCare Bill.com deposit is in the CRM bank feed of Golden Heritage Senior Care (LLC-0003) x7959 on 02/26/2026"}, {"qb": "1002", "num": "11200344-DB", "a": 8800.0, "d": "2026-02-26", "m": "ach", "ref": "026LHFHRE1TV5LK", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into 7959\": the MasterCare Bill.com deposit is in the CRM bank feed of Golden Heritage Senior Care (LLC-0003) x7959 on 02/26/2026"}, {"qb": "1003", "num": "11200366-DB", "a": 8800.0, "d": "2026-02-26", "m": "ach", "ref": "026CXRNYZ1TV5LJ", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into 7959\": the MasterCare Bill.com deposit is in the CRM bank feed of Golden Heritage Senior Care (LLC-0003) x7959 on 02/26/2026"}, {"qb": "1141", "num": "11200383-DB", "a": 8800.0, "d": "2026-06-01", "m": "ach", "ref": "016DBFMZX10T79R", "n": "deposited to Loving Legacy bank x4996 (MasterCare Bill.com)"}, {"qb": "1142", "num": "11200399-DB", "a": 8800.0, "d": "2026-06-01", "m": "ach", "ref": "016KMRFZI10T79S", "n": "deposited to Loving Legacy bank x4996 (MasterCare Bill.com)"}, {"qb": "1143", "num": "227-DB", "a": 8800.0, "d": "2026-06-01", "m": "ach", "ref": "016TWUMTD10T79T", "n": "deposited to Loving Legacy bank x4996 (MasterCare Bill.com)"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('8a2df83b982305e6175abac6c5c546c3')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875','70391de7-21d5-4c81-b4b4-7f87b6a7b02b')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void; commas and spaces ignored): the suffixed CRM number, the bare QB number
  -- (also as the prefix of a suffixed number) or either as legacy_qb_invoice_number. Only exception: the listed existing rows of
  -- OTHER QuickBooks files that reuse the same number, and only while each belongs to another resident in another company.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(replace(a.number,',',''),' ','') in (x.num, x.leg)
                    or split_part(replace(replace(a.number,',',''),' ',''),'-',1) = x.leg
                    or replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ','') in (x.leg, x.num))
               and not (a.id = any(v_allow) and a.resident_id is distinct from v_res and a.llc_id is distinct from v_llc)) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, this payer, an overlapping period (any company, not void)
  -- payer TYPE = family: MasterCare (Recuperative or Long-Term) / private pay (Full or Resident's Portion) / anything else by canonical
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch
               and (case when pa.canonical like 'mastercare%' then 'mastercare' when pa.canonical like 'private_pay%' then 'private' else pa.canonical end)
                 = (select case when p2.canonical like 'mastercare%' then 'mastercare' when p2.canonical like 'private_pay%' then 'private' else p2.canonical end from payer_alias p2 where p2.id=x.pa))
    then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.ref, x.d from jsonb_to_recordset(j_pay) x(ref text, d date) where coalesce(x.ref,'')<>'') x
             where a.resident_id=v_res and a.reference_number=x.ref and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference number and date is already recorded for this person'; end if;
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
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;

  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2025-07-16', '2026-04-30', 'other', v_fac, v_llc, 'in_house', false, 'Created 2026-12-17 from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, Loving Legacy Senior Care II, home #11, home from the QuickBooks notes). Billing-only stay: QuickBooks of Loving Legacy billed and was paid for 2025-07-16 to 2026-04-30. Dates come from the billing span, not a confirmed move-in or move-out. No assignment, bed or occupancy.');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009)%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009) (imported 12/17/2026)

QB customers 25 (MasterCare Recuperative) and 81 (MasterCare). QB notes: home 11, move-in 07/16/2025, MasterCare from 11/17/2025. Recuperative 07/16-10/14/2025 at $202.70/day, Long-Term 11/17/2025-04/30/2026 at $8,800.00/month. The CRM already holds May 2026 (250-DB, paid 08/07/2026) and 06/01-06/04/2026 under this company; nothing here overlaps. Recuperative payments 01/16/2026 were booked by QuickBooks to "Cash & Cash Equivalents" (memo "Paid into acct. 4996"); the 02/26/2026 MasterCare payments ($4,106.67, $8,800.00, $8,800.00) went into the Golden Heritage (LLC-0003) account x7959 (QB memo "Paid into 7959"). Not imported: voided $0 invoices 11200312, 11200313, 11200328; the charity accounts (QB customers 82 and 19: invoices 11200365, 11200381, 11200397 $500 each, credit memo 206 $1,500, a $0 payment and a $0 invoice), per leadership decision.',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value, possibly at another scale): put both back; a balance that really changed is
  -- not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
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
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009)%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 10 or (v_out->>'inv_total')::numeric <> 66552.37 or (v_out->>'pay_total')::numeric <> 66552.37
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 66552.37 or (v_out->>'line_count')::int <> 10 or (v_out->>'pay_count')::int <> 10
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->'stay'->>'current')::boolean or not (v_out->>'current_stays_unchanged')::boolean
     or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 4, "70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 6}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person DB committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person DB skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0009-P3-B04';
  v_llc text := 'LLC-0009';
  v_fac uuid := 'a07a6cff-9439-43a0-a963-086afda53c75';
  v_allow uuid[] := array[]::uuid[];
  v_res uuid := '9f1d5729-ecab-4ff2-95e8-ae5600a4e839';
  v_stay uuid := 'fd1c7942-c2c9-56f8-8fa9-2c1cf2807aac';
  v_note uuid := '04070062-af11-5342-a41c-35222272c738';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-17 | Loving Legacy QB customers 48 and 86';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2025-10-07", "e": "2026-01-04", "rt": "daily", "id": "c6b3076a-7633-5a79-8ce9-7975399fe028", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, QB customers 48 and 86). MasterCare Recuperative; daily rate 202.70, 2025-10-07 to 2026-01-04. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "9221086", "num": "9221086-IRO", "dt": "2025-10-16", "due": "2025-12-15", "ps": "2025-10-07", "pe": "2025-10-15", "tot": 1824.3, "paid": 1824.3, "wo": 0, "st": "paid", "qid": "451", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 9221086 (id 451), billed to MasterCare Recuperative, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,086)."}, {"lf": false, "leg": "11200308", "num": "11200308-IRO", "dt": "2025-10-31", "due": "2025-12-30", "ps": "2025-10-16", "pe": "2025-10-31", "tot": 3243.2, "paid": 3243.2, "wo": 0, "st": "paid", "qid": "734", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 11200308 (id 734), billed to MasterCare Recuperative, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,308)."}, {"lf": false, "leg": "11200314", "num": "11200314-IRO", "dt": "2025-11-15", "due": "2026-01-14", "ps": "2025-11-01", "pe": "2025-11-15", "tot": 3040.5, "paid": 3040.5, "wo": 0, "st": "paid", "qid": "796", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 11200314 (id 796), billed to MasterCare Recuperative, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,314)."}, {"lf": false, "leg": "11200329", "num": "11200329-IRO", "dt": "2025-12-01", "due": "2026-01-15", "ps": "2025-11-16", "pe": "2025-11-30", "tot": 3040.5, "paid": 3040.5, "wo": 0, "st": "paid", "qid": "823", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 11200329 (id 823), billed to MasterCare Recuperative, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,329)."}, {"lf": false, "leg": "11200330", "num": "11200330-IRO", "dt": "2025-12-16", "due": "2026-01-30", "ps": "2025-12-01", "pe": "2025-12-15", "tot": 3040.5, "paid": 3040.5, "wo": 0, "st": "paid", "qid": "830", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 11200330 (id 830), billed to MasterCare Recuperative, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,330)."}, {"lf": false, "leg": "11200346", "num": "11200346-IRO", "dt": "2025-12-31", "due": "2026-02-14", "ps": "2025-12-16", "pe": "2025-12-31", "tot": 3243.2, "paid": 3243.2, "wo": 0, "st": "paid", "qid": "860", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 11200346 (id 860), billed to MasterCare Recuperative, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,346)."}, {"lf": false, "leg": "11200350", "num": "11200350-IRO", "dt": "2026-01-15", "due": "2026-03-01", "ps": "2026-01-01", "pe": "2026-01-04", "tot": 810.8, "paid": 810.8, "wo": 0, "st": "paid", "qid": "871", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 11200350 (id 871), billed to MasterCare Recuperative, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,350)."}]'::jsonb;
  j_line jsonb := '[{"num": "9221086-IRO", "d": "Board & Care Services - MasterCare Recuperative 10/07-10/15/2025 (9 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 1824.3, "a": 1824.3, "ps": "2025-10-07", "pe": "2025-10-15"}, {"num": "11200308-IRO", "d": "Board & Care Services - MasterCare Recuperative 10/16-10/31/2025 (16 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3243.2, "a": 3243.2, "ps": "2025-10-16", "pe": "2025-10-31"}, {"num": "11200314-IRO", "d": "Board & Care Services - MasterCare Recuperative 11/01-11/15/2025 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-11-01", "pe": "2025-11-15"}, {"num": "11200329-IRO", "d": "Board & Care Services - MasterCare Recuperative 11/16-11/30/2025 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-11-16", "pe": "2025-11-30"}, {"num": "11200330-IRO", "d": "Board & Care Services - MasterCare Recuperative 12/01-12/15/2025 (15 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-12-01", "pe": "2025-12-15"}, {"num": "11200346-IRO", "d": "Board & Care Services - MasterCare Recuperative 12/16-12/31/2025 (16 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 3243.2, "a": 3243.2, "ps": "2025-12-16", "pe": "2025-12-31"}, {"num": "11200350-IRO", "d": "Board & Care Services - MasterCare Recuperative final 01/01-01/04/2026 (4 days x $202.70)", "ct": "room_and_board", "q": 1, "u": 810.8, "a": 810.8, "ps": "2026-01-01", "pe": "2026-01-04"}]'::jsonb;
  j_pay jsonb := '[{"qb": "887", "num": "9221086-IRO", "a": 1824.3, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into acct. 4996\""}, {"qb": "888", "num": "11200308-IRO", "a": 3243.2, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into acct. 4996\""}, {"qb": "889", "num": "11200314-IRO", "a": 3040.5, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into acct. 4996\""}, {"qb": "890", "num": "11200329-IRO", "a": 3040.5, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into acct. 4996\""}, {"qb": "985", "num": "11200330-IRO", "a": 3040.5, "d": "2026-02-26", "m": "ach", "ref": "026KZVIBT1TV5L2", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into 7959\": the MasterCare Bill.com deposit is in the CRM bank feed of Golden Heritage Senior Care (LLC-0003) x7959 on 02/26/2026"}, {"qb": "1005", "num": "11200346-IRO", "a": 3243.2, "d": "2026-02-26", "m": "ach", "ref": "026OKJHKX1TV5LF", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into 7959\": the MasterCare Bill.com deposit is in the CRM bank feed of Golden Heritage Senior Care (LLC-0003) x7959 on 02/26/2026; part of QB payment $6,243.20 ($2,189.20 unapplied in QuickBooks)"}, {"qb": "1005", "num": "11200350-IRO", "a": 810.8, "d": "2026-02-26", "m": "ach", "ref": "026OKJHKX1TV5LF", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into 7959\": the MasterCare Bill.com deposit is in the CRM bank feed of Golden Heritage Senior Care (LLC-0003) x7959 on 02/26/2026; part of QB payment $6,243.20 ($2,189.20 unapplied in QuickBooks)"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('d547179d0d53b781548044ee2606cf28')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void; commas and spaces ignored): the suffixed CRM number, the bare QB number
  -- (also as the prefix of a suffixed number) or either as legacy_qb_invoice_number. Only exception: the listed existing rows of
  -- OTHER QuickBooks files that reuse the same number, and only while each belongs to another resident in another company.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(replace(a.number,',',''),' ','') in (x.num, x.leg)
                    or split_part(replace(replace(a.number,',',''),' ',''),'-',1) = x.leg
                    or replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ','') in (x.leg, x.num))
               and not (a.id = any(v_allow) and a.resident_id is distinct from v_res and a.llc_id is distinct from v_llc)) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, this payer, an overlapping period (any company, not void)
  -- payer TYPE = family: MasterCare (Recuperative or Long-Term) / private pay (Full or Resident's Portion) / anything else by canonical
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch
               and (case when pa.canonical like 'mastercare%' then 'mastercare' when pa.canonical like 'private_pay%' then 'private' else pa.canonical end)
                 = (select case when p2.canonical like 'mastercare%' then 'mastercare' when p2.canonical like 'private_pay%' then 'private' else p2.canonical end from payer_alias p2 where p2.id=x.pa))
    then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.ref, x.d from jsonb_to_recordset(j_pay) x(ref text, d date) where coalesce(x.ref,'')<>'') x
             where a.resident_id=v_res and a.reference_number=x.ref and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference number and date is already recorded for this person'; end if;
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
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;

  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2025-10-07', '2026-01-04', 'other', v_fac, v_llc, 'in_house', false, 'Created 2026-12-17 from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, Loving Legacy Senior Care, home #30, home from the QuickBooks notes). Billing-only stay: QuickBooks of Loving Legacy billed and was paid for 2025-10-07 to 2026-01-04. Dates come from the billing span, not a confirmed move-in or move-out. No assignment, bed or occupancy.');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009)%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009) (imported 12/17/2026)

QB customers 48 (MasterCare Recuperative) and 86 (MasterCare, deleted in QuickBooks). QB notes: home 30, admitted 10/07/2025, "client moved out 1/4/26", MasterCare rate $7,600.00, "only bill till the 25th". Recuperative 10/07/2025-01/04/2026 at $202.70/day is imported. QB payment 1005 (02/26/2026, $6,243.20) paid 11200346 ($3,243.20) and 11200350 ($810.80); $2,189.20 of it stayed unapplied in QuickBooks and is not imported. Held: QB invoice 11200385 ($1,470.97, dated 02/26/2026, no service period) and its payment 1007. Not imported: QB invoices 11200382, 11200398 and 226 (MasterCare Feb, Mar, Apr 2026, $7,600.00 each, paid 06/01/2026) because the CRM already shows those months paid under LLC-0010 (210-IR, 243-IR, 281-IR). The 02/26/2026 payments went into the Golden Heritage (LLC-0003) account x7959 (QB memo "Paid into 7959").',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value, possibly at another scale): put both back; a balance that really changed is
  -- not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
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
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009)%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 7 or (v_out->>'inv_total')::numeric <> 18243.0 or (v_out->>'pay_total')::numeric <> 18243.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 18243.0 or (v_out->>'line_count')::int <> 7 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->'stay'->>'current')::boolean or not (v_out->>'current_stays_unchanged')::boolean
     or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 7}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person IRO committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person IRO skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0009-P3-B04';
  v_llc text := 'LLC-0009';
  v_fac uuid := '85be44d7-d53c-4e15-a4a8-ebd0b3d7dc61';
  v_allow uuid[] := array[]::uuid[];
  v_res uuid := '3407f4ed-3830-419b-8bbe-fd988264299e';
  v_stay uuid := 'ea5874b8-9aed-5448-b824-dd1206124f73';
  v_note uuid := '0021822b-885c-5e32-bac3-d08a6f5b5790';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-17 | Loving Legacy QB customers 28 and 29';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 1911.6, "s": "2025-08-07", "e": "2025-08-31", "rt": "monthly", "id": "9d309ce8-3df8-52b3-9618-85e968bb48eb", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, QB customers 28 and 29). Private Pay (Full); monthly rate 1,911.60, 2025-08-07 to 2025-08-31. Never billed by the CRM."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1911.6, "s": "2025-09-01", "e": "2025-12-31", "rt": "monthly", "id": "21f802fd-4edd-53d3-99bc-72c5697d11e7", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, QB customers 28 and 29). Private Pay (Resident''s Portion); monthly rate 1,911.60, 2025-09-01 to 2025-12-31. Never billed by the CRM."}, {"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 4888.4, "s": "2025-09-01", "e": "2026-01-31", "rt": "monthly", "id": "840cb39f-e38c-5027-9e88-67405b24314f", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, QB customers 28 and 29). MasterCare Long-Term; monthly rate 4,888.40, 2025-09-01 to 2026-01-31. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "9221096", "num": "9221096-JMI", "dt": "2025-08-07", "due": "2025-08-07", "ps": "2025-08-07", "pe": "2025-08-31", "tot": 1911.6, "paid": 1911.6, "wo": 0, "st": "paid", "qid": "462", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 9221096 (id 462), billed to Private Pay (Full), Loving Legacy QuickBooks. No other payer for August: Private Pay (Full). Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,096)."}, {"lf": false, "leg": "9221046", "num": "9221046-JMI", "dt": "2025-08-20", "due": "2025-09-19", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 1911.6, "paid": 1911.6, "wo": 0, "st": "paid", "qid": "311", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 9221046 (id 311), billed to Private Pay (Resident''s Portion), Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,046)."}, {"lf": false, "leg": "9221066", "num": "9221066-JMI", "dt": "2025-09-20", "due": "2025-10-20", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 1911.6, "paid": 1911.6, "wo": 0, "st": "paid", "qid": "387", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 9221066 (id 387), billed to Private Pay (Resident''s Portion), Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,066)."}, {"lf": false, "leg": "9221090", "num": "9221090-JMI", "dt": "2025-10-20", "due": "2025-11-19", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 1911.6, "paid": 1911.6, "wo": 0, "st": "paid", "qid": "455", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 9221090 (id 455), billed to Private Pay (Resident''s Portion), Loving Legacy QuickBooks. Month inferred from the invoice date (no memo). Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,090)."}, {"lf": false, "leg": "11200318", "num": "11200318-JMI", "dt": "2025-11-20", "due": "2025-12-20", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 1911.6, "paid": 1911.6, "wo": 0, "st": "paid", "qid": "803", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 11200318 (id 803), billed to Private Pay (Resident''s Portion), Loving Legacy QuickBooks. Month inferred from the invoice date (no memo). Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,318)."}, {"lf": false, "leg": "9221053", "num": "9221053-JMI", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 4888.4, "paid": 4888.4, "wo": 0, "st": "paid", "qid": "318", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 9221053 (id 318), billed to MasterCare Long-Term, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,053)."}, {"lf": false, "leg": "9221074", "num": "9221074-JMI", "dt": "2025-10-31", "due": "2025-12-30", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 4888.4, "paid": 4888.4, "wo": 0, "st": "paid", "qid": "395", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 9221074 (id 395), billed to MasterCare Long-Term, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,074)."}, {"lf": false, "leg": "11200324", "num": "11200324-JMI", "dt": "2025-11-30", "due": "2026-01-29", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 4858.4, "paid": 4858.4, "wo": 0, "st": "paid", "qid": "817", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200324 (id 817), billed to MasterCare Long-Term, Loving Legacy QuickBooks. Month inferred from the invoice date. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,324)."}, {"lf": false, "leg": "11200340", "num": "11200340-JMI", "dt": "2025-12-31", "due": "2026-03-01", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 4888.4, "paid": 4888.4, "wo": 0, "st": "paid", "qid": "850", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200340 (id 850), billed to MasterCare Long-Term, Loving Legacy QuickBooks. Month inferred from the invoice date. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,340)."}, {"lf": false, "leg": "11200360", "num": "11200360-JMI", "dt": "2026-01-31", "due": "2026-04-01", "ps": "2026-01-01", "pe": "2026-01-31", "tot": 4888.4, "paid": 4888.4, "wo": 0, "st": "paid", "qid": "920", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 11200360 (id 920), billed to MasterCare Long-Term, Loving Legacy QuickBooks. Month inferred from the invoice date. Paid in full in QuickBooks. QuickBooks shows the number with commas (11,200,360)."}]'::jsonb;
  j_line jsonb := '[{"num": "9221096-JMI", "d": "Board & Care Services - Private pay, Aug 2025 (QB \"Aug.\"; move-in 08/07/2025)", "ct": "room_and_board", "q": 1, "u": 1911.6, "a": 1911.6, "ps": "2025-08-07", "pe": "2025-08-31"}, {"num": "9221046-JMI", "d": "Board & Care Services - Resident''s portion, Sep 2025", "ct": "room_and_board", "q": 1, "u": 1911.6, "a": 1911.6, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "9221066-JMI", "d": "Board & Care Services - Resident''s portion, Oct 2025", "ct": "room_and_board", "q": 1, "u": 1911.6, "a": 1911.6, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "9221090-JMI", "d": "Board & Care Services - Resident''s portion, Nov 2025 (month inferred)", "ct": "room_and_board", "q": 1, "u": 1911.6, "a": 1911.6, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "11200318-JMI", "d": "Board & Care Services - Resident''s portion, Dec 2025 (month inferred)", "ct": "room_and_board", "q": 1, "u": 1911.6, "a": 1911.6, "ps": "2025-12-01", "pe": "2025-12-31"}, {"num": "9221053-JMI", "d": "Board & Care Services - MasterCare Long-Term, Sep 2025", "ct": "room_and_board", "q": 1, "u": 4888.4, "a": 4888.4, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "9221074-JMI", "d": "Board & Care Services - MasterCare Long-Term, Oct 2025", "ct": "room_and_board", "q": 1, "u": 4888.4, "a": 4888.4, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "11200324-JMI", "d": "Board & Care Services - MasterCare Long-Term, Nov 2025 (billed $4,858.40)", "ct": "room_and_board", "q": 1, "u": 4858.4, "a": 4858.4, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "11200340-JMI", "d": "Board & Care Services - MasterCare Long-Term, Dec 2025", "ct": "room_and_board", "q": 1, "u": 4888.4, "a": 4888.4, "ps": "2025-12-01", "pe": "2025-12-31"}, {"num": "11200360-JMI", "d": "Board & Care Services - MasterCare Long-Term, Jan 2026", "ct": "room_and_board", "q": 1, "u": 4888.4, "a": 4888.4, "ps": "2026-01-01", "pe": "2026-01-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "465", "num": "9221096-JMI", "a": 1911.6, "d": "2025-10-24", "m": "check", "ref": "0007115804", "n": "deposited to Loving Legacy bank x4996; part of QB payment $8,984.52 (of which $1,338.12 cleared QB transfer invoice 11200310, not imported)"}, {"qb": "465", "num": "9221046-JMI", "a": 1911.6, "d": "2025-10-24", "m": "check", "ref": "0007115804", "n": "deposited to Loving Legacy bank x4996; part of QB payment $8,984.52"}, {"qb": "465", "num": "9221066-JMI", "a": 1911.6, "d": "2025-10-24", "m": "check", "ref": "0007115804", "n": "deposited to Loving Legacy bank x4996; part of QB payment $8,984.52"}, {"qb": "465", "num": "9221090-JMI", "a": 1911.6, "d": "2025-10-24", "m": "check", "ref": "0007115804", "n": "deposited to Loving Legacy bank x4996; part of QB payment $8,984.52"}, {"qb": "834", "num": "11200318-JMI", "a": 1911.6, "d": "2025-12-17", "m": "credit_card", "ref": "", "n": "QB deposit account \"DO NOT USE - Payments to deposit\""}, {"qb": "902", "num": "9221053-JMI", "a": 4888.4, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into acct. 4996\""}, {"qb": "903", "num": "9221074-JMI", "a": 4888.4, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into acct. 4996\""}, {"qb": "904", "num": "11200324-JMI", "a": 4858.4, "d": "2026-01-16", "m": "ach", "ref": "", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into acct. 4996\""}, {"qb": "993", "num": "11200340-JMI", "a": 4888.4, "d": "2026-02-26", "m": "ach", "ref": "026ORSPIL1TV5L9", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into 7959\": the MasterCare Bill.com deposit is in the CRM bank feed of Golden Heritage Senior Care (LLC-0003) x7959 on 02/26/2026"}, {"qb": "994", "num": "11200360-JMI", "a": 4888.4, "d": "2026-02-26", "m": "ach", "ref": "026PJJGEQ1TV5L8", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into 7959\": the MasterCare Bill.com deposit is in the CRM bank feed of Golden Heritage Senior Care (LLC-0003) x7959 on 02/26/2026"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('f304989e1660c9098e112a22dfd5a97e')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629','70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 3 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','7cab6557-29e6-4925-8565-04dc07ee9558')) <> 3 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void; commas and spaces ignored): the suffixed CRM number, the bare QB number
  -- (also as the prefix of a suffixed number) or either as legacy_qb_invoice_number. Only exception: the listed existing rows of
  -- OTHER QuickBooks files that reuse the same number, and only while each belongs to another resident in another company.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(replace(a.number,',',''),' ','') in (x.num, x.leg)
                    or split_part(replace(replace(a.number,',',''),' ',''),'-',1) = x.leg
                    or replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ','') in (x.leg, x.num))
               and not (a.id = any(v_allow) and a.resident_id is distinct from v_res and a.llc_id is distinct from v_llc)) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, this payer, an overlapping period (any company, not void)
  -- payer TYPE = family: MasterCare (Recuperative or Long-Term) / private pay (Full or Resident's Portion) / anything else by canonical
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch
               and (case when pa.canonical like 'mastercare%' then 'mastercare' when pa.canonical like 'private_pay%' then 'private' else pa.canonical end)
                 = (select case when p2.canonical like 'mastercare%' then 'mastercare' when p2.canonical like 'private_pay%' then 'private' else p2.canonical end from payer_alias p2 where p2.id=x.pa))
    then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.ref, x.d from jsonb_to_recordset(j_pay) x(ref text, d date) where coalesce(x.ref,'')<>'') x
             where a.resident_id=v_res and a.reference_number=x.ref and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference number and date is already recorded for this person'; end if;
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
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;

  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2025-08-07', '2026-01-31', 'other', v_fac, v_llc, 'in_house', false, 'Created 2026-12-17 from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, Loving Legacy Senior Care II, home #11, home from the QuickBooks notes). Billing-only stay: QuickBooks of Loving Legacy billed and was paid for 2025-08-07 to 2026-01-31. Dates come from the billing span, not a confirmed move-in or move-out. No assignment, bed or occupancy.');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009)%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009) (imported 12/17/2026)

QB customers 28 (MasterCare) and 29 (private pay). QB notes: moved to home 11 on 08/07/2025; private-pay rate $1,911.60, MasterCare rate $4,888.40. MasterCare Long-Term Sep 2025-Jan 2026 (Nov billed $4,858.40 in QuickBooks, $30.00 under the rate; imported as billed). Aug 2025 has no other payer, so it is recorded as Private Pay (Full); Sep-Dec 2025 as the resident portion. QB check 0007115804 (10/24/2025, $8,984.52) paid Aug-Nov ($7,646.40) plus a QuickBooks transfer-clearing invoice 11200310 ($1,338.12, "transfer overpayment to Abounding Peace"), which is not a care charge and is not imported. Dec 2025 was paid by credit card 12/17/2025 (QB account "DO NOT USE - Payments to deposit"; no duplicate found in the x4996 deposits). MasterCare payments of 01/16/2026 were booked to "Cash & Cash Equivalents" ("Paid into acct. 4996"); those of 02/26/2026 went into the Golden Heritage (LLC-0003) account x7959.',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value, possibly at another scale): put both back; a balance that really changed is
  -- not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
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
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009)%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 10 or (v_out->>'inv_total')::numeric <> 33970.0 or (v_out->>'pay_total')::numeric <> 33970.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 33970.0 or (v_out->>'line_count')::int <> 10 or (v_out->>'pay_count')::int <> 10
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->'stay'->>'current')::boolean or not (v_out->>'current_stays_unchanged')::boolean
     or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 3
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 1, "70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 5, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JMI committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JMI skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0009-P3-B04';
  v_llc text := 'LLC-0009';
  v_fac uuid := 'a07a6cff-9439-43a0-a963-086afda53c75';
  v_allow uuid[] := array[]::uuid[];
  v_res uuid := 'c14b619d-2ba8-4bc4-8ddf-e98263e3ee95';
  v_stay uuid := 'aca13273-5cb4-5399-815d-bf718a52fdf0';
  v_note uuid := 'b27b94b5-8b94-5551-813b-a92da265022f';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-17 | Loving Legacy QB customers 16 and 32';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-05-27", "e": "2025-07-31", "rt": "daily", "id": "28ab5392-cba0-5c84-a510-5a9b193ec479", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, QB customers 16 and 32). MasterCare Recuperative; daily rate 202.07, 2025-05-27 to 2025-07-31. Never billed by the CRM."}, {"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 6500.0, "s": "2025-09-01", "e": "2025-09-30", "rt": "monthly", "id": "54192c10-ed7d-5a3d-974f-a00549c946ec", "n": "Historical profile from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, QB customers 16 and 32). MasterCare Long-Term; monthly rate 6,500.00, 2025-09-01 to 2025-09-30. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "9221005", "num": "9221005-TCH", "dt": "2025-06-16", "due": "2025-07-16", "ps": "2025-05-27", "pe": "2025-05-31", "tot": 1010.35, "paid": 1010.35, "wo": 0, "st": "paid", "qid": "129", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 9221005 (id 129), billed to MasterCare Recuperative, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,005)."}, {"lf": false, "leg": "9221006", "num": "9221006-TCH", "dt": "2025-06-16", "due": "2025-08-15", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 6062.1, "paid": 6062.1, "wo": 0, "st": "paid", "qid": "130", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 9221006 (id 130), billed to MasterCare Recuperative, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,006)."}, {"lf": false, "leg": "9221019", "num": "9221019-TCH", "dt": "2025-07-09", "due": "2025-08-08", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 6264.17, "paid": 6264.17, "wo": 0, "st": "paid", "qid": "248", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 9221019 (id 248), billed to MasterCare Recuperative, Loving Legacy QuickBooks. QB memo garbled; 31 days recorded as July. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,019)."}, {"lf": false, "leg": "9221057", "num": "9221057-TCH", "dt": "2025-09-08", "due": "2025-11-07", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 6500.0, "paid": 6500.0, "wo": 0, "st": "paid", "qid": "368", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 9221057 (id 368), billed to MasterCare Long-Term, Loving Legacy QuickBooks. Paid in full in QuickBooks. QuickBooks shows the number with commas (9,221,057)."}]'::jsonb;
  j_line jsonb := '[{"num": "9221005-TCH", "d": "Board & Care Services - MasterCare Recuperative 05/27-05/31/2025 (5 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 1010.35, "a": 1010.35, "ps": "2025-05-27", "pe": "2025-05-31"}, {"num": "9221006-TCH", "d": "Board & Care Services - MasterCare Recuperative 06/01-06/15/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "9221006-TCH", "d": "Board & Care Services - MasterCare Recuperative 06/16-06/30/2025 (15 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "9221019-TCH", "d": "Board & Care Services - MasterCare Recuperative 07/01-07/31/2025 (31 days x $202.07)", "ct": "room_and_board", "q": 1, "u": 6264.17, "a": 6264.17, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "9221057-TCH", "d": "Board & Care Services - MasterCare Long-Term, Sep 2025", "ct": "room_and_board", "q": 1, "u": 6500.0, "a": 6500.0, "ps": "2025-09-01", "pe": "2025-09-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "302", "num": "9221005-TCH", "a": 1010.35, "d": "2025-08-18", "m": "ach", "ref": "", "n": "deposited to Loving Legacy bank x4996; QB reference \"In Legacy Lane\""}, {"qb": "303", "num": "9221006-TCH", "a": 6062.1, "d": "2025-08-18", "m": "ach", "ref": "", "n": "deposited to Loving Legacy bank x4996; QB reference \"In Legacy Lane\""}, {"qb": "813", "num": "9221019-TCH", "a": 6264.17, "d": "2025-11-24", "m": "ach", "ref": "", "n": "QB deposit account \"Cash & Cash Equivalents\""}, {"qb": "915", "num": "9221057-TCH", "a": 6500.0, "d": "2026-01-16", "m": "check", "ref": "", "n": "QB deposit account \"Cash & Cash Equivalents\", QB memo \"Paid into acct 4996\""}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('96272148077afca61381d118c0894c79')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay id already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875','70391de7-21d5-4c81-b4b4-7f87b6a7b02b')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void; commas and spaces ignored): the suffixed CRM number, the bare QB number
  -- (also as the prefix of a suffixed number) or either as legacy_qb_invoice_number. Only exception: the listed existing rows of
  -- OTHER QuickBooks files that reuse the same number, and only while each belongs to another resident in another company.
  if exists (select 1 from accounting_invoice a, (select x.leg, x.num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(replace(a.number,',',''),' ','') in (x.num, x.leg)
                    or split_part(replace(replace(a.number,',',''),' ',''),'-',1) = x.leg
                    or replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ','') in (x.leg, x.num))
               and not (a.id = any(v_allow) and a.resident_id is distinct from v_res and a.llc_id is distinct from v_llc)) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, this payer, an overlapping period (any company, not void)
  -- payer TYPE = family: MasterCare (Recuperative or Long-Term) / private pay (Full or Resident's Portion) / anything else by canonical
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch
               and (case when pa.canonical like 'mastercare%' then 'mastercare' when pa.canonical like 'private_pay%' then 'private' else pa.canonical end)
                 = (select case when p2.canonical like 'mastercare%' then 'mastercare' when p2.canonical like 'private_pay%' then 'private' else p2.canonical end from payer_alias p2 where p2.id=x.pa))
    then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.ref, x.d from jsonb_to_recordset(j_pay) x(ref text, d date) where coalesce(x.ref,'')<>'') x
             where a.resident_id=v_res and a.reference_number=x.ref and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference number and date is already recorded for this person'; end if;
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
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'bd',balance_due::text)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;
  select coalesce(max(stay_number),0)+1 into v_sn from resident_stay where resident_id=v_res;

  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, v_sn, '2025-05-27', '2025-09-30', 'other', v_fac, v_llc, 'in_house', false, 'Created 2026-12-17 from QuickBooks legacy import (Loving Legacy, CRM LLC-0009, Loving Legacy Senior Care, home #30, home from the QuickBooks notes). Billing-only stay: QuickBooks of Loving Legacy billed and was paid for 2025-05-27 to 2025-09-30. Dates come from the billing span, not a confirmed move-in or move-out. No assignment, bed or occupancy.');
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009)%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009) (imported 12/17/2026)

QB customers 16 (MasterCare Recuperative, QB name with middle initial M; CRM has J) and 32 (MasterCare). QB notes: recuperative from 05/27/2025 at $202.07/day; "billing starts 8/25/2025", MasterCare $6,500.00/month, private pay $500.00/month, "client moved 09/19/25", "October billed from home 8". Imported: Recuperative 05/27-07/31/2025 and MasterCare Long-Term Sep 2025 (billed in full by this company although he moved 09/19). QuickBooks has no invoice here for MasterCare 08/25-08/31/2025 or the $500.00 private-pay portion. QB invoice 9221019 memo reads "07/01/25-06/15/25 ... 07/16/25-07/31/25"; its 31 days are recorded as Jul 1-31, 2025. Voided invoice 9221064 not imported.',v_llc,false,'app_manager');
  end if;
  -- the payment trigger refreshes last_activity_at on the person's open collection case (another company's row): put it back
  -- (and re-writes balance_due with the same value, possibly at another scale): put both back; a balance that really changed is
  -- not touched here and fails the checksum below
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'bd')::numeric
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and c.balance_due is not distinct from (x->>'bd')::numeric
     and (c.last_activity_at is distinct from (x->>'la')::timestamptz or c.balance_due::text is distinct from x->>'bd');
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
    (select string_agg((to_jsonb(o)-'updated_at')::text, ',' order by o.id) from bed_lease_payout_obligation o where o.resident_id=v_res),
    (select string_agg((to_jsonb(e)-'updated_at')::text, ',' order by e.id) from collection_effort e where e.collection_case_id in (select c.id from collection_case c where c.resident_id=v_res))));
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Loving Legacy (LLC-0009)%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 19836.62 or (v_out->>'pay_total')::numeric <> 19836.62
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 19836.62 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->'stay'->>'current')::boolean or not (v_out->>'current_stays_unchanged')::boolean
     or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 3, "70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person TCH committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person TCH skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
