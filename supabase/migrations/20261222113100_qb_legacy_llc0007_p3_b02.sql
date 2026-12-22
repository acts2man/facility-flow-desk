-- QuickBooks legacy import, Legacy Senior Care (CRM LLC-0007). Batch QB-LEGACY-2026-12-LLC0007-P3-B02: FILL-IN.
-- Migration version stamp: 20261222113100 (set at merge to a real UTC stamp later than the live ledger max).
-- Five people who ALREADY have LLC-0007 billing in the CRM. Only QuickBooks invoices / payments the CRM does not have are added;
-- no existing row is changed or deleted, and no resident, stay, assignment, bed or active billing profile is touched.
-- Each block checks the existing resident by fixed id AND name fingerprint (md5 of the lower-case name; no name is written here),
-- then adds ended historical billing profiles (never billed, recurring off), one internal note, and the missing invoices and
-- payments (llc_id LLC-0007):
--   person JW: 10 invoices $20,188.77 (12 lines), 19 payment rows $20,188.77, 0 write-offs $0.00, 2 ended profiles, 0 PNI rows, open balance $0.00.
--   person MV: 8 invoices $22,837.50 (9 lines), 8 payment rows $22,837.50, 0 write-offs $0.00, 3 ended profiles, 0 PNI rows, open balance $0.00.
--   person DV: 4 invoices $18,642.73 (5 lines), 4 payment rows $18,642.73, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person PH: 4 invoices $18,443.18 (4 lines), 4 payment rows $18,443.18, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person MF: 3 invoices $10,103.50 (4 lines), 3 payment rows $10,103.50, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
-- Held: nothing. Skipped: voided / $0 invoices, charity invoices and credit memos, CRM-made LLC0007-INV numbers (see REPORT.md).
-- Guards (each block is all-or-nothing): invoice number / bare QB number / legacy number in ANY LLC and ANY status (commas and
-- spaces ignored); a CRM invoice of the same person, same payer TYPE (payer canonical; the two private-pay aliases are one group)
-- and an overlapping period (any company, not void); an existing QuickBooks payment id (LLC-0007) or a CRM payment of this person
-- whose reference is one of these QB payment ids, or with the same reference and date; any post-check mismatch; and a checksum of
-- every row the person already has (resident, stays, profiles, invoices, lines, payments, PNI, notes, collection cases and
-- efforts, assignments, bed-lease obligations) taken before and after the block, which must match.
-- A failed block rolls back with a WARNING (never fails the deploy; re-running writes nothing).
-- Attribution: System. Nothing here bills, schedules or emails. Proof: local Postgres 16 (b02/migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B02';
  v_llc text := 'LLC-0007';
  v_fac uuid := '4530c7c8-bda0-4245-aa5d-d2f5d448a8bf';
  v_res uuid := 'f221261a-faed-41bc-a2f2-5ab201937b4d';
  v_note uuid := '65b56a59-c735-5c37-9c8e-0b6f5864341b';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B02) | Legacy Senior Care QB customer 48 and 59';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-04-01", "e": "2025-05-31", "rt": "daily", "id": "084c9d3c-fd42-5564-8e26-d4d2716a540d", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 48 and 59). MasterCare Recuperative; daily rate 202.07, 2025-04-01 to 2025-05-31. Ended; never billed by the CRM (fill-in B02)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1143.9, "s": "2025-09-01", "e": "2026-04-30", "rt": "monthly", "id": "5c189339-b685-58c1-baaa-c3ad42f733fa", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 48 and 59). Private Pay (Resident''s Portion); monthly rate 1,143.90, 2025-09-01 to 2026-04-30. Ended; never billed by the CRM (fill-in B02)."}]'::jsonb;
  j_inv jsonb := '[{"grp": "mastercare_recuperative", "lf": false, "leg": "100886", "num": "100886-JW", "dt": "2025-04-15", "due": "2025-04-30", "ps": "2025-04-01", "pe": "2025-04-15", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "738", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100886 (id 738), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "mastercare_recuperative", "lf": false, "leg": "100892", "num": "100892-JW", "dt": "2025-04-30", "due": "2025-05-15", "ps": "2025-04-16", "pe": "2025-04-30", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "853", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100892 (id 853), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "mastercare_recuperative", "lf": false, "leg": "100905", "num": "100905-JW", "dt": "2025-05-14", "due": "2025-05-29", "ps": "2025-05-01", "pe": "2025-05-15", "tot": 3031.05, "paid": 3031.05, "wo": 0.0, "st": "paid", "qid": "885", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100905 (id 885), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "mastercare_recuperative", "lf": false, "leg": "100918", "num": "100918-JW", "dt": "2025-05-28", "due": "2025-06-10", "ps": "2025-05-16", "pe": "2025-05-31", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "900", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100918 (id 900), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "private", "lf": false, "leg": "100973", "num": "100973-JW", "dt": "2025-08-20", "due": "2025-09-10", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 1143.9, "paid": 1143.9, "wo": 0.0, "st": "paid", "qid": "1236", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100973 (id 1236), billed to Private Pay (Resident''s Portion), Legacy Senior Care QuickBooks (fill-in B02). Resident''s Portion: MasterCare Long-Term bills Sep 2025 (in the CRM). Paid in full in QuickBooks."}, {"grp": "private", "lf": false, "leg": "100987", "num": "100987-JW", "dt": "2025-09-20", "due": "2025-10-10", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 1143.9, "paid": 1143.9, "wo": 0.0, "st": "paid", "qid": "1289", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 100987 (id 1289), billed to Private Pay (Resident''s Portion), Legacy Senior Care QuickBooks (fill-in B02). Paid in QuickBooks by money orders of 08/06/2025 (QB payment 1145). Paid in full in QuickBooks."}, {"grp": "private", "lf": false, "leg": "101021", "num": "101021-JW", "dt": "2025-10-20", "due": "2025-11-10", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 1143.9, "paid": 1143.9, "wo": 0.0, "st": "paid", "qid": "1399", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 101021 (id 1399), billed to Private Pay (Resident''s Portion), Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "private", "lf": false, "leg": "101046", "num": "101046-JW", "dt": "2025-11-20", "due": "2025-12-10", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 1143.9, "paid": 1143.9, "wo": 0.0, "st": "paid", "qid": "1533", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 101046 (id 1533), billed to Private Pay (Resident''s Portion), Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "private", "lf": false, "leg": "101097", "num": "101097-JW", "dt": "2026-01-20", "due": "2026-02-10", "ps": "2026-02-01", "pe": "2026-02-28", "tot": 1143.0, "paid": 1143.0, "wo": 0.0, "st": "paid", "qid": "1640", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 101097 (id 1640), billed to Private Pay (Resident''s Portion), Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "private", "lf": false, "leg": "101156", "num": "101156-JW", "dt": "2026-03-20", "due": "2026-04-10", "ps": "2026-04-01", "pe": "2026-04-30", "tot": 2143.9, "paid": 2143.9, "wo": 0.0, "st": "paid", "qid": "1855", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 101156 (id 1855), billed to Private Pay (Resident''s Portion), Legacy Senior Care QuickBooks (fill-in B02). Includes a $1,000.00 \"Services\" line QuickBooks gives no description for (LG-Q21). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100886-JW", "d": "Board & Care Services - MasterCare Recuperative, 04/01/25-04/15/25, 15 days x 202.07", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-04-01", "pe": "2025-04-15"}, {"num": "100892-JW", "d": "Board & Care Services - MasterCare Recuperative, 04/16/25-04/30/25, 15 days x 202.07", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-04-16", "pe": "2025-04-30"}, {"num": "100905-JW", "d": "Board & Care Services - MasterCare Recuperative, 05/01/25-05/15/25, 15 days x 202.07", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-05-01", "pe": "2025-05-15"}, {"num": "100918-JW", "d": "Board & Care Services - MasterCare Recuperative, 05/16/25-05/31/25, 16 days x 202.07", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-05-16", "pe": "2025-05-31"}, {"num": "100973-JW", "d": "Board & Care Services - Resident''s portion, Sep 2025", "ct": "room_and_board", "q": 1, "u": 1143.9, "a": 1143.9, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "100987-JW", "d": "Board & Care Services - Resident''s portion, Oct 2025", "ct": "room_and_board", "q": 1, "u": 1143.9, "a": 1143.9, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "101021-JW", "d": "Board & Care Services - Resident''s portion, Nov 2025", "ct": "room_and_board", "q": 1, "u": 1143.9, "a": 1143.9, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "101046-JW", "d": "Board & Care Services - Resident''s portion, Dec 2025", "ct": "room_and_board", "q": 1, "u": 1143.9, "a": 1143.9, "ps": "2025-12-01", "pe": "2025-12-31"}, {"num": "101097-JW", "d": "Board & Care Services - Resident''s portion, Feb 2026", "ct": "room_and_board", "q": 1, "u": 1143.9, "a": 1143.9, "ps": "2026-02-01", "pe": "2026-02-28"}, {"num": "101097-JW", "d": "Balance adjustment (QB line \"BAL BOOKS\")", "ct": "credit", "q": 1, "u": -0.9, "a": -0.9, "ps": "2026-02-01", "pe": "2026-02-28"}, {"num": "101156-JW", "d": "Board & Care Services - Resident''s portion, Apr 2026", "ct": "room_and_board", "q": 1, "u": 1143.9, "a": 1143.9, "ps": "2026-04-01", "pe": "2026-04-30"}, {"num": "101156-JW", "d": "Services (QB line with no description; see question LG-Q21)", "ct": "other", "q": 1, "u": 1000.0, "a": 1000.0, "ps": "2026-04-01", "pe": "2026-04-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "869", "num": "100886-JW", "a": 2020.7, "d": "2025-05-01", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to Legacy Senior Care (3746); QB reference \"5.6.25\""}, {"qb": "902", "num": "100886-JW", "a": 1010.35, "d": "2025-06-09", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to Legacy Senior Care (3746)"}, {"qb": "1081", "num": "100892-JW", "a": 3031.05, "d": "2025-06-24", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to Legacy Senior Care (3746)"}, {"qb": "1079", "num": "100905-JW", "a": 3031.05, "d": "2025-06-24", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to Legacy Senior Care (3746)"}, {"qb": "933", "num": "100918-JW", "a": 3233.12, "d": "2025-06-24", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to Legacy Senior Care (3746)"}, {"qb": "1376", "num": "100973-JW", "a": 1000.0, "d": "2025-10-09", "m": "check", "ref": "38053896388", "n": "money order, deposited to Legacy Senior Care (3746)"}, {"qb": "1377", "num": "100973-JW", "a": 143.9, "d": "2025-10-09", "m": "check", "ref": "38053896390", "n": "money order, deposited to Legacy Senior Care (3746)"}, {"qb": "1145", "num": "100987-JW", "a": 1143.9, "d": "2025-08-06", "m": "check", "ref": "", "n": "four money orders (QB memo \"Money orders X4\"), deposited to Legacy Senior Care (3746)"}, {"qb": "1507", "num": "101021-JW", "a": 1000.0, "d": "2025-11-06", "m": "check", "ref": "38192599315", "n": "money order, deposited to Legacy Senior Care (3746)"}, {"qb": "1508", "num": "101021-JW", "a": 100.0, "d": "2025-11-06", "m": "check", "ref": "38192593937", "n": "money order, deposited to Legacy Senior Care (3746)"}, {"qb": "1509", "num": "101021-JW", "a": 43.9, "d": "2025-11-06", "m": "check", "ref": "38192599326", "n": "money order, deposited to Legacy Senior Care (3746)"}, {"qb": "1563", "num": "101046-JW", "a": 1000.0, "d": "2025-12-08", "m": "check", "ref": "55043012313", "n": "money order, deposited to Legacy Senior Care (3746)"}, {"qb": "1564", "num": "101046-JW", "a": 143.9, "d": "2025-12-08", "m": "check", "ref": "55043012320", "n": "money order, deposited to Legacy Senior Care (3746)"}, {"qb": "1716", "num": "101097-JW", "a": 1000.0, "d": "2026-02-05", "m": "check", "ref": "22-051275587", "n": "money order $1,143.90, $1,000.00 applied here and $143.90 on 101156; deposited to Legacy Senior Care (3746)"}, {"qb": "1717", "num": "101097-JW", "a": 143.0, "d": "2026-02-05", "m": "check", "ref": "22-051275588", "n": "money order, deposited to Legacy Senior Care (3746)"}, {"qb": "1249", "num": "101156-JW", "a": 1000.0, "d": "2025-09-08", "m": "check", "ref": "38192588291", "n": "money order received 09/08/2025, applied to 101156 in QuickBooks on 03/24/2026; deposited to Legacy Senior Care (3746)"}, {"qb": "1250", "num": "101156-JW", "a": 143.9, "d": "2025-09-08", "m": "check", "ref": "38192588302", "n": "money order received 09/08/2025, applied to 101156 in QuickBooks on 03/24/2026; deposited to Legacy Senior Care (3746)"}, {"qb": "1716", "num": "101156-JW", "a": 143.9, "d": "2026-02-05", "m": "check", "ref": "22-051275587", "n": "part of money order $1,143.90 (the other $1,000.00 is on 101097); deposited to Legacy Senior Care (3746)"}, {"qb": "1861", "num": "101156-JW", "a": 856.1, "d": "2026-03-24", "m": "other", "ref": "", "n": "QuickBooks shows no payment method or reference; deposited to Legacy Senior Care (3746)"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('7cf63ec3f264c83722a95c3cd5654535')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void), commas AND spaces ignored on both sides: the suffixed CRM number,
  -- the bare QB number (also as the prefix of a suffixed number) or either as legacy_qb_invoice_number.
  if exists (select 1 from accounting_invoice a, (select replace(replace(x.leg,',',''),' ','') leg, replace(replace(x.num,',',''),' ','') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(replace(coalesce(a.number,''),',',''),' ','') in (x.num, x.leg)
                    or split_part(replace(replace(coalesce(a.number,''),',',''),' ',''),'-',1) = x.leg
                    or replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (payer canonical; both private-pay aliases are one
  -- group), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa_x on pa_x.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(grp text, ps date, pe date)
             where a.resident_id=v_res and (case when pa_x.canonical in ('private_pay','private_pay_full_private_pay') then 'private' else pa_x.canonical end)=x.grp and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer already in the CRM'; end if;
  -- QB payment ids are per QuickBooks file, so the id is checked in this company (other LLCs' files reuse the same small ids);
  -- the CRM also keeps QB payment ids in reference_number for this person, so that is checked too
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and btrim(a.reference_number)=x.qb) then raise exception 'ABORT a CRM payment of this person carries a QB payment id of this block as its reference'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Senior Care (LLC-0007) - fill-in B02%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Senior Care (LLC-0007) - fill-in B02 (imported 12/22/2026)

Fill-in B02 (QB customers 48 MasterCare Recuperative and 59 private pay). Added: MasterCare Recuperative 04/01/2025-05/31/2025 (100886, 100892, 100905, 100918; $12,326.27, paid by MasterCare ACH; MasterCare Long-Term from 06/01/2025 is already in the CRM); resident''s portion Sep, Oct, Nov, Dec 2025, Feb and Apr 2026 (100973, 100987, 101021, 101046, 101097, 101156; $7,862.50, paid by money orders), billed to Resident''s Portion because MasterCare Long-Term bills each of those months. 101097 carries a -$0.90 "BAL BOOKS" line (total $1,143.00). 101156 (Apr 2026) is $2,143.90: Board and Care $1,143.90 plus an unexplained $1,000.00 "Services" line (question LG-Q21); QuickBooks paid it on 03/24/2026 by re-applying money orders of 09/08/2025 (QB payments 1249, 1250), part of 02/05/2026 (1716) and $856.10 (1861). Voided $0 invoices 100926 and 100961 skipped.',v_llc,false,'app_manager');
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi_x on pi_x.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pa_x on pa_x.id=a.payer_alias_id and (case when pa_x.canonical in ('private_pay','private_pay_full_private_pay') then 'private' else pa_x.canonical end)=(case when pi_x.canonical in ('private_pay','private_pay_full_private_pay') then 'private' else pi_x.canonical end) and true and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Senior Care (LLC-0007) - fill-in B02%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 10 or (v_out->>'inv_total')::numeric <> 20188.77 or (v_out->>'pay_total')::numeric <> 20188.77
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 20188.77 or (v_out->>'line_count')::int <> 12 or (v_out->>'pay_count')::int <> 19
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 20188.77 or (v_out->>'overlap_existing')::int <> 0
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

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B02';
  v_llc text := 'LLC-0007';
  v_fac uuid := '5244396a-034c-42e9-b09c-8fa7cb780dc8';
  v_res uuid := '1beffff7-6c1f-4f5e-97c3-ca5ab8061232';
  v_note uuid := '9cd55d65-dee4-5b1d-8982-4c4a7451ace9';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B02) | Legacy Senior Care QB customer 52 and 92';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2025-05-22", "e": "2025-08-20", "rt": "daily", "id": "36bf34fc-0aad-5907-bc85-96497b63db21", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 52 and 92). MasterCare Recuperative; daily rate 202.70, 2025-05-22 to 2025-08-20. Ended; never billed by the CRM (fill-in B02)."}, {"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 1104.25, "s": "2025-09-01", "e": "2025-09-30", "rt": "monthly", "id": "041c3006-97c6-5bbe-94c5-0abcba32f1e4", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 52 and 92). Private Pay (Full); monthly rate 1,104.25, 2025-09-01 to 2025-09-30. Ended; never billed by the CRM (fill-in B02)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1104.25, "s": "2025-10-01", "e": "2025-12-31", "rt": "monthly", "id": "c1f8e3b9-e2f5-58bb-8343-73d750a28e97", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 52 and 92). Private Pay (Resident''s Portion); monthly rate 1,104.25, 2025-10-01 to 2025-12-31. Ended; never billed by the CRM (fill-in B02)."}]'::jsonb;
  j_inv jsonb := '[{"grp": "mastercare_recuperative", "lf": false, "leg": "100915", "num": "100915-MV", "dt": "2025-05-28", "due": "2025-06-10", "ps": "2025-05-22", "pe": "2025-05-31", "tot": 2020.7, "paid": 2020.7, "wo": 0.0, "st": "paid", "qid": "897", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100915 (id 897), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "mastercare_recuperative", "lf": false, "leg": "100922", "num": "100922-MV", "dt": "2025-06-16", "due": "2025-07-10", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 6062.1, "paid": 6062.1, "wo": 0.0, "st": "paid", "qid": "919", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100922 (id 919), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "mastercare_recuperative", "lf": false, "leg": "100939", "num": "100939-MV", "dt": "2025-07-15", "due": "2025-08-10", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 6283.7, "paid": 6283.7, "wo": 0.0, "st": "paid", "qid": "1117", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100939 (id 1117), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). QuickBooks memo reads \"07/01/25-06/15/25\", a typo for 07/01-07/15. Paid in full in QuickBooks."}, {"grp": "mastercare_recuperative", "lf": false, "leg": "101011", "num": "101011-MV", "dt": "2025-08-31", "due": "2025-09-10", "ps": "2025-08-01", "pe": "2025-08-20", "tot": 4054.0, "paid": 4054.0, "wo": 0.0, "st": "paid", "qid": "1362", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 101011 (id 1362), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "private", "lf": false, "leg": "101012", "num": "101012-MV", "dt": "2025-08-27", "due": "2025-09-10", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 1104.25, "paid": 1104.25, "wo": 0.0, "st": "paid", "qid": "1365", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 101012 (id 1365), billed to Private Pay (Full), Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "private", "lf": false, "leg": "101013", "num": "101013-MV", "dt": "2025-09-27", "due": "2025-10-10", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 1104.25, "paid": 1104.25, "wo": 0.0, "st": "paid", "qid": "1366", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 101013 (id 1366), billed to Private Pay (Resident''s Portion), Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "private", "lf": false, "leg": "QB1000000003", "num": "QB1000000003-MV", "dt": "2025-11-01", "due": "2025-11-01", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 1104.25, "paid": 1104.25, "wo": 0.0, "st": "paid", "qid": "1000000003", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice QB1000000003 (id 1000000003), billed to Private Pay (Resident''s Portion), Legacy Senior Care QuickBooks (fill-in B02). QuickBooks gave this invoice no number; QB1000000003 is its QuickBooks transaction id. Paid in full in QuickBooks."}, {"grp": "private", "lf": false, "leg": "QB1000000005", "num": "QB1000000005-MV", "dt": "2025-12-01", "due": "2025-12-01", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 1104.25, "paid": 1104.25, "wo": 0.0, "st": "paid", "qid": "1000000005", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice QB1000000005 (id 1000000005), billed to Private Pay (Resident''s Portion), Legacy Senior Care QuickBooks (fill-in B02). QuickBooks gave this invoice no number; QB1000000005 is its QuickBooks transaction id. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100915-MV", "d": "Board & Care Services - MasterCare Recuperative, 05/22/25-05/31/25, 10 days x 202.07", "ct": "room_and_board", "q": 1, "u": 2020.7, "a": 2020.7, "ps": "2025-05-22", "pe": "2025-05-31"}, {"num": "100922-MV", "d": "Board & Care Services - MasterCare Recuperative, 06/01/25-06/15/25, 15 days x 202.07", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100922-MV", "d": "Board & Care Services - MasterCare Recuperative, 06/16/25-06/30/25, 15 days x 202.07", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100939-MV", "d": "Board & Care Services - MasterCare Recuperative, 07/01/25-07/31/25, 31 days x 202.70", "ct": "room_and_board", "q": 1, "u": 6283.7, "a": 6283.7, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "101011-MV", "d": "Board & Care Services - MasterCare Recuperative, final, 08/01/25-08/20/25, 20 days x 202.70", "ct": "room_and_board", "q": 1, "u": 4054.0, "a": 4054.0, "ps": "2025-08-01", "pe": "2025-08-20"}, {"num": "101012-MV", "d": "Board & Care Services - Private pay, Sep 2025 (QB memo \"September\")", "ct": "room_and_board", "q": 1, "u": 1104.25, "a": 1104.25, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "101013-MV", "d": "Board & Care Services - Resident''s portion, Oct 2025 (QB memo \"October\")", "ct": "room_and_board", "q": 1, "u": 1104.25, "a": 1104.25, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "QB1000000003-MV", "d": "Board & Care Services - Resident''s portion, Nov 2025", "ct": "room_and_board", "q": 1, "u": 1104.25, "a": 1104.25, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "QB1000000005-MV", "d": "Board & Care Services - Resident''s portion, Dec 2025", "ct": "room_and_board", "q": 1, "u": 1104.25, "a": 1104.25, "ps": "2025-12-01", "pe": "2025-12-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "936", "num": "100915-MV", "a": 2020.7, "d": "2025-06-24", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to Legacy Senior Care (3746)"}, {"qb": "1158", "num": "100922-MV", "a": 6062.1, "d": "2025-08-13", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to Legacy Senior Care (3746)"}, {"qb": "1522", "num": "100939-MV", "a": 6283.7, "d": "2025-11-14", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to Legacy Senior Care (3746)"}, {"qb": "1521", "num": "101011-MV", "a": 4054.0, "d": "2025-11-14", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to Legacy Senior Care (3746)"}, {"qb": "1374", "num": "101012-MV", "a": 1104.25, "d": "2025-10-08", "m": "credit_card", "ref": "", "n": "card payment $2,208.50 for 101012 and 101013, QuickBooks \"Payments to deposit\"; bank deposit 10/10/2025 is $2,213.50 (LG-Q22)"}, {"qb": "1374", "num": "101013-MV", "a": 1104.25, "d": "2025-10-08", "m": "credit_card", "ref": "", "n": "card payment $2,208.50 for 101012 and 101013, QuickBooks \"Payments to deposit\"; bank deposit 10/10/2025 is $2,213.50 (LG-Q22)"}, {"qb": "1000000004", "num": "QB1000000003-MV", "a": 1104.25, "d": "2025-11-01", "m": "credit_card", "ref": "MW0025635774", "n": "QuickBooks Payments card payment"}, {"qb": "1000000006", "num": "QB1000000005-MV", "a": 1104.25, "d": "2025-12-01", "m": "credit_card", "ref": "MS0295199155", "n": "QuickBooks Payments card payment"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('94c196049508fb577c262261fb45ab6b')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629','4ed10c09-bb96-4097-a3a7-c1602e15a875','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 3 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','7cab6557-29e6-4925-8565-04dc07ee9558','e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 3 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void), commas AND spaces ignored on both sides: the suffixed CRM number,
  -- the bare QB number (also as the prefix of a suffixed number) or either as legacy_qb_invoice_number.
  if exists (select 1 from accounting_invoice a, (select replace(replace(x.leg,',',''),' ','') leg, replace(replace(x.num,',',''),' ','') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(replace(coalesce(a.number,''),',',''),' ','') in (x.num, x.leg)
                    or split_part(replace(replace(coalesce(a.number,''),',',''),' ',''),'-',1) = x.leg
                    or replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (payer canonical; both private-pay aliases are one
  -- group), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa_x on pa_x.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(grp text, ps date, pe date)
             where a.resident_id=v_res and (case when pa_x.canonical in ('private_pay','private_pay_full_private_pay') then 'private' else pa_x.canonical end)=x.grp and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer already in the CRM'; end if;
  -- QB payment ids are per QuickBooks file, so the id is checked in this company (other LLCs' files reuse the same small ids);
  -- the CRM also keeps QB payment ids in reference_number for this person, so that is checked too
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and btrim(a.reference_number)=x.qb) then raise exception 'ABORT a CRM payment of this person carries a QB payment id of this block as its reference'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Senior Care (LLC-0007) - fill-in B02%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Senior Care (LLC-0007) - fill-in B02 (imported 12/22/2026)

Fill-in B02 (QB customers 52 MasterCare Recuperative and 92 private pay). Added: MasterCare Recuperative 05/22/2025-08/20/2025 (100915, 100922, 100939, 101011; $18,420.50, MasterCare ACH; daily rate 202.07 through June, 202.70 from July); private pay Sep 2025 (101012, Full Private Pay: no MasterCare billing that month) and resident''s portion Oct, Nov, Dec 2025 (101013 and two QuickBooks invoices with no number, entered as QB1000000003 and QB1000000005), Resident''s Portion because MasterCare Long-Term bills from 10/01/2025. Sep and Oct were paid together by one card payment of $2,208.50 (QB payment 1374, 10/08/2025) recorded in "Payments to deposit"; the bank deposit of 10/10/2025 is $2,213.50 ($5.00 more; question LG-Q22). Nov and Dec were paid by card through QuickBooks Payments. $0 transport invoice 100931 skipped. CRM-made LLC0007-INV numbers in QuickBooks were not imported.',v_llc,false,'app_manager');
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi_x on pi_x.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pa_x on pa_x.id=a.payer_alias_id and (case when pa_x.canonical in ('private_pay','private_pay_full_private_pay') then 'private' else pa_x.canonical end)=(case when pi_x.canonical in ('private_pay','private_pay_full_private_pay') then 'private' else pi_x.canonical end) and true and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Senior Care (LLC-0007) - fill-in B02%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 8 or (v_out->>'inv_total')::numeric <> 22837.5 or (v_out->>'pay_total')::numeric <> 22837.5
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 22837.5 or (v_out->>'line_count')::int <> 9 or (v_out->>'pay_count')::int <> 8
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 22837.5 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 3
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 1, "4ed10c09-bb96-4097-a3a7-c1602e15a875": 4, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person MV committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person MV skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B02';
  v_llc text := 'LLC-0007';
  v_fac uuid := '5244396a-034c-42e9-b09c-8fa7cb780dc8';
  v_res uuid := 'a343de92-bf13-49fa-ac50-a32fac6719c7';
  v_note uuid := 'd8b4693c-b8df-551a-9adb-6cc1bc1feda5';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B02) | Legacy Senior Care QB customer 53';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2025-05-23", "e": "2025-08-22", "rt": "daily", "id": "337e901e-e8ea-59f8-af2c-29ed93584fb9", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 53). MasterCare Recuperative; daily rate 202.70, 2025-05-23 to 2025-08-22. Ended; never billed by the CRM (fill-in B02)."}]'::jsonb;
  j_inv jsonb := '[{"grp": "mastercare_recuperative", "lf": false, "leg": "100916", "num": "100916-DV", "dt": "2025-05-28", "due": "2025-06-10", "ps": "2025-05-23", "pe": "2025-05-31", "tot": 1818.63, "paid": 1818.63, "wo": 0.0, "st": "paid", "qid": "898", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100916 (id 898), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "mastercare_recuperative", "lf": false, "leg": "100934", "num": "100934-DV", "dt": "2025-06-30", "due": "2025-08-29", "ps": "2025-06-01", "pe": "2025-06-30", "tot": 6081.0, "paid": 6081.0, "wo": 0.0, "st": "paid", "qid": "943", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100934 (id 943), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "mastercare_recuperative", "lf": false, "leg": "100937", "num": "100937-DV", "dt": "2025-07-31", "due": "2025-09-29", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 6283.7, "paid": 6283.7, "wo": 0.0, "st": "paid", "qid": "1115", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100937 (id 1115), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "mastercare_recuperative", "lf": false, "leg": "100975", "num": "100975-DV", "dt": "2025-08-31", "due": "2025-10-30", "ps": "2025-08-01", "pe": "2025-08-22", "tot": 4459.4, "paid": 4459.4, "wo": 0.0, "st": "paid", "qid": "1238", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100975 (id 1238), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100916-DV", "d": "Board & Care Services - MasterCare Recuperative, 05/23/25-05/31/25, 9 days x 202.07", "ct": "room_and_board", "q": 1, "u": 1818.63, "a": 1818.63, "ps": "2025-05-23", "pe": "2025-05-31"}, {"num": "100934-DV", "d": "Board & Care Services - MasterCare Recuperative, 06/01/25-06/15/25, 15 days x 202.70", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100934-DV", "d": "Board & Care Services - MasterCare Recuperative, 06/16/25-06/30/25, 15 days x 202.70", "ct": "room_and_board", "q": 1, "u": 3040.5, "a": 3040.5, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "100937-DV", "d": "Board & Care Services - MasterCare Recuperative, 07/01/25-07/31/25, 31 days x 202.70", "ct": "room_and_board", "q": 1, "u": 6283.7, "a": 6283.7, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100975-DV", "d": "Board & Care Services - MasterCare Recuperative, final, 08/01/25-08/22/25 (recup expired), 22 days x 202.70", "ct": "room_and_board", "q": 1, "u": 4459.4, "a": 4459.4, "ps": "2025-08-01", "pe": "2025-08-22"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1077", "num": "100916-DV", "a": 1818.63, "d": "2025-06-24", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to Legacy Senior Care (3746)"}, {"qb": "1523", "num": "100934-DV", "a": 6081.0, "d": "2025-11-14", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to Legacy Senior Care (3746)"}, {"qb": "1651", "num": "100937-DV", "a": 6283.7, "d": "2026-01-16", "m": "ach", "ref": "", "n": "MasterCare ACH (QB reference \"Paid into Acct. 3746\"), deposited to Legacy Senior Care (3746)"}, {"qb": "1652", "num": "100975-DV", "a": 4459.4, "d": "2026-01-16", "m": "ach", "ref": "", "n": "MasterCare ACH (QB reference \"Paid into Acct. 3746\"), deposited to Legacy Senior Care (3746)"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('dfd27b95d32cbdd19b15c0530a66df81')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void), commas AND spaces ignored on both sides: the suffixed CRM number,
  -- the bare QB number (also as the prefix of a suffixed number) or either as legacy_qb_invoice_number.
  if exists (select 1 from accounting_invoice a, (select replace(replace(x.leg,',',''),' ','') leg, replace(replace(x.num,',',''),' ','') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(replace(coalesce(a.number,''),',',''),' ','') in (x.num, x.leg)
                    or split_part(replace(replace(coalesce(a.number,''),',',''),' ',''),'-',1) = x.leg
                    or replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (payer canonical; both private-pay aliases are one
  -- group), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa_x on pa_x.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(grp text, ps date, pe date)
             where a.resident_id=v_res and (case when pa_x.canonical in ('private_pay','private_pay_full_private_pay') then 'private' else pa_x.canonical end)=x.grp and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer already in the CRM'; end if;
  -- QB payment ids are per QuickBooks file, so the id is checked in this company (other LLCs' files reuse the same small ids);
  -- the CRM also keeps QB payment ids in reference_number for this person, so that is checked too
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and btrim(a.reference_number)=x.qb) then raise exception 'ABORT a CRM payment of this person carries a QB payment id of this block as its reference'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Senior Care (LLC-0007) - fill-in B02%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Senior Care (LLC-0007) - fill-in B02 (imported 12/22/2026)

Fill-in B02 (QB customer 53 MasterCare Recuperative). Added: MasterCare Recuperative 05/23/2025-08/22/2025 (100916, 100934, 100937, 100975; $18,642.73, MasterCare ACH; daily rate 202.07 in May, 202.70 from June; recuperative stay ended 08/22/2025). MasterCare Long-Term from 10/12/2025 is already in the CRM. Charity invoices and their credit memos (QB customers 106 and 107) skipped.',v_llc,false,'app_manager');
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi_x on pi_x.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pa_x on pa_x.id=a.payer_alias_id and (case when pa_x.canonical in ('private_pay','private_pay_full_private_pay') then 'private' else pa_x.canonical end)=(case when pi_x.canonical in ('private_pay','private_pay_full_private_pay') then 'private' else pi_x.canonical end) and true and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Senior Care (LLC-0007) - fill-in B02%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 18642.73 or (v_out->>'pay_total')::numeric <> 18642.73
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 18642.73 or (v_out->>'line_count')::int <> 5 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 18642.73 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person DV committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person DV skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B02';
  v_llc text := 'LLC-0007';
  v_fac uuid := '4530c7c8-bda0-4245-aa5d-d2f5d448a8bf';
  v_res uuid := '8ec1d317-2a36-4636-859d-0e7e197318a8';
  v_note uuid := '2c9f1d07-b3c4-5a4b-aeb6-a1b256914040';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B02) | Legacy Senior Care QB customer 61';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.7, "s": "2025-06-27", "e": "2025-09-25", "rt": "daily", "id": "d852101a-3739-5a5d-8309-ec0c7cc49938", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 61). MasterCare Recuperative; daily rate 202.70, 2025-06-27 to 2025-09-25. Ended; never billed by the CRM (fill-in B02)."}]'::jsonb;
  j_inv jsonb := '[{"grp": "mastercare_recuperative", "lf": false, "leg": "100935", "num": "100935-PH", "dt": "2025-07-09", "due": "2025-07-10", "ps": "2025-06-27", "pe": "2025-06-30", "tot": 808.28, "paid": 808.28, "wo": 0.0, "st": "paid", "qid": "1112", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100935 (id 1112), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "mastercare_recuperative", "lf": false, "leg": "100948", "num": "100948-PH", "dt": "2025-07-18", "due": "2025-09-01", "ps": "2025-07-01", "pe": "2025-07-31", "tot": 6283.7, "paid": 6283.7, "wo": 0.0, "st": "paid", "qid": "1126", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100948 (id 1126), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "mastercare_recuperative", "lf": false, "leg": "100976", "num": "100976-PH", "dt": "2025-08-22", "due": "2025-10-06", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 6283.7, "paid": 6283.7, "wo": 0.0, "st": "paid", "qid": "1239", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100976 (id 1239), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "mastercare_recuperative", "lf": false, "leg": "100990", "num": "100990-PH", "dt": "2025-09-25", "due": "2025-11-09", "ps": "2025-09-01", "pe": "2025-09-25", "tot": 5067.5, "paid": 5067.5, "wo": 0.0, "st": "paid", "qid": "1292", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100990 (id 1292), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100935-PH", "d": "Board & Care Services - MasterCare Recuperative, prorated 06/27/25-06/30/25, 4 days x 202.07", "ct": "room_and_board", "q": 1, "u": 808.28, "a": 808.28, "ps": "2025-06-27", "pe": "2025-06-30"}, {"num": "100948-PH", "d": "Board & Care Services - MasterCare Recuperative, 07/01/25-07/31/25, 31 days x 202.70", "ct": "room_and_board", "q": 1, "u": 6283.7, "a": 6283.7, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "100976-PH", "d": "Board & Care Services - MasterCare Recuperative, 08/01/25-08/31/25, 31 days x 202.70", "ct": "room_and_board", "q": 1, "u": 6283.7, "a": 6283.7, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "100990-PH", "d": "Board & Care Services - MasterCare Recuperative, final, 09/01/25-09/25/25 (recup expires), 25 days x 202.70", "ct": "room_and_board", "q": 1, "u": 5067.5, "a": 5067.5, "ps": "2025-09-01", "pe": "2025-09-25"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1157", "num": "100935-PH", "a": 808.28, "d": "2025-08-13", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to Legacy Senior Care (3746)"}, {"qb": "1658", "num": "100948-PH", "a": 6283.7, "d": "2026-01-16", "m": "ach", "ref": "", "n": "MasterCare ACH (QB reference \"Paid into Acct. 3746\"), deposited to Legacy Senior Care (3746)"}, {"qb": "1659", "num": "100976-PH", "a": 6283.7, "d": "2026-01-16", "m": "ach", "ref": "", "n": "MasterCare ACH (QB reference \"Paid into Acct. 3746\"), deposited to Legacy Senior Care (3746)"}, {"qb": "1657", "num": "100990-PH", "a": 5067.5, "d": "2026-01-16", "m": "ach", "ref": "", "n": "MasterCare ACH (QB reference \"Paid into Acct. 3746\"), deposited to Legacy Senior Care (3746)"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('2dcb75665bacc1ec56cbe5b20098cae4')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void), commas AND spaces ignored on both sides: the suffixed CRM number,
  -- the bare QB number (also as the prefix of a suffixed number) or either as legacy_qb_invoice_number.
  if exists (select 1 from accounting_invoice a, (select replace(replace(x.leg,',',''),' ','') leg, replace(replace(x.num,',',''),' ','') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(replace(coalesce(a.number,''),',',''),' ','') in (x.num, x.leg)
                    or split_part(replace(replace(coalesce(a.number,''),',',''),' ',''),'-',1) = x.leg
                    or replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (payer canonical; both private-pay aliases are one
  -- group), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa_x on pa_x.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(grp text, ps date, pe date)
             where a.resident_id=v_res and (case when pa_x.canonical in ('private_pay','private_pay_full_private_pay') then 'private' else pa_x.canonical end)=x.grp and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer already in the CRM'; end if;
  -- QB payment ids are per QuickBooks file, so the id is checked in this company (other LLCs' files reuse the same small ids);
  -- the CRM also keeps QB payment ids in reference_number for this person, so that is checked too
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and btrim(a.reference_number)=x.qb) then raise exception 'ABORT a CRM payment of this person carries a QB payment id of this block as its reference'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Senior Care (LLC-0007) - fill-in B02%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Senior Care (LLC-0007) - fill-in B02 (imported 12/22/2026)

Fill-in B02 (QB customer 61 MasterCare Recuperative). Added: MasterCare Recuperative 06/27/2025-09/25/2025 (100935, 100948, 100976, 100990; $18,443.18, MasterCare ACH; daily rate 202.07 in June, 202.70 from July; recuperative stay ended 09/25/2025). The CRM stay and assignment start 01/29/2026, so the 2025 home is inferred as the current home #27 (question LG-Q23). MasterCare Long-Term from 01/29/2026 is already in the CRM.',v_llc,false,'app_manager');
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi_x on pi_x.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pa_x on pa_x.id=a.payer_alias_id and (case when pa_x.canonical in ('private_pay','private_pay_full_private_pay') then 'private' else pa_x.canonical end)=(case when pi_x.canonical in ('private_pay','private_pay_full_private_pay') then 'private' else pi_x.canonical end) and true and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Senior Care (LLC-0007) - fill-in B02%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 18443.18 or (v_out->>'pay_total')::numeric <> 18443.18
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 18443.18 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 18443.18 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person PH committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person PH skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0007-P3-B02';
  v_llc text := 'LLC-0007';
  v_fac uuid := '4530c7c8-bda0-4245-aa5d-d2f5d448a8bf';
  v_res uuid := '04f8e544-3aac-420d-9687-795785ad018d';
  v_note uuid := '54042b47-845a-5ce1-b292-ec6c00f20613';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B02) | Legacy Senior Care QB customer 51';
  j_prof jsonb := '[{"pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "pn": "MasterCare Recuperative", "pt": "mastercare_recuperative", "bt": "recuperative", "rate": 202.07, "s": "2025-05-06", "e": "2025-06-24", "rt": "daily", "id": "c294abc4-2468-5671-bf7a-342a1ec9a678", "n": "Historical profile from QuickBooks legacy import (Legacy Senior Care, CRM LLC-0007, QB customer 51). MasterCare Recuperative; daily rate 202.07, 2025-05-06 to 2025-06-24. Ended; never billed by the CRM (fill-in B02)."}]'::jsonb;
  j_inv jsonb := '[{"grp": "mastercare_recuperative", "lf": false, "leg": "100904", "num": "100904-MF", "dt": "2025-05-14", "due": "2025-05-29", "ps": "2025-05-06", "pe": "2025-05-15", "tot": 2020.7, "paid": 2020.7, "wo": 0.0, "st": "paid", "qid": "884", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100904 (id 884), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "mastercare_recuperative", "lf": false, "leg": "100917", "num": "100917-MF", "dt": "2025-05-28", "due": "2025-06-10", "ps": "2025-05-16", "pe": "2025-05-31", "tot": 3233.12, "paid": 3233.12, "wo": 0.0, "st": "paid", "qid": "899", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100917 (id 899), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"grp": "mastercare_recuperative", "lf": false, "leg": "100925", "num": "100925-MF", "dt": "2025-06-16", "due": "2025-07-10", "ps": "2025-06-01", "pe": "2025-06-24", "tot": 4849.68, "paid": 4849.68, "wo": 0.0, "st": "paid", "qid": "922", "pk": "MCR", "pa": "4ed10c09-bb96-4097-a3a7-c1602e15a875", "cu": "e1714c99-35bc-4215-a5e0-0d79ea661e1a", "ln": "QB invoice 100925 (id 922), billed to MasterCare Recuperative, Legacy Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "100904-MF", "d": "Board & Care Services - MasterCare Recuperative, 05/06/25-05/15/25, 10 days x 202.07", "ct": "room_and_board", "q": 1, "u": 2020.7, "a": 2020.7, "ps": "2025-05-06", "pe": "2025-05-15"}, {"num": "100917-MF", "d": "Board & Care Services - MasterCare Recuperative, 05/16/25-05/31/25, 16 days x 202.07", "ct": "room_and_board", "q": 1, "u": 3233.12, "a": 3233.12, "ps": "2025-05-16", "pe": "2025-05-31"}, {"num": "100925-MF", "d": "Board & Care Services - MasterCare Recuperative, 06/01/25-06/15/25, 15 days x 202.07", "ct": "room_and_board", "q": 1, "u": 3031.05, "a": 3031.05, "ps": "2025-06-01", "pe": "2025-06-24"}, {"num": "100925-MF", "d": "Board & Care Services - MasterCare Recuperative, final, 06/16/25-06/24/25, 9 days x 202.07", "ct": "room_and_board", "q": 1, "u": 1818.63, "a": 1818.63, "ps": "2025-06-01", "pe": "2025-06-24"}]'::jsonb;
  j_pay jsonb := '[{"qb": "935", "num": "100904-MF", "a": 2020.7, "d": "2025-06-24", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to Legacy Senior Care (3746)"}, {"qb": "931", "num": "100917-MF", "a": 3233.12, "d": "2025-06-24", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to Legacy Senior Care (3746)"}, {"qb": "1253", "num": "100925-MF", "a": 4849.68, "d": "2025-08-13", "m": "ach", "ref": "", "n": "MasterCare ACH, deposited to Legacy Senior Care (3746)"}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('4cf894b37b3cc4a3442c6d55b572401d')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if (select count(*) from payer_alias where id in ('4ed10c09-bb96-4097-a3a7-c1602e15a875')) <> 1 or (select count(*) from accounting_customer where id in ('e1714c99-35bc-4215-a5e0-0d79ea661e1a')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every LLC, every status, incl. void), commas AND spaces ignored on both sides: the suffixed CRM number,
  -- the bare QB number (also as the prefix of a suffixed number) or either as legacy_qb_invoice_number.
  if exists (select 1 from accounting_invoice a, (select replace(replace(x.leg,',',''),' ','') leg, replace(replace(x.num,',',''),' ','') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (replace(replace(coalesce(a.number,''),',',''),' ','') in (x.num, x.leg)
                    or split_part(replace(replace(coalesce(a.number,''),',',''),' ',''),'-',1) = x.leg
                    or replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ','') in (x.leg, x.num))) then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (payer canonical; both private-pay aliases are one
  -- group), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa_x on pa_x.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(grp text, ps date, pe date)
             where a.resident_id=v_res and (case when pa_x.canonical in ('private_pay','private_pay_full_private_pay') then 'private' else pa_x.canonical end)=x.grp and coalesce(a.status,'')<>'void' and a.voided_at is null
               and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null
               and daterange(a.period_start,a.period_end,'[]') && daterange(x.ps,x.pe,'[]')
               and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer already in the CRM'; end if;
  -- QB payment ids are per QuickBooks file, so the id is checked in this company (other LLCs' files reuse the same small ids);
  -- the CRM also keeps QB payment ids in reference_number for this person, so that is checked too
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and btrim(a.reference_number)=x.qb) then raise exception 'ABORT a CRM payment of this person carries a QB payment id of this block as its reference'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Senior Care (LLC-0007) - fill-in B02%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Legacy Senior Care (LLC-0007) - fill-in B02 (imported 12/22/2026)

Fill-in B02 (QB customer 51, name spelled differently in QuickBooks, MasterCare Recuperative). Added: MasterCare Recuperative 05/06/2025-06/24/2025 (100904, 100917, 100925; $10,103.50, MasterCare ACH). Private pay and MasterCare Long-Term from 07/2025 are already in the CRM. Void $0 invoice 100940 skipped.',v_llc,false,'app_manager');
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi_x on pi_x.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pa_x on pa_x.id=a.payer_alias_id and (case when pa_x.canonical in ('private_pay','private_pay_full_private_pay') then 'private' else pa_x.canonical end)=(case when pi_x.canonical in ('private_pay','private_pay_full_private_pay') then 'private' else pi_x.canonical end) and true and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Legacy Senior Care (LLC-0007) - fill-in B02%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 10103.5 or (v_out->>'pay_total')::numeric <> 10103.5
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 10103.5 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 3
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 10103.5 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4ed10c09-bb96-4097-a3a7-c1602e15a875": 3}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person MF committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person MF skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
