-- QuickBooks legacy import, Abounding Peace Elderly Care (CRM LLC-0001). Batch QB-LEGACY-2026-12-LLC0001-P3-B11: NEW residents and FILL-IN.
-- Migration version stamp: placeholder, the committer picks it (later than the live ledger max).
-- NEW residents (no CRM record found under any spelling in any company): created INACTIVE (discharged / deceased) with placeholder
-- initials, date of birth 01/01/1901, a unique placeholder match key, one ended stay (not current) and nothing else; real names
-- are filled afterwards by one exact-id update (names_fill.PRIVATE.sql, not committed). Guards: id, placeholder key and the md5 of
-- the real name variants must all be free.
-- FILL-IN people ALREADY are CRM residents. Only QuickBooks invoices / payments the CRM does not have are added; no existing row is
-- changed or deleted, and no resident, assignment, bed, current stay or active billing profile is touched.
-- Each block checks the existing resident by fixed id AND name fingerprint (md5 of the lower-case name; no name is written here),
-- then adds ended historical billing profiles (never billed, recurring off), one internal note, and the missing invoices and
-- payments (llc_id LLC-0001), and for each NEW resident one closed LLC-0001 stay (is_current false):
--   person HK (NEW resident): 7 invoices $38,500.00 (7 lines), 7 payment rows $38,500.00, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person JA (NEW resident): 7 invoices $37,391.20 (12 lines), 7 payment rows $37,391.20, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person JLI (NEW resident): 6 invoices $28,335.48 (6 lines), 6 payment rows $28,335.48, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person LR (NEW resident): 7 invoices $26,268.59 (7 lines), 7 payment rows $26,268.59, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person JCA (NEW resident): 4 invoices $16,607.52 (4 lines), 4 payment rows $16,607.52, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person SL (NEW resident): 3 invoices $3,850.20 (6 lines), 5 payment rows $3,850.20, 0 write-offs $0.00, 2 ended profiles, 0 PNI rows, open balance $0.00.
--   person DW (NEW resident): 4 invoices $3,972.00 (4 lines), 4 payment rows $3,972.00, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.
--   person LM (NEW resident): 4 invoices $12,672.00 (4 lines), 4 payment rows $12,672.00, 0 write-offs $0.00, 1 ended profiles, 0 PNI rows, open balance $0.00.

-- Guards (each block is all-or-nothing): invoice number / bare QB number / legacy number in ANY company and ANY status (commas,
-- spaces, leading zeros ignored; only the listed rows of other people in other companies that share a QB number are exempt);
-- a CRM invoice of the same person, same payer TYPE (MasterCare / private pay) and an overlapping period (any company, not void; a missing, backwards or typo
-- period end counts as the period-start month); a payment of the person (any company, soft-deleted too) with the same check
-- number, or the same amount within 3 days; an existing QuickBooks payment id in LLC-0001 (as qb_payment_id, or as a reference
-- number; exact rows of other people exempt), or a payment with the same check reference and date; any post-check mismatch; and a checksum of every row the person already has (resident,
-- stays, profiles, invoices, lines, payments, PNI, notes, collection cases and efforts, assignments, bed-lease obligations)
-- taken before and after the block, which must match. The payment trigger payment_clears_collections_queue refreshes an open
-- collection case of the same person and payer; the block puts back last_activity_at, and balance_due only when the trigger's
-- recomputation equals an unchanged open balance (fixed restore from legacylane fix7). A failed block rolls back with a WARNING
-- (never fails the deploy; re-running writes nothing). Attribution: System. Nothing here bills, schedules or emails.
-- Proof: b11/migration.localproof.txt.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B11';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c';
  v_res uuid := '338cc043-40c0-5321-9f9f-33ab7515120d';
  v_note uuid := '7a0f16dd-fd0c-52db-ba67-b0268ead277f';
  v_stay uuid := '41070a93-da15-5b9e-aaf2-d5b2f95cc9e6';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B11) | Abounding Peace Elderly Care QB customer 8 (deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 5500.0, "s": "2023-01-02", "e": "2023-07-31", "rt": "monthly", "id": "065c5079-da9e-5e71-bebf-4a5549ce50f7", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 8 (deleted in QuickBooks)). Private Pay (Full Private Pay); monthly rate 5,500.00, 2023-01-02 to 2023-07-31. Ended; never billed by the CRM (piece B11)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "508000", "num": "508000-HK", "dt": "2023-01-02", "due": "2023-01-02", "ps": "2023-01-02", "pe": "2023-01-31", "tot": 5500.0, "paid": 5500.0, "wo": 0.0, "st": "paid", "qid": "38", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 508000 (id 38), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks service date 01/02/2023; billed the full $5,500.00 from the move-in day. Paid in full in QuickBooks."}, {"lf": false, "leg": "508001", "num": "508001-HK", "dt": "2023-01-21", "due": "2023-02-01", "ps": "2023-02-01", "pe": "2023-02-28", "tot": 5500.0, "paid": 5500.0, "wo": 0.0, "st": "paid", "qid": "40", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 508001 (id 40), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). Paid in full in QuickBooks."}, {"lf": false, "leg": "508002", "num": "508002-HK", "dt": "2023-02-21", "due": "2023-03-01", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 5500.0, "paid": 5500.0, "wo": 0.0, "st": "paid", "qid": "42", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 508002 (id 42), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). Paid in full in QuickBooks."}, {"lf": false, "leg": "508003", "num": "508003-HK", "dt": "2023-03-21", "due": "2023-04-01", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 5500.0, "paid": 5500.0, "wo": 0.0, "st": "paid", "qid": "44", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 508003 (id 44), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). Paid in full in QuickBooks."}, {"lf": false, "leg": "508004", "num": "508004-HK", "dt": "2023-05-01", "due": "2023-05-10", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 5500.0, "paid": 5500.0, "wo": 0.0, "st": "paid", "qid": "406", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 508004 (id 406), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks number \"508,004\" (entered in QuickBooks 08/09/2023). Paid the same day as the April invoice, by a second $5,500.00 payment. Paid in full in QuickBooks."}, {"lf": false, "leg": "523007", "num": "523007-HK", "dt": "2023-05-20", "due": "2023-06-10", "ps": "2023-06-01", "pe": "2023-06-30", "tot": 5500.0, "paid": 5500.0, "wo": 0.0, "st": "paid", "qid": "112", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 523007 (id 112), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). No service date in QuickBooks; placed in June 2023 by its due date. Paid in full in QuickBooks."}, {"lf": false, "leg": "5230008", "num": "5230008-HK", "dt": "2023-06-20", "due": "2023-07-10", "ps": "2023-07-01", "pe": "2023-07-31", "tot": 5500.0, "paid": 5500.0, "wo": 0.0, "st": "paid", "qid": "279", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 5230008 (id 279), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). Last invoice in QuickBooks (the August 2023 invoices 2904 and 221,086 are voided, $0.00). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "508000-HK", "d": "Board & Care Services - Private Pay (Full Private Pay), Jan 2023 (from the 01/02/2023 move-in)", "ct": "room_and_board", "q": 1, "u": 5500.0, "a": 5500.0, "ps": "2023-01-02", "pe": "2023-01-31"}, {"num": "508001-HK", "d": "Board & Care Services - Private Pay (Full Private Pay), Feb 2023", "ct": "room_and_board", "q": 1, "u": 5500.0, "a": 5500.0, "ps": "2023-02-01", "pe": "2023-02-28"}, {"num": "508002-HK", "d": "Board & Care Services - Private Pay (Full Private Pay), Mar 2023", "ct": "room_and_board", "q": 1, "u": 5500.0, "a": 5500.0, "ps": "2023-03-01", "pe": "2023-03-31"}, {"num": "508003-HK", "d": "Board & Care Services - Private Pay (Full Private Pay), Apr 2023", "ct": "room_and_board", "q": 1, "u": 5500.0, "a": 5500.0, "ps": "2023-04-01", "pe": "2023-04-30"}, {"num": "508004-HK", "d": "Board & Care Services - Private Pay (Full Private Pay), May 2023", "ct": "room_and_board", "q": 1, "u": 5500.0, "a": 5500.0, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "523007-HK", "d": "Board & Care Services - Private Pay (Full Private Pay), June 2023", "ct": "room_and_board", "q": 1, "u": 5500.0, "a": 5500.0, "ps": "2023-06-01", "pe": "2023-06-30"}, {"num": "5230008-HK", "d": "Board & Care Services - Private Pay (Full Private Pay), Jul 2023", "ct": "room_and_board", "q": 1, "u": 5500.0, "a": 5500.0, "ps": "2023-07-01", "pe": "2023-07-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "39", "num": "508000-HK", "a": 5500.0, "d": "2023-01-17", "m": "ach", "ref": "", "n": "QuickBooks payment 39, method EFT, recorded to \"DO NOT USE - Payments to deposit\".", "qt": 5500.0}, {"qb": "41", "num": "508001-HK", "a": 5500.0, "d": "2023-01-21", "m": "ach", "ref": "", "n": "QuickBooks payment 41, method EFT, recorded to \"DO NOT USE - Payments to deposit\".", "qt": 5500.0}, {"qb": "43", "num": "508002-HK", "a": 5500.0, "d": "2023-03-10", "m": "ach", "ref": "2892", "n": "QuickBooks payment 43, method EFT 2892, recorded to \"DO NOT USE - Payments to deposit\".", "qt": 5500.0}, {"qb": "149", "num": "508003-HK", "a": 5500.0, "d": "2023-05-15", "m": "ach", "ref": "", "n": "QuickBooks payment 149, method none named in QuickBooks (recorded as ACH), recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 5500.0}, {"qb": "407", "num": "508004-HK", "a": 5500.0, "d": "2023-05-15", "m": "check", "ref": "2895", "n": "QuickBooks payment 407, method check 2895, recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 5500.0}, {"qb": "292", "num": "523007-HK", "a": 5500.0, "d": "2023-06-16", "m": "ach", "ref": "", "n": "QuickBooks payment 292, method none named in QuickBooks (recorded as ACH), recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 5500.0}, {"qb": "378", "num": "5230008-HK", "a": 5500.0, "d": "2023-07-12", "m": "check", "ref": "", "n": "QuickBooks payment 378, method check, recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 5500.0}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='hx.|kx.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('aa0d0fe90184e480165188ad0303c301','40ee8a6e73cc13f305b22e49e9b50c0c')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id in (v_stay, v_stay2)) then raise exception 'ABORT stay id already exists'; end if;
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
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0001; a LLC-0001 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0001 payment or a payment of this person with the
  -- same check / reference number and date; and any payment of this person (any company, soft-deleted too, not this batch) with the
  -- same check number, or the same amount within 3 days (catches one keyed by hand with no QuickBooks id or reference).
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res) and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text) where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3))) then raise exception 'ABORT a payment of this person with the same check number, or the same amount within 3 days, exists'; end if;
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Hx.', 'Kx.', '1901-01-01', 'hx.|kx.|1901-01-01', 'discharged', v_llc, '2023-01-02', '2023-07-31', 'Former resident, created from the QuickBooks legacy import (Abounding Peace Elderly Care). QuickBooks notes: admitted 01/02/2023, private room $5,500 a month, home #20 (5490 Enrico Blvd). No move-out date in QuickBooks: the stay ends with the last month billed (July 2023; the August invoices are voided). Date of birth not in QuickBooks (01/01/1901 placeholder).', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2023-01-02', '2023-07-31', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001). QuickBooks notes: admitted 01/02/2023, private room $5,500 a month, home #20 (5490 Enrico Blvd). No move-out date in QuickBooks: the stay ends with the last month billed (July 2023; the August invoices are voided). Date of birth not in QuickBooks (01/01/1901 placeholder).');
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11 (imported 12/22/2026)

NEW resident B11 (Abounding Peace QuickBooks customer 8). Added: private pay January to July 2023 (7 invoices, $38,500.00, all paid). Move-out date and date of birth not recorded in QuickBooks (stay ends 07/31/2023, the last month billed).',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 7 or (v_out->>'inv_total')::numeric <> 38500.0 or (v_out->>'pay_total')::numeric <> 38500.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 38500.0 or (v_out->>'line_count')::int <> 7 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2023-01-02'::date,'2023-07-31'::date,v_llc,v_fac,false)
     or jsonb_typeof(v_out->'new_stay2') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 38500.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 7}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person HK committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person HK skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B11';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c';
  v_res uuid := '2021840c-7223-519b-8126-a1913cbfe5f4';
  v_note uuid := 'a97cb521-450c-5d5b-a070-b8ad6a4632a9';
  v_stay uuid := '69eb5e0b-e732-5730-9aeb-a1a74ff1618b';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B11) | Abounding Peace Elderly Care QB customer 48 (deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 6000.0, "s": "2023-08-08", "e": "2024-02-29", "rt": "monthly", "id": "f974172d-6adc-58f6-bb82-d11af68e6b91", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 48 (deleted in QuickBooks)). Kaiser; monthly rate 6,000.00, 2023-08-08 to 2024-02-29. Ended; never billed by the CRM (piece B11)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "01100020", "num": "01100020-JA", "dt": "2023-08-31", "due": "2023-10-15", "ps": "2023-08-08", "pe": "2023-08-31", "tot": 6000.0, "paid": 6000.0, "wo": 0.0, "st": "paid", "qid": "655", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 01100020 (id 655), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B11). Billed the full $6,000.00 in QuickBooks for the month of the 08/08/2023 move-in. Paid in full in QuickBooks."}, {"lf": false, "leg": "01100021", "num": "01100021-JA", "dt": "2023-09-30", "due": "2023-11-15", "ps": "2023-09-01", "pe": "2023-09-30", "tot": 5865.0, "paid": 5865.0, "wo": 0.0, "st": "paid", "qid": "656", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 01100021 (id 656), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B11). $6,000.00 less a $135.00 early payment fee line, as in QuickBooks. Paid in full in QuickBooks."}, {"lf": false, "leg": "01100023", "num": "01100023-JA", "dt": "2023-10-31", "due": "2023-11-15", "ps": "2023-10-01", "pe": "2023-10-31", "tot": 6000.0, "paid": 6000.0, "wo": 0.0, "st": "paid", "qid": "529", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 01100023 (id 529), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B11). Paid in full in QuickBooks."}, {"lf": false, "leg": "01100024", "num": "01100024-JA", "dt": "2023-12-12", "due": "2024-01-11", "ps": "2023-11-01", "pe": "2023-11-30", "tot": 5865.0, "paid": 5865.0, "wo": 0.0, "st": "paid", "qid": "737", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 01100024 (id 737), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks memo \"November\". $6,000.00 less a $135.00 early payment fee line. Paid in full in QuickBooks."}, {"lf": false, "leg": "12103", "num": "12103-JA", "dt": "2023-12-13", "due": "2024-01-12", "ps": "2023-12-01", "pe": "2023-12-31", "tot": 5880.0, "paid": 5880.0, "wo": 0.0, "st": "paid", "qid": "1563", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 12103 (id 1563), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks memo \"Nov - Dec\"; placed in December 2023 (see the import report). $6,000.00 less a $120.00 early payment fee line. Paid in full in QuickBooks."}, {"lf": false, "leg": "12104", "num": "12104-JA", "dt": "2024-01-12", "due": "2024-02-11", "ps": "2024-01-01", "pe": "2024-01-31", "tot": 4508.0, "paid": 4508.0, "wo": 0.0, "st": "paid", "qid": "1564", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 12104 (id 1564), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks memo \"Dec - Jan\"; placed in January 2024 (new $5,000.00 rate less $400.00, matching the 01/01-01/03/2024 leave in the QuickBooks notes). $4,600.00 less a $92.00 early payment fee line. Paid in full in QuickBooks."}, {"lf": false, "leg": "12105", "num": "12105-JA", "dt": "2024-02-10", "due": "2024-03-11", "ps": "2024-02-01", "pe": "2024-02-29", "tot": 3273.2, "paid": 3273.2, "wo": 0.0, "st": "paid", "qid": "1565", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 12105 (id 1565), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks memo \"Jan - February\"; placed in February 2024 (part month, about 20 days at $5,000.00). $3,340.00 less a $66.80 early payment fee line. Last invoice in QuickBooks. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "01100020-JA", "d": "Board & Care Services - Kaiser, Aug 2023 (from the 08/08/2023 move-in)", "ct": "room_and_board", "q": 1, "u": 6000.0, "a": 6000.0, "ps": "2023-08-08", "pe": "2023-08-31"}, {"num": "01100021-JA", "d": "Board & Care Services - Kaiser, Sep 2023", "ct": "room_and_board", "q": 1, "u": 6000.0, "a": 6000.0, "ps": "2023-09-01", "pe": "2023-09-30"}, {"num": "01100021-JA", "d": "Early payment fee (QuickBooks discount line)", "ct": "credit", "q": 1, "u": -135.0, "a": -135.0, "ps": "2023-09-01", "pe": "2023-09-30"}, {"num": "01100023-JA", "d": "Board & Care Services - Kaiser, Oct 2023", "ct": "room_and_board", "q": 1, "u": 6000.0, "a": 6000.0, "ps": "2023-10-01", "pe": "2023-10-31"}, {"num": "01100024-JA", "d": "Board & Care Services - Kaiser, Nov 2023", "ct": "room_and_board", "q": 1, "u": 6000.0, "a": 6000.0, "ps": "2023-11-01", "pe": "2023-11-30"}, {"num": "01100024-JA", "d": "Early payment fee (QuickBooks discount line)", "ct": "credit", "q": 1, "u": -135.0, "a": -135.0, "ps": "2023-11-01", "pe": "2023-11-30"}, {"num": "12103-JA", "d": "Board & Care Services - Kaiser, Dec 2023", "ct": "room_and_board", "q": 1, "u": 6000.0, "a": 6000.0, "ps": "2023-12-01", "pe": "2023-12-31"}, {"num": "12103-JA", "d": "Early payment fee (QuickBooks discount line)", "ct": "credit", "q": 1, "u": -120.0, "a": -120.0, "ps": "2023-12-01", "pe": "2023-12-31"}, {"num": "12104-JA", "d": "Board & Care Services - Kaiser, Jan 2024", "ct": "room_and_board", "q": 1, "u": 4600.0, "a": 4600.0, "ps": "2024-01-01", "pe": "2024-01-31"}, {"num": "12104-JA", "d": "Early payment fee (QuickBooks discount line)", "ct": "credit", "q": 1, "u": -92.0, "a": -92.0, "ps": "2024-01-01", "pe": "2024-01-31"}, {"num": "12105-JA", "d": "Board & Care Services - Kaiser, Feb 2024 (part month)", "ct": "room_and_board", "q": 1, "u": 3340.0, "a": 3340.0, "ps": "2024-02-01", "pe": "2024-02-29"}, {"num": "12105-JA", "d": "Early payment fee (QuickBooks discount line)", "ct": "credit", "q": 1, "u": -66.8, "a": -66.8, "ps": "2024-02-01", "pe": "2024-02-29"}]'::jsonb;
  j_pay jsonb := '[{"qb": "688", "num": "01100020-JA", "a": 6000.0, "d": "2023-10-04", "m": "check", "ref": "23274541", "n": "QuickBooks payment 688, method check 23274541, recorded to Undeposited Funds (account since deleted in QuickBooks). QuickBooks memo: \"Already paid\".", "qt": 6000.0}, {"qb": "1078", "num": "01100021-JA", "a": 5865.0, "d": "2024-01-30", "m": "check", "ref": "23666179", "n": "QuickBooks payment 1078, method check 23666179, deposited to WF Checking (x2233) (QuickBooks payment total $11,730.00; $5,865.00 applied to this invoice).", "qt": 11730.0}, {"qb": "1038", "num": "01100023-JA", "a": 6000.0, "d": "2024-01-22", "m": "check", "ref": "0023639809", "n": "QuickBooks payment 1038, method check 0023639809, deposited to WF Checking (x2233). QuickBooks memo: \"1100023 Preferred payment is ACH.\".", "qt": 6000.0}, {"qb": "1078", "num": "01100024-JA", "a": 5865.0, "d": "2024-01-30", "m": "check", "ref": "23666179", "n": "QuickBooks payment 1078, method check 23666179, deposited to WF Checking (x2233) (QuickBooks payment total $11,730.00; $5,865.00 applied to this invoice).", "qt": 11730.0}, {"qb": "1568", "num": "12103-JA", "a": 5880.0, "d": "2024-04-09", "m": "check", "ref": "23898066", "n": "QuickBooks payment 1568, method check 23898066, deposited to WF Checking (x2233) (QuickBooks payment total $13,661.20; $5,880.00 applied to this invoice).", "qt": 13661.2}, {"qb": "1568", "num": "12104-JA", "a": 4508.0, "d": "2024-04-09", "m": "check", "ref": "23898066", "n": "QuickBooks payment 1568, method check 23898066, deposited to WF Checking (x2233) (QuickBooks payment total $13,661.20; $4,508.00 applied to this invoice).", "qt": 13661.2}, {"qb": "1568", "num": "12105-JA", "a": 3273.2, "d": "2024-04-09", "m": "check", "ref": "23898066", "n": "QuickBooks payment 1568, method check 23898066, deposited to WF Checking (x2233) (QuickBooks payment total $13,661.20; $3,273.20 applied to this invoice).", "qt": 13661.2}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='jv.|av.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('4ecec886723690348e48714f142f14e0','5eec12f01948da42f016d72328a53da5')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id in (v_stay, v_stay2)) then raise exception 'ABORT stay id already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a')) <> 1 or (select count(*) from accounting_customer where id in ('71c5d3b9-dbe0-4558-933e-50aaeca8dcb0')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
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
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0001; a LLC-0001 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0001 payment or a payment of this person with the
  -- same check / reference number and date; and any payment of this person (any company, soft-deleted too, not this batch) with the
  -- same check number, or the same amount within 3 days (catches one keyed by hand with no QuickBooks id or reference).
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0') and a.id not in ('263cca73-60b0-4196-abad-4a4196bb0a3d','c671516f-8f19-464e-9246-992bdaf314e9','31faa458-fcf2-4a34-b77c-7d966b5e0d9f','6f2adda2-a24b-4233-a1f8-1e473693dd20')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res) and a.import_batch_id is distinct from v_batch and a.id not in ('263cca73-60b0-4196-abad-4a4196bb0a3d','c671516f-8f19-464e-9246-992bdaf314e9','31faa458-fcf2-4a34-b77c-7d966b5e0d9f','6f2adda2-a24b-4233-a1f8-1e473693dd20')) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text) where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3))) then raise exception 'ABORT a payment of this person with the same check number, or the same amount within 3 days, exists'; end if;
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Jv.', 'Av.', '1901-01-01', 'jv.|av.|1901-01-01', 'discharged', v_llc, '2023-08-08', '2024-02-29', 'Former resident, created from the QuickBooks legacy import (Abounding Peace Elderly Care). QuickBooks notes: Kaiser placement from 08/08/2023 ("for 3 months"), $6,000 a month, $5,000 from 01/01/2024, leave 01/01-01/03/2024, home #20 (5490 Enrico Blvd). No move-out date in QuickBooks: the stay ends with the last month billed (February 2024, a part month). Date of birth not in QuickBooks (01/01/1901 placeholder).', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2023-08-08', '2024-02-29', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001). QuickBooks notes: Kaiser placement from 08/08/2023 ("for 3 months"), $6,000 a month, $5,000 from 01/01/2024, leave 01/01-01/03/2024, home #20 (5490 Enrico Blvd). No move-out date in QuickBooks: the stay ends with the last month billed (February 2024, a part month). Date of birth not in QuickBooks (01/01/1901 placeholder).');
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11 (imported 12/22/2026)

NEW resident B11 (Abounding Peace QuickBooks customer 48, Kaiser). Added: Kaiser August 2023 to February 2024 (7 invoices, $37,391.20 after $548.80 of early payment fee lines, all paid by Kaiser). Rate $6,000 a month, $5,000 from 01/01/2024 (the ended profile carries $6,000). QuickBooks memos name two-month spans ("Nov - Dec", "Dec - Jan", "Jan - February"); the invoices are placed in calendar months (see the import report). Move-out date and date of birth not recorded in QuickBooks.',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 7 or (v_out->>'inv_total')::numeric <> 37391.2 or (v_out->>'pay_total')::numeric <> 37391.2
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 37391.2 or (v_out->>'line_count')::int <> 12 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2023-08-08'::date,'2024-02-29'::date,v_llc,v_fac,false)
     or jsonb_typeof(v_out->'new_stay2') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 37391.2 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"2d94da69-57c0-42bd-a873-bae3f88a132a": 7}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JA committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JA skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B11';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'df1ccc79-5604-445d-b804-bdac3b56adc7';
  v_res uuid := 'b5af2325-8514-562e-8c60-81615ffe6344';
  v_note uuid := 'd436cb50-6f6e-504d-8182-20fe79aa7cef';
  v_stay uuid := '6086411e-d9be-5b57-820c-c0a732ac359c';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B11) | Abounding Peace Elderly Care QB customer 37 (deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4800.0, "s": "2023-06-07", "e": "2024-01-28", "rt": "monthly", "id": "b781ae09-b3ed-5cb9-a5ce-b7e29d4cfca9", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 37 (deleted in QuickBooks)). Private Pay (Full Private Pay); monthly rate 4,800.00, 2023-06-07 to 2024-01-28. Ended; never billed by the CRM (piece B11)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "221102", "num": "221102-JLI", "dt": "2023-07-20", "due": "2023-08-10", "ps": "2023-08-01", "pe": "2023-08-31", "tot": 4800.0, "paid": 4800.0, "wo": 0.0, "st": "paid", "qid": "365", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 221102 (id 365), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). Paid in full in QuickBooks."}, {"lf": false, "leg": "508007", "num": "508007-JLI", "dt": "2023-08-24", "due": "2023-09-10", "ps": "2023-09-01", "pe": "2023-09-30", "tot": 4800.0, "paid": 4800.0, "wo": 0.0, "st": "paid", "qid": "412", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 508007 (id 412), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks number \"508,007\". Paid in full in QuickBooks."}, {"lf": false, "leg": "221186", "num": "221186-JLI", "dt": "2023-09-20", "due": "2023-10-10", "ps": "2023-10-01", "pe": "2023-10-31", "tot": 4800.0, "paid": 4800.0, "wo": 0.0, "st": "paid", "qid": "468", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 221186 (id 468), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). Paid in full in QuickBooks."}, {"lf": false, "leg": "100022", "num": "100022-JLI", "dt": "2023-10-26", "due": "2023-11-10", "ps": "2023-11-01", "pe": "2023-11-30", "tot": 4800.0, "paid": 4800.0, "wo": 0.0, "st": "paid", "qid": "537", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100022 (id 537), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). Paid in full in QuickBooks."}, {"lf": false, "leg": "1171030", "num": "1171030-JLI", "dt": "2023-11-27", "due": "2023-12-11", "ps": "2023-12-01", "pe": "2023-12-31", "tot": 4800.0, "paid": 4800.0, "wo": 0.0, "st": "paid", "qid": "616", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1171030 (id 616), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). Paid in full in QuickBooks."}, {"lf": false, "leg": "418017", "num": "418017-JLI", "dt": "2023-12-20", "due": "2024-01-10", "ps": "2024-01-01", "pe": "2024-01-28", "tot": 4335.48, "paid": 4335.48, "wo": 0.0, "st": "paid", "qid": "750", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 418017 (id 750), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks number \"418,017\", memo \"Moved out jan 28th\". Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "221102-JLI", "d": "Board & Care Services - Private Pay (Full Private Pay), Aug 2023", "ct": "room_and_board", "q": 1, "u": 4800.0, "a": 4800.0, "ps": "2023-08-01", "pe": "2023-08-31"}, {"num": "508007-JLI", "d": "Board & Care Services - Private Pay (Full Private Pay), Sep 2023", "ct": "room_and_board", "q": 1, "u": 4800.0, "a": 4800.0, "ps": "2023-09-01", "pe": "2023-09-30"}, {"num": "221186-JLI", "d": "Board & Care Services - Private Pay (Full Private Pay), Oct 2023", "ct": "room_and_board", "q": 1, "u": 4800.0, "a": 4800.0, "ps": "2023-10-01", "pe": "2023-10-31"}, {"num": "100022-JLI", "d": "Board & Care Services - Private Pay (Full Private Pay), Nov 2023", "ct": "room_and_board", "q": 1, "u": 4800.0, "a": 4800.0, "ps": "2023-11-01", "pe": "2023-11-30"}, {"num": "1171030-JLI", "d": "Board & Care Services - Private Pay (Full Private Pay), Dec 2023", "ct": "room_and_board", "q": 1, "u": 4800.0, "a": 4800.0, "ps": "2023-12-01", "pe": "2023-12-31"}, {"num": "418017-JLI", "d": "Board & Care Services - Private Pay (Full Private Pay), Jan 1-28 2024 (moved out 01/28/2024)", "ct": "room_and_board", "q": 1, "u": 4335.48, "a": 4335.48, "ps": "2024-01-01", "pe": "2024-01-28"}]'::jsonb;
  j_pay jsonb := '[{"qb": "391", "num": "221102-JLI", "a": 4800.0, "d": "2023-08-01", "m": "check", "ref": "187", "n": "QuickBooks payment 391, method check 187, recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 4800.0}, {"qb": "452", "num": "508007-JLI", "a": 4800.0, "d": "2023-08-30", "m": "check", "ref": "188", "n": "QuickBooks payment 452, method check 188, recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 4800.0}, {"qb": "520", "num": "221186-JLI", "a": 4800.0, "d": "2023-10-03", "m": "check", "ref": "189", "n": "QuickBooks payment 520, method check 189, recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 4800.0}, {"qb": "609", "num": "100022-JLI", "a": 4800.0, "d": "2023-11-08", "m": "check", "ref": "190", "n": "QuickBooks payment 609, method check 190, deposited to WF Checking (x2233).", "qt": 4800.0}, {"qb": "938", "num": "1171030-JLI", "a": 4800.0, "d": "2024-01-04", "m": "check", "ref": "191", "n": "QuickBooks payment 938, method check 191, deposited to WF Checking (x2233).", "qt": 4800.0}, {"qb": "966", "num": "418017-JLI", "a": 4335.48, "d": "2024-01-10", "m": "check", "ref": "2270", "n": "QuickBooks payment 966, method check 2270, deposited to WF Checking (x2233) (QuickBooks payment total $4,800.00; $4,335.48 applied to this invoice). The other $464.52 of this payment went to the 2025 QuickBooks \"clearing overpayment\" invoice 154822, not imported (an overpayment kept by the company).", "qt": 4800.0}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='jj.|lq.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('85c4532a346fa324289bfd43fe83a5e2','b7d09a8bed51f36053a8cb4b8a0f0351','b7d09a8bed51f36053a8cb4b8a0f0351')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id in (v_stay, v_stay2)) then raise exception 'ABORT stay id already exists'; end if;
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
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0001; a LLC-0001 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0001 payment or a payment of this person with the
  -- same check / reference number and date; and any payment of this person (any company, soft-deleted too, not this batch) with the
  -- same check number, or the same amount within 3 days (catches one keyed by hand with no QuickBooks id or reference).
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0') and a.id not in ('79f5ff21-9375-444e-b9e4-6a79a5e62067') and not (a.import_batch_id='QB-LEGACY-2026-12-LLC0001-P3-B10' and a.resident_id='fcf0ebe7-3ce9-528a-b998-dc60e8987961' and a.reference_number='520' and a.payment_date='2024-02-16' and a.amount=3000.00)) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res) and a.import_batch_id is distinct from v_batch and a.id not in ('79f5ff21-9375-444e-b9e4-6a79a5e62067') and not (a.import_batch_id='QB-LEGACY-2026-12-LLC0001-P3-B10' and a.resident_id='fcf0ebe7-3ce9-528a-b998-dc60e8987961' and a.reference_number='520' and a.payment_date='2024-02-16' and a.amount=3000.00)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text) where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3))) then raise exception 'ABORT a payment of this person with the same check number, or the same amount within 3 days, exists'; end if;
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Jj.', 'Lq.', '1901-01-01', 'jj.|lq.|1901-01-01', 'discharged', v_llc, '2023-06-07', '2024-01-28', 'Former resident, created from the QuickBooks legacy import (Abounding Peace Elderly Care). QuickBooks notes: admitted 06/07/2023, private room $4,800 a month, home #5 (10339 Sagres Way); moved out 01/28/2024 (QuickBooks invoice memo). Date of birth not in QuickBooks (01/01/1901 placeholder).', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2023-06-07', '2024-01-28', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001). QuickBooks notes: admitted 06/07/2023, private room $4,800 a month, home #5 (10339 Sagres Way); moved out 01/28/2024 (QuickBooks invoice memo). Date of birth not in QuickBooks (01/01/1901 placeholder).');
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11 (imported 12/22/2026)

NEW resident B11 (Abounding Peace QuickBooks customer 37). Added: private pay August 2023 to January 2024 (6 invoices, $28,335.48, all paid). June and July 2023 are $0.00 invoices in QuickBooks marked paid ("554,001" June prorated $3,840 paid by deposit, "554,002" July $4,800): not imported. $464.52 of the last check was an overpayment, booked in QuickBooks in 2025 as a clearing invoice: not imported.',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 6 or (v_out->>'inv_total')::numeric <> 28335.48 or (v_out->>'pay_total')::numeric <> 28335.48
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 28335.48 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 6
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2023-06-07'::date,'2024-01-28'::date,v_llc,v_fac,false)
     or jsonb_typeof(v_out->'new_stay2') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 28335.48 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 6}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JLI committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JLI skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B11';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'edb9aad7-684d-4a6a-bbda-0fe854d9a463';
  v_res uuid := 'aaeec8a7-626a-5677-9b5a-2aba521f8c39';
  v_note uuid := '0202fb58-74db-59b0-86b1-c6a7769dbc2f';
  v_stay uuid := '54f3f51a-c7c6-57f5-8b2c-bddeb2556809';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B11) | Abounding Peace Elderly Care QB customer 26 (deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "pn": "Dignity Health", "pt": "other", "bt": "other", "rate": 3823.23, "s": "2020-01-14", "e": "2023-08-31", "rt": "monthly", "id": "38a120ea-1cfd-5221-9e38-d8461c6d3692", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 26 (deleted in QuickBooks)). Dignity Health; monthly rate 3,823.23, 2020-01-14 to 2023-08-31. Ended; never billed by the CRM (piece B11)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1139012", "num": "1139012-LR", "dt": "2023-01-31", "due": "2023-01-31", "ps": "2023-01-01", "pe": "2023-01-31", "tot": 3823.23, "paid": 3823.23, "wo": 0.0, "st": "paid", "qid": "156", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1139012 (id 156), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks number \"1,139,012\". Paid in full in QuickBooks."}, {"lf": false, "leg": "1139013", "num": "1139013-LR", "dt": "2023-02-28", "due": "2023-02-28", "ps": "2023-02-01", "pe": "2023-02-28", "tot": 3453.0, "paid": 3453.0, "wo": 0.0, "st": "paid", "qid": "158", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1139013 (id 158), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks number \"1,139,013\". Paid in full in QuickBooks."}, {"lf": false, "leg": "1139014", "num": "1139014-LR", "dt": "2023-03-31", "due": "2023-04-30", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 3823.23, "paid": 3823.23, "wo": 0.0, "st": "paid", "qid": "160", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1139014 (id 160), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks number \"1,139,014\". Paid in full in QuickBooks."}, {"lf": false, "leg": "1139015", "num": "1139015-LR", "dt": "2023-04-30", "due": "2023-05-30", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 3699.9, "paid": 3699.9, "wo": 0.0, "st": "paid", "qid": "161", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1139015 (id 161), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks number \"1,139,015\". Paid in full in QuickBooks."}, {"lf": false, "leg": "1139016", "num": "1139016-LR", "dt": "2023-05-31", "due": "2023-06-30", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 3823.23, "paid": 3823.23, "wo": 0.0, "st": "paid", "qid": "162", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1139016 (id 162), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks number \"1,139,016\". Paid in full in QuickBooks."}, {"lf": false, "leg": "1139018R1", "num": "1139018R1-LR", "dt": "2023-08-01", "due": "2023-08-31", "ps": "2023-07-01", "pe": "2023-07-31", "tot": 3823.0, "paid": 3823.0, "wo": 0.0, "st": "paid", "qid": "347", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1139018R1 (id 347), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks number \"1,139,018R1\", for July 2023. June 2023 was not billed in QuickBooks (invoice \"526.013\" is $0.00). Paid in full in QuickBooks."}, {"lf": false, "leg": "1139019", "num": "1139019-LR", "dt": "2023-09-01", "due": "2023-09-16", "ps": "2023-08-01", "pe": "2023-08-31", "tot": 3823.0, "paid": 3823.0, "wo": 0.0, "st": "paid", "qid": "413", "pk": "DIG", "pa": "66666666-7777-4888-8999-aaaaaaaaaaaa", "cu": "11111111-2222-4333-8444-555555555555", "ln": "QB invoice 1139019 (id 413), billed to Dignity Health, Abounding Peace Elderly Care QuickBooks (piece B11). For August 2023. Last billed invoice in QuickBooks (the September and October invoices 221187 and 100023 are $0.00). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1139012-LR", "d": "Board & Care Services - Dignity Health, Jan 2023 (31 days at $123.33)", "ct": "room_and_board", "q": 1, "u": 3823.23, "a": 3823.23, "ps": "2023-01-01", "pe": "2023-01-31"}, {"num": "1139013-LR", "d": "Board & Care Services - Dignity Health, Feb 2023 (28 days)", "ct": "room_and_board", "q": 1, "u": 3453.0, "a": 3453.0, "ps": "2023-02-01", "pe": "2023-02-28"}, {"num": "1139014-LR", "d": "Board & Care Services - Dignity Health, Mar 2023 (31 days at $123.33)", "ct": "room_and_board", "q": 1, "u": 3823.23, "a": 3823.23, "ps": "2023-03-01", "pe": "2023-03-31"}, {"num": "1139015-LR", "d": "Board & Care Services - Dignity Health, Apr 2023 (30 days at $123.33)", "ct": "room_and_board", "q": 1, "u": 3699.9, "a": 3699.9, "ps": "2023-04-01", "pe": "2023-04-30"}, {"num": "1139016-LR", "d": "Board & Care Services - Dignity Health, May 2023 (31 days at $123.33)", "ct": "room_and_board", "q": 1, "u": 3823.23, "a": 3823.23, "ps": "2023-05-01", "pe": "2023-05-31"}, {"num": "1139018R1-LR", "d": "Board & Care Services - Dignity Health, Jul 2023", "ct": "room_and_board", "q": 1, "u": 3823.0, "a": 3823.0, "ps": "2023-07-01", "pe": "2023-07-31"}, {"num": "1139019-LR", "d": "Board & Care Services - Dignity Health, Aug 2023", "ct": "room_and_board", "q": 1, "u": 3823.0, "a": 3823.0, "ps": "2023-08-01", "pe": "2023-08-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "157", "num": "1139012-LR", "a": 3823.23, "d": "2023-03-29", "m": "ach", "ref": "", "n": "QuickBooks payment 157, method none named in QuickBooks (recorded as ACH), recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 3823.23}, {"qb": "159", "num": "1139013-LR", "a": 3453.0, "d": "2023-03-29", "m": "ach", "ref": "", "n": "QuickBooks payment 159, method none named in QuickBooks (recorded as ACH), recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 3453.0}, {"qb": "337", "num": "1139014-LR", "a": 3823.23, "d": "2023-07-12", "m": "ach", "ref": "", "n": "QuickBooks payment 337, method none named in QuickBooks (recorded as ACH), recorded to Undeposited Funds (account since deleted in QuickBooks) (QuickBooks payment total $11,346.36; $3,823.23 applied to this invoice).", "qt": 11346.36}, {"qb": "337", "num": "1139015-LR", "a": 3699.9, "d": "2023-07-12", "m": "ach", "ref": "", "n": "QuickBooks payment 337, method none named in QuickBooks (recorded as ACH), recorded to Undeposited Funds (account since deleted in QuickBooks) (QuickBooks payment total $11,346.36; $3,699.90 applied to this invoice).", "qt": 11346.36}, {"qb": "337", "num": "1139016-LR", "a": 3823.23, "d": "2023-07-12", "m": "ach", "ref": "", "n": "QuickBooks payment 337, method none named in QuickBooks (recorded as ACH), recorded to Undeposited Funds (account since deleted in QuickBooks) (QuickBooks payment total $11,346.36; $3,823.23 applied to this invoice).", "qt": 11346.36}, {"qb": "640", "num": "1139018R1-LR", "a": 3823.0, "d": "2023-11-22", "m": "ach", "ref": "", "n": "QuickBooks payment 640, method EFT, recorded to \"DO NOT USE - Payments to deposit\". Bank-feed transfer 852 (11/22/2023, $3,823.23, \"DIGNITY HEALTH AP PAYMENT\") is the matching bank deposit ($0.23 more than the invoice).", "qt": 3823.0}, {"qb": "604", "num": "1139019-LR", "a": 3823.0, "d": "2023-11-08", "m": "ach", "ref": "", "n": "QuickBooks payment 604, method none named in QuickBooks (recorded as ACH), recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 3823.0}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='lv.|rv.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('a7f838be92d52f2748874841ce80198b','4b9eff706c01fd8808e9ad177fadfeec')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id in (v_stay, v_stay2)) then raise exception 'ABORT stay id already exists'; end if;
  if (select count(*) from payer_alias where id in ('66666666-7777-4888-8999-aaaaaaaaaaaa')) <> 1 or (select count(*) from accounting_customer where id in ('11111111-2222-4333-8444-555555555555')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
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
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0001; a LLC-0001 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0001 payment or a payment of this person with the
  -- same check / reference number and date; and any payment of this person (any company, soft-deleted too, not this batch) with the
  -- same check number, or the same amount within 3 days (catches one keyed by hand with no QuickBooks id or reference).
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0') and a.id not in ('26c060f9-a5d1-4f2e-91bc-c81d3a4d2823')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res) and a.import_batch_id is distinct from v_batch and a.id not in ('26c060f9-a5d1-4f2e-91bc-c81d3a4d2823')) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text) where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3))) then raise exception 'ABORT a payment of this person with the same check number, or the same amount within 3 days, exists'; end if;
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Lv.', 'Rv.', '1901-01-01', 'lv.|rv.|1901-01-01', 'discharged', v_llc, '2020-01-14', '2023-08-31', 'Former resident, created from the QuickBooks legacy import (Abounding Peace Elderly Care). QuickBooks notes: Dignity Health placement, admitted 01/14/2020, $3,700 a month (daily $123.33), authorization (LOA) expiry 06/30/2023, home #15 (7124 Hayward Drive). No move-out date in QuickBooks: the stay ends with the last month billed (August 2023; later invoices are $0.00). Date of birth not in QuickBooks (01/01/1901 placeholder). The QuickBooks file starts in 2023, so the 2020-2022 months are not in it.', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2020-01-14', '2023-08-31', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001). QuickBooks notes: Dignity Health placement, admitted 01/14/2020, $3,700 a month (daily $123.33), authorization (LOA) expiry 06/30/2023, home #15 (7124 Hayward Drive). No move-out date in QuickBooks: the stay ends with the last month billed (August 2023; later invoices are $0.00). Date of birth not in QuickBooks (01/01/1901 placeholder). The QuickBooks file starts in 2023, so the 2020-2022 months are not in it.');
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11 (imported 12/22/2026)

NEW resident B11 (Abounding Peace QuickBooks customer 26, Dignity Health). Added: Dignity Health January to May, July and August 2023 (7 invoices, $26,268.59, all paid). June 2023 was not billed in QuickBooks. Billing before 2023 is not in this QuickBooks file. Move-out date and date of birth not recorded in QuickBooks.',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 7 or (v_out->>'inv_total')::numeric <> 26268.59 or (v_out->>'pay_total')::numeric <> 26268.59
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 26268.59 or (v_out->>'line_count')::int <> 7 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2020-01-14'::date,'2023-08-31'::date,v_llc,v_fac,false)
     or jsonb_typeof(v_out->'new_stay2') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 26268.59 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"66666666-7777-4888-8999-aaaaaaaaaaaa": 7}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person LR committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person LR skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B11';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c';
  v_res uuid := 'aec64824-28b6-5dce-8ca0-7bf25d3ec6bc';
  v_note uuid := 'd1b5b231-a152-585d-939f-7b458640c5f5';
  v_stay uuid := 'e40e79ca-5675-551c-9847-dad60a63d612';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B11) | Abounding Peace Elderly Care QB customer 45 (deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 5000.0, "s": "2023-09-02", "e": "2023-12-11", "rt": "monthly", "id": "64143824-650b-5a25-a4f3-e501570282d9", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 45 (deleted in QuickBooks)). Private Pay (Full Private Pay); monthly rate 5,000.00, 2023-09-02 to 2023-12-11. Ended; never billed by the CRM (piece B11)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "556008", "num": "556008-JCA", "dt": "2023-09-04", "due": "2023-09-18", "ps": "2023-09-02", "pe": "2023-09-30", "tot": 4833.33, "paid": 4833.33, "wo": 0.0, "st": "paid", "qid": "458", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 556008 (id 458), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks number \"556.008\". Paid in full in QuickBooks."}, {"lf": false, "leg": "221200", "num": "221200-JCA", "dt": "2023-09-20", "due": "2023-10-10", "ps": "2023-10-01", "pe": "2023-10-31", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "482", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 221200 (id 482), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). Paid in full in QuickBooks."}, {"lf": false, "leg": "100036", "num": "100036-JCA", "dt": "2023-10-20", "due": "2023-11-12", "ps": "2023-11-01", "pe": "2023-11-30", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "551", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 100036 (id 551), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). Paid in full in QuickBooks."}, {"lf": false, "leg": "1171042", "num": "1171042-JCA", "dt": "2023-11-27", "due": "2023-12-12", "ps": "2023-12-01", "pe": "2023-12-11", "tot": 1774.19, "paid": 1774.19, "wo": 0.0, "st": "paid", "qid": "628", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 1171042 (id 628), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "556008-JCA", "d": "Board & Care Services - Private Pay (Full Private Pay), Sep 2-30 2023 (prorated from the 09/02/2023 move-in)", "ct": "room_and_board", "q": 1, "u": 4833.33, "a": 4833.33, "ps": "2023-09-02", "pe": "2023-09-30"}, {"num": "221200-JCA", "d": "Board & Care Services - Private Pay (Full Private Pay), Oct 2023", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2023-10-01", "pe": "2023-10-31"}, {"num": "100036-JCA", "d": "Board & Care Services - Private Pay (Full Private Pay), Nov 2023", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2023-11-01", "pe": "2023-11-30"}, {"num": "1171042-JCA", "d": "Board & Care Services - Private Pay (Full Private Pay), Dec 1-11 2023 (moved out 12/11/2023)", "ct": "room_and_board", "q": 1, "u": 1774.19, "a": 1774.19, "ps": "2023-12-01", "pe": "2023-12-11"}]'::jsonb;
  j_pay jsonb := '[{"qb": "522", "num": "556008-JCA", "a": 4833.33, "d": "2023-10-03", "m": "check", "ref": "101", "n": "QuickBooks payment 522, method check 101, recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 4833.33}, {"qb": "521", "num": "221200-JCA", "a": 5000.0, "d": "2023-10-03", "m": "check", "ref": "4502", "n": "QuickBooks payment 521, method check 4502, recorded to Undeposited Funds (account since deleted in QuickBooks).", "qt": 5000.0}, {"qb": "596", "num": "100036-JCA", "a": 5000.0, "d": "2023-11-02", "m": "check", "ref": "102", "n": "QuickBooks payment 596, method check 102, deposited to WF Checking (x2233).", "qt": 5000.0}, {"qb": "705", "num": "1171042-JCA", "a": 1774.19, "d": "2023-12-06", "m": "check", "ref": "103", "n": "QuickBooks payment 705, method check 103, deposited to WF Checking (x2233) (QuickBooks payment total $5,000.00; $1,774.19 applied to this invoice). The rest of this $5,000.00 check was refunded by QuickBooks check 2341-2 ($3,225.00, 01/05/2024) and $0.81 went to the 2025 clearing invoice 154832; neither is imported.", "qt": 5000.0}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='jq.|cx.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('8e28695a9e1b9288d5e719a271bc05a2','e0bfd586bcc2cfec2b3bf35e710cd014')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id in (v_stay, v_stay2)) then raise exception 'ABORT stay id already exists'; end if;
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
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='100036-SC' and a.resident_id='6f9c0cd4-ef49-4fc7-b966-4bcf699ab8ee')
               and (a.import_batch_id is distinct from v_batch or a.resident_id=v_res))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted). A NULL, backwards or typo period_end counts as the
  -- period_start month; a NULL period_start uses the invoice date.
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and coalesce(a.period_start,a.date)<=x.pe and coalesce((case when a.period_end is null or a.period_end<a.period_start or a.period_end>a.period_start+400 then (date_trunc('month',a.period_start)+interval '1 month -1 day')::date else a.period_end end),(date_trunc('month',a.date)+interval '1 month -1 day')::date)>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0001; a LLC-0001 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0001 payment or a payment of this person with the
  -- same check / reference number and date; and any payment of this person (any company, soft-deleted too, not this batch) with the
  -- same check number, or the same amount within 3 days (catches one keyed by hand with no QuickBooks id or reference).
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res) and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text) where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3))) then raise exception 'ABORT a payment of this person with the same check number, or the same amount within 3 days, exists'; end if;
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Jq.', 'Cx.', '1901-01-01', 'jq.|cx.|1901-01-01', 'discharged', v_llc, '2023-09-02', '2023-12-11', 'Former resident, created from the QuickBooks legacy import (Abounding Peace Elderly Care). QuickBooks notes: admitted 09/02/2023, shared room $5,000 a month, left 12/11/2023, home #20 (5490 Enrico Blvd). Date of birth not in QuickBooks (01/01/1901 placeholder).', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2023-09-02', '2023-12-11', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001). QuickBooks notes: admitted 09/02/2023, shared room $5,000 a month, left 12/11/2023, home #20 (5490 Enrico Blvd). Date of birth not in QuickBooks (01/01/1901 placeholder).');
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11 (imported 12/22/2026)

NEW resident B11 (Abounding Peace QuickBooks customer 45). Added: private pay September to December 2023 (4 invoices, $16,607.52, all paid). The December check overpaid; $3,225.00 was refunded by check on 01/05/2024 (QuickBooks), and $0.81 was left as a 2025 clearing entry (not imported).',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 16607.52 or (v_out->>'pay_total')::numeric <> 16607.52
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 16607.52 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2023-09-02'::date,'2023-12-11'::date,v_llc,v_fac,false)
     or jsonb_typeof(v_out->'new_stay2') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 16607.52 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person JCA committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person JCA skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B11';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c';
  v_res uuid := 'e81c71b7-b130-5a16-b5f9-e21a4b9cb536';
  v_note uuid := '58316018-cb63-58a9-9bf1-c4ae9b1c45ef';
  v_stay uuid := 'a049f6b8-1157-5d1b-b27e-7b9418c081f9';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B11) | Abounding Peace Elderly Care QB customer 193 (private pay / fiduciary) and 194 (ASC; both deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 2529.0, "s": "2024-02-27", "e": "2024-03-27", "rt": "monthly", "id": "6011cbfa-02dd-54b7-a968-bc6350ccfc05", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 193 (private pay / fiduciary) and 194 (ASC; both deleted in QuickBooks)). Private Pay (Resident''s Portion); monthly rate 2,529.00, 2024-02-27 to 2024-03-27. Ended; never billed by the CRM (piece B11)."}, {"pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "pn": "ASC", "pt": "asc", "bt": "long_term", "rate": 1471.0, "s": "2024-02-27", "e": "2024-03-27", "rt": "monthly", "id": "d98a446a-6af3-5b60-a9c0-13636466afec", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 193 (private pay / fiduciary) and 194 (ASC; both deleted in QuickBooks)). ASC; monthly rate 1,471.00, 2024-02-27 to 2024-03-27. Ended; never billed by the CRM (piece B11)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "418125", "num": "418125-SL", "dt": "2024-02-29", "due": "2024-03-10", "ps": "2024-02-27", "pe": "2024-03-27", "tot": 1392.44, "paid": 1392.44, "wo": 0.0, "st": "paid", "qid": "1296", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 418125 (id 1296), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks number \"418,125\", memo \"To Benefits Mngment\". Paid in full in QuickBooks."}, {"lf": false, "leg": "418126", "num": "418126-SL", "dt": "2024-02-29", "due": "2024-03-10", "ps": "2024-02-27", "pe": "2024-03-27", "tot": 1071.85, "paid": 1071.85, "wo": 0.0, "st": "paid", "qid": "1297", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 418126 (id 1297), billed to Private Pay (Resident''s Portion), Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks number \"418,126\", memo \"For Fiduciary\". The same QuickBooks customer as 418,125 (a second share of the same days, paid by the fiduciary). Paid in full in QuickBooks."}, {"lf": false, "leg": "418127", "num": "418127-SL", "dt": "2024-02-29", "due": "2024-03-10", "ps": "2024-02-27", "pe": "2024-03-26", "tot": 1385.91, "paid": 1385.91, "wo": 0.0, "st": "paid", "qid": "1300", "pk": "ASC", "pa": "56c79940-9718-4031-9f38-6e6f1ab00283", "cu": "f8361d76-7253-4dfc-a4b0-f8079f1c21df", "ln": "QB invoice 418127 (id 1300), billed to ASC, Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks number \"418,127\", memo \"Feb + March\". Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "418125-SL", "d": "Board & Care Services - Private Pay (Resident''s Portion), Feb 27-29 2024 (benefits management share)", "ct": "room_and_board", "q": 1, "u": 147.83, "a": 147.83, "ps": "2024-02-27", "pe": "2024-03-27"}, {"num": "418125-SL", "d": "Board & Care Services - Private Pay (Resident''s Portion), Mar 1-27 2024 (benefits management share)", "ct": "room_and_board", "q": 1, "u": 1244.61, "a": 1244.61, "ps": "2024-02-27", "pe": "2024-03-27"}, {"num": "418126-SL", "d": "Board & Care Services - Private Pay (Resident''s Portion), Feb 27-29 2024 (fiduciary share)", "ct": "room_and_board", "q": 1, "u": 113.79, "a": 113.79, "ps": "2024-02-27", "pe": "2024-03-27"}, {"num": "418126-SL", "d": "Board & Care Services - Private Pay (Resident''s Portion), Mar 1-27 2024 (fiduciary share)", "ct": "room_and_board", "q": 1, "u": 958.06, "a": 958.06, "ps": "2024-02-27", "pe": "2024-03-27"}, {"num": "418127-SL", "d": "Board & Care Services - ASC, Feb 27-29 2024", "ct": "room_and_board", "q": 1, "u": 152.17, "a": 152.17, "ps": "2024-02-27", "pe": "2024-03-26"}, {"num": "418127-SL", "d": "Board & Care Services - ASC, Mar 1-26 2024", "ct": "room_and_board", "q": 1, "u": 1233.74, "a": 1233.74, "ps": "2024-02-27", "pe": "2024-03-26"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1510", "num": "418125-SL", "a": 28.15, "d": "2024-04-01", "m": "check", "ref": "36000766", "n": "QuickBooks payment 1510, method check 36000766, deposited to WF Checking (x2233) (QuickBooks payment total $1,100.00; $28.15 applied to this invoice). QuickBooks memo: \"Final amount: Credit of $28.15\".", "qt": 1100.0}, {"qb": "1535", "num": "418125-SL", "a": 1213.79, "d": "2024-04-08", "m": "check", "ref": "21758358", "n": "QuickBooks payment 1535, method check 21758358, deposited to WF Checking (x2233).", "qt": 1213.79}, {"qb": "1708", "num": "418125-SL", "a": 150.5, "d": "2024-04-30", "m": "check", "ref": "8023", "n": "QuickBooks payment 1708, method check 8023, deposited to WF Checking (x2233) (QuickBooks payment total $1,100.00; $150.50 applied to this invoice). The other $949.50 of this payment went to the 2025 clearing invoice 154826 (overpayment later refunded by check 1432), not imported.", "qt": 1100.0}, {"qb": "1510", "num": "418126-SL", "a": 1071.85, "d": "2024-04-01", "m": "check", "ref": "36000766", "n": "QuickBooks payment 1510, method check 36000766, deposited to WF Checking (x2233) (QuickBooks payment total $1,100.00; $1,071.85 applied to this invoice). QuickBooks memo: \"Final amount: Credit of $28.15\".", "qt": 1100.0}, {"qb": "1340", "num": "418127-SL", "a": 1385.91, "d": "2024-03-06", "m": "check", "ref": "5442", "n": "QuickBooks payment 1340, method check 5442, deposited to WF Checking (x2233) (QuickBooks payment total $1,623.17; $1,385.91 applied to this invoice). The other $237.26 of this payment went to the 2025 clearing invoice 154825, not imported.", "qt": 1623.17}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='sv.|lz.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('19d010f5cc45652054f09b57b43695cf','d169d5f6a2eb91facafb3fe1cc706097')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id in (v_stay, v_stay2)) then raise exception 'ABORT stay id already exists'; end if;
  if (select count(*) from payer_alias where id in ('56c79940-9718-4031-9f38-6e6f1ab00283','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a','f8361d76-7253-4dfc-a4b0-f8079f1c21df')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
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
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0001; a LLC-0001 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0001 payment or a payment of this person with the
  -- same check / reference number and date; and any payment of this person (any company, soft-deleted too, not this batch) with the
  -- same check number, or the same amount within 3 days (catches one keyed by hand with no QuickBooks id or reference).
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res) and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text) where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3))) then raise exception 'ABORT a payment of this person with the same check number, or the same amount within 3 days, exists'; end if;
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Sv.', 'Lz.', '1901-01-01', 'sv.|lz.|1901-01-01', 'deceased', v_llc, '2024-02-27', '2024-03-27', 'Former resident, created from the QuickBooks legacy import (Abounding Peace Elderly Care). QuickBooks notes: admitted 02/27/2024, died 03/27/2024; paid in three shares a month (benefits management $1,429, fiduciary $1,100, ASC $1,471), home #20 (5490 Enrico Blvd). Date of birth not in QuickBooks (01/01/1901 placeholder).', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2024-02-27', '2024-03-27', 'deceased', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001). QuickBooks notes: admitted 02/27/2024, died 03/27/2024; paid in three shares a month (benefits management $1,429, fiduciary $1,100, ASC $1,471), home #20 (5490 Enrico Blvd). Date of birth not in QuickBooks (01/01/1901 placeholder).');
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11 (imported 12/22/2026)

NEW resident B11 (Abounding Peace QuickBooks customers 193 and 194). Added: the resident''s two private shares (benefits management and fiduciary, 2 invoices, $2,464.29) and the ASC share (1 invoice, $1,385.91) for 02/27-03/27/2024, all paid. Later payments overpaid ($3,386.76 in all, booked in QuickBooks in 2025 as clearing invoices; $3,149.50 was refunded by check 1432 on 07/25/2024): not imported. Date of birth not recorded in QuickBooks.',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 3 or (v_out->>'inv_total')::numeric <> 3850.2 or (v_out->>'pay_total')::numeric <> 3850.2
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 3850.2 or (v_out->>'line_count')::int <> 6 or (v_out->>'pay_count')::int <> 5
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2024-02-27'::date,'2024-03-27'::date,v_llc,v_fac,false)
     or jsonb_typeof(v_out->'new_stay2') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 3850.2 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"56c79940-9718-4031-9f38-6e6f1ab00283": 1, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 2}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person SL committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person SL skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B11';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'df1ccc79-5604-445d-b804-bdac3b56adc7';
  v_res uuid := 'c6b23c43-d905-5850-96c8-9d881a353280';
  v_note uuid := '20972d6f-fdb9-53c9-ae2e-4d0959bc955f';
  v_stay uuid := '40f322de-d679-55e4-893c-4a152e86909f';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B11) | Abounding Peace Elderly Care QB customer 3 (deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 993.0, "s": "2020-02-19", "e": "2023-04-30", "rt": "monthly", "id": "f9937fee-e039-5747-bd76-09843b49cd3a", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 3 (deleted in QuickBooks)). Private Pay (Full Private Pay); monthly rate 993.00, 2020-02-19 to 2023-04-30. Ended; never billed by the CRM (piece B11)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "219014", "num": "219014-DW", "dt": "2022-12-21", "due": "2023-01-01", "ps": "2023-01-01", "pe": "2023-01-31", "tot": 993.0, "paid": 993.0, "wo": 0.0, "st": "paid", "qid": "30", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 219014 (id 30), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). Paid in full in QuickBooks."}, {"lf": false, "leg": "219015", "num": "219015-DW", "dt": "2023-01-21", "due": "2023-02-01", "ps": "2023-02-01", "pe": "2023-02-28", "tot": 993.0, "paid": 993.0, "wo": 0.0, "st": "paid", "qid": "32", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 219015 (id 32), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). Paid in full in QuickBooks."}, {"lf": false, "leg": "219016", "num": "219016-DW", "dt": "2023-02-21", "due": "2023-03-01", "ps": "2023-03-01", "pe": "2023-03-31", "tot": 993.0, "paid": 993.0, "wo": 0.0, "st": "paid", "qid": "34", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 219016 (id 34), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). Paid in full in QuickBooks."}, {"lf": false, "leg": "219017", "num": "219017-DW", "dt": "2023-03-21", "due": "2023-04-01", "ps": "2023-04-01", "pe": "2023-04-30", "tot": 993.0, "paid": 993.0, "wo": 0.0, "st": "paid", "qid": "36", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 219017 (id 36), billed to Private Pay (Full Private Pay), Abounding Peace Elderly Care QuickBooks (piece B11). Last paid invoice in QuickBooks (the May 2023 invoices \"219,018\" and 523011 are voided, $0.00). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "219014-DW", "d": "Board & Care Services - Private Pay (Full Private Pay), Jan 2023", "ct": "room_and_board", "q": 1, "u": 993.0, "a": 993.0, "ps": "2023-01-01", "pe": "2023-01-31"}, {"num": "219015-DW", "d": "Board & Care Services - Private Pay (Full Private Pay), Feb 2023", "ct": "room_and_board", "q": 1, "u": 993.0, "a": 993.0, "ps": "2023-02-01", "pe": "2023-02-28"}, {"num": "219016-DW", "d": "Board & Care Services - Private Pay (Full Private Pay), Mar 2023", "ct": "room_and_board", "q": 1, "u": 993.0, "a": 993.0, "ps": "2023-03-01", "pe": "2023-03-31"}, {"num": "219017-DW", "d": "Board & Care Services - Private Pay (Full Private Pay), Apr 2023", "ct": "room_and_board", "q": 1, "u": 993.0, "a": 993.0, "ps": "2023-04-01", "pe": "2023-04-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "31", "num": "219014-DW", "a": 993.0, "d": "2023-01-02", "m": "check", "ref": "2671409", "n": "QuickBooks payment 31, method check 2671409, recorded to \"DO NOT USE - Payments to deposit\".", "qt": 993.0}, {"qb": "33", "num": "219015-DW", "a": 993.0, "d": "2023-02-02", "m": "check", "ref": "2678630", "n": "QuickBooks payment 33, method check 2678630, recorded to \"DO NOT USE - Payments to deposit\".", "qt": 993.0}, {"qb": "35", "num": "219016-DW", "a": 993.0, "d": "2023-03-02", "m": "ach", "ref": "", "n": "QuickBooks payment 35, method none named in QuickBooks (recorded as ACH), recorded to \"DO NOT USE - Payments to deposit\".", "qt": 993.0}, {"qb": "37", "num": "219017-DW", "a": 993.0, "d": "2023-04-03", "m": "check", "ref": "2693332", "n": "QuickBooks payment 37, method check 2693332, recorded to \"DO NOT USE - Payments to deposit\".", "qt": 993.0}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='dv.|wv.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('44a1fa6f08501f5ef2032df5f89f6e6b','597d569885fd0a325bbde00b44069c3d')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id in (v_stay, v_stay2)) then raise exception 'ABORT stay id already exists'; end if;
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
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0001; a LLC-0001 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0001 payment or a payment of this person with the
  -- same check / reference number and date; and any payment of this person (any company, soft-deleted too, not this batch) with the
  -- same check number, or the same amount within 3 days (catches one keyed by hand with no QuickBooks id or reference).
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res) and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text) where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3))) then raise exception 'ABORT a payment of this person with the same check number, or the same amount within 3 days, exists'; end if;
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Dv.', 'Wv.', '1901-01-01', 'dv.|wv.|1901-01-01', 'discharged', v_llc, '2020-02-19', '2023-04-30', 'Former resident, created from the QuickBooks legacy import (Abounding Peace Elderly Care). QuickBooks notes: admitted 02/19/2020, shared room $993 a month, home #5 (10339 Sagres Way). No move-out date in QuickBooks: the stay ends with the last month billed (April 2023; the May invoices are voided). Date of birth not in QuickBooks (01/01/1901 placeholder). The QuickBooks file starts in December 2022, so earlier months are not in it.', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2020-02-19', '2023-04-30', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001). QuickBooks notes: admitted 02/19/2020, shared room $993 a month, home #5 (10339 Sagres Way). No move-out date in QuickBooks: the stay ends with the last month billed (April 2023; the May invoices are voided). Date of birth not in QuickBooks (01/01/1901 placeholder). The QuickBooks file starts in December 2022, so earlier months are not in it.');
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11 (imported 12/22/2026)

NEW resident B11 (Abounding Peace QuickBooks customer 3). Added: private pay January to April 2023 (4 invoices, $3,972.00, all paid). Billing before 2023 is not in this QuickBooks file. Move-out date and date of birth not recorded in QuickBooks.',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 3972.0 or (v_out->>'pay_total')::numeric <> 3972.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 3972.0 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2020-02-19'::date,'2023-04-30'::date,v_llc,v_fac,false)
     or jsonb_typeof(v_out->'new_stay2') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 3972.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person DW committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person DW skipped, nothing written: %', sqlerrm;
 end;
end $imp$;

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0001-P3-B11';
  v_llc text := 'LLC-0001';
  v_fac uuid := 'edb9aad7-684d-4a6a-bbda-0fe854d9a463';
  v_res uuid := 'e7cfabb0-074e-503c-ba2b-648c1c1f78e4';
  v_note uuid := 'be0fecfe-f8b9-5fe0-b17c-8ad4760c9c08';
  v_stay uuid := '4e40002e-3d67-594f-81b0-dae1e245db1c';
  v_stay2 uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int; v_sno int;
  v_tag text := 'QB legacy import 2026-12-22 (piece B11) | Abounding Peace Elderly Care QB customer 207 (deleted in QuickBooks)';
  j_prof jsonb := '[{"pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "pn": "Kaiser", "pt": "kaiser", "bt": "other", "rate": 5000.0, "s": "2024-03-15", "e": "2024-06-30", "rt": "monthly", "id": "dd5d6da5-a9b4-5c23-8631-da9bbd437f76", "n": "Historical profile from QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001, QB customer 207 (deleted in QuickBooks)). Kaiser; monthly rate 5,000.00, 2024-03-15 to 2024-06-30. Ended; never billed by the CRM (piece B11)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "418143", "num": "418143-LM", "dt": "2024-03-31", "due": "2024-04-30", "ps": "2024-03-15", "pe": "2024-03-31", "tot": 2672.0, "paid": 2672.0, "wo": 0.0, "st": "paid", "qid": "1425", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 418143 (id 1425), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks number \"418,143\", memo \"March\". Paid in full in QuickBooks."}, {"lf": false, "leg": "12151", "num": "12151-LM", "dt": "2024-04-01", "due": "2024-05-01", "ps": "2024-04-01", "pe": "2024-04-30", "tot": 5000.0, "paid": 5000.0, "wo": 0.0, "st": "paid", "qid": "1803", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 12151 (id 1803), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks memo \"April\". Paid in full in QuickBooks."}, {"lf": false, "leg": "12190", "num": "12190-LM", "dt": "2024-05-31", "due": "2024-06-30", "ps": "2024-05-01", "pe": "2024-05-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "1951", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 12190 (id 1951), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks memo \"May\"; billed $4,000.00 (the rate in the notes is $5,000.00). Paid in full in QuickBooks."}, {"lf": false, "leg": "12189", "num": "12189-LM", "dt": "2024-06-30", "due": "2024-07-30", "ps": "2024-06-01", "pe": "2024-06-30", "tot": 1000.0, "paid": 1000.0, "wo": 0.0, "st": "paid", "qid": "1950", "pk": "KAI", "pa": "2d94da69-57c0-42bd-a873-bae3f88a132a", "cu": "71c5d3b9-dbe0-4558-933e-50aaeca8dcb0", "ln": "QB invoice 12189 (id 1950), billed to Kaiser, Abounding Peace Elderly Care QuickBooks (piece B11). QuickBooks memo \"June\"; billed $1,000.00. Last invoice in QuickBooks. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "418143-LM", "d": "Board & Care Services - Kaiser, Mar 15-31 2024 (from the 03/15/2024 move-in)", "ct": "room_and_board", "q": 1, "u": 2672.0, "a": 2672.0, "ps": "2024-03-15", "pe": "2024-03-31"}, {"num": "12151-LM", "d": "Board & Care Services - Kaiser, Apr 2024", "ct": "room_and_board", "q": 1, "u": 5000.0, "a": 5000.0, "ps": "2024-04-01", "pe": "2024-04-30"}, {"num": "12190-LM", "d": "Board & Care Services - Kaiser, May 2024", "ct": "room_and_board", "q": 1, "u": 4000.0, "a": 4000.0, "ps": "2024-05-01", "pe": "2024-05-31"}, {"num": "12189-LM", "d": "Board & Care Services - Kaiser, June 2024", "ct": "room_and_board", "q": 1, "u": 1000.0, "a": 1000.0, "ps": "2024-06-01", "pe": "2024-06-30"}]'::jsonb;
  j_pay jsonb := '[{"qb": "1804", "num": "418143-LM", "a": 2672.0, "d": "2024-04-01", "m": "check", "ref": "24015326", "n": "QuickBooks payment 1804, method check 24015326, deposited to WF Checking (x2233) (QuickBooks payment total $7,672.00; $2,672.00 applied to this invoice).", "qt": 7672.0}, {"qb": "1804", "num": "12151-LM", "a": 5000.0, "d": "2024-04-01", "m": "check", "ref": "24015326", "n": "QuickBooks payment 1804, method check 24015326, deposited to WF Checking (x2233) (QuickBooks payment total $7,672.00; $5,000.00 applied to this invoice).", "qt": 7672.0}, {"qb": "2021", "num": "12190-LM", "a": 4000.0, "d": "2024-06-17", "m": "check", "ref": "24192944", "n": "QuickBooks payment 2021, method check 24192944, deposited to WF Checking (x2233).", "qt": 4000.0}, {"qb": "2294", "num": "12189-LM", "a": 1000.0, "d": "2024-06-30", "m": "check", "ref": "24319932", "n": "QuickBooks payment 2294, method check 24319932, deposited to WF Checking (x2233).", "qt": 1000.0}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- NEW resident: fixed id, placeholder initials (real name filled afterwards by an exact-id update), unique placeholder key
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='lq.|mj.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('6f0a45332c6bf539791ae3818b40920d','32da250b7a843c5b794dcb8ebb6c182e','3c2ab03d155df9c7296af4e72e68a7e8','9c3ccf078a193e5d4373cff58f5571b7','5247ea8ccbc58c7b65a8a8abb47de189','14fda800c94ab18ce0daf88f14a932d1')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if exists (select 1 from resident_stay where id in (v_stay, v_stay2)) then raise exception 'ABORT stay id already exists'; end if;
  if (select count(*) from payer_alias where id in ('2d94da69-57c0-42bd-a873-bae3f88a132a')) <> 1 or (select count(*) from accounting_customer where id in ('71c5d3b9-dbe0-4558-933e-50aaeca8dcb0')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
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
  -- payment guards (all-or-nothing): the QB payment id as qb_payment_id in LLC-0001; a LLC-0001 payment whose reference equals a QB
  -- payment id (exact rows of OTHER people listed in REPORT.md are exempt); a LLC-0001 payment or a payment of this person with the
  -- same check / reference number and date; and any payment of this person (any company, soft-deleted too, not this batch) with the
  -- same check number, or the same amount within 3 days (catches one keyed by hand with no QuickBooks id or reference).
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.qb,'0') and a.id not in ('7f1520da-4916-4b44-bf39-39cbc8e30b06','d23abc78-4f94-44dc-a701-e3afa78bdc19','06d42c1f-007a-44d1-b8bc-6c771eebcf3a','58473710-c271-4ab1-889a-28c12dcf8c72','690ceb1a-4556-4490-96ab-acb2ef549a05','977d6622-0ace-4ea1-9c50-bc35e6b35d09','9826c370-dc04-4707-8775-2a73a0af24a6','eaae91c0-d3fe-4f9a-8901-38bd41a9f231','fad101a7-f93d-487e-822d-b7b8f3dc0d8a','d0605503-f8cb-4f6e-aebc-d4965be24f98','7f69c15e-dad6-4a08-bcf1-2a77c151d7b4','99f0f2b3-5821-4932-8d04-daf04a43b2ad')) then raise exception 'ABORT a payment whose reference equals a QuickBooks payment id exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res) and a.import_batch_id is distinct from v_batch and a.id not in ('7f1520da-4916-4b44-bf39-39cbc8e30b06','d23abc78-4f94-44dc-a701-e3afa78bdc19','06d42c1f-007a-44d1-b8bc-6c771eebcf3a','58473710-c271-4ab1-889a-28c12dcf8c72','690ceb1a-4556-4490-96ab-acb2ef549a05','977d6622-0ace-4ea1-9c50-bc35e6b35d09','9826c370-dc04-4707-8775-2a73a0af24a6','eaae91c0-d3fe-4f9a-8901-38bd41a9f231','fad101a7-f93d-487e-822d-b7b8f3dc0d8a','d0605503-f8cb-4f6e-aebc-d4965be24f98','7f69c15e-dad6-4a08-bcf1-2a77c151d7b4','99f0f2b3-5821-4932-8d04-daf04a43b2ad')) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(a numeric, d date, ref text) where a.resident_id=v_res and a.import_batch_id is distinct from v_batch
               and ((x.ref<>'' and ltrim(coalesce(a.reference_number,''),'0')=ltrim(x.ref,'0')) or (a.amount=x.a and abs(a.payment_date-x.d)<=3))) then raise exception 'ABORT a payment of this person with the same check number, or the same amount within 3 days, exists'; end if;
  -- (B06) the same test against the WHOLE QuickBooks payment (sum of its rows here, and the QuickBooks payment total), so one hand-keyed CRM payment of a split QB payment is caught too
  if exists (select 1 from accounting_payment a, (select x.qb, x.d, sum(x.a) a, max(x.qt) qt from jsonb_to_recordset(j_pay) x(qb text, d date, a numeric, qt numeric) group by x.qb, x.d) x
             where a.resident_id=v_res and a.import_batch_id is distinct from v_batch and a.amount in (x.a, x.qt) and abs(a.payment_date-x.d)<=3) then raise exception 'ABORT a payment of this person with the same total as a QuickBooks payment within 3 days exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  if exists (select 1 from bed_lease_payout_obligation where resident_id=v_res) then raise exception 'ABORT bed lease obligation present'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cs0 from resident_stay where resident_id=v_res and is_current;
  select count(*) into v_sn from resident_stay where resident_id=v_res;
  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
    values (v_res, 'Lq.', 'Mj.', '1901-01-01', 'lq.|mj.|1901-01-01', 'discharged', v_llc, '2024-03-15', '2024-06-30', 'Former resident, created from the QuickBooks legacy import (Abounding Peace Elderly Care). QuickBooks notes: Kaiser placement, admitted 03/15/2024, $5,000 a month, home #15 (7124 Hayward Drive). No move-out date in QuickBooks: the stay ends with the last month billed (June 2024). Date of birth not in QuickBooks (01/01/1901 placeholder).', 'in_house', null);
  v_sno := 1;
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
    values (v_stay, v_res, 1, '2024-03-15', '2024-06-30', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-22 from the QuickBooks legacy import (Abounding Peace Elderly Care, CRM LLC-0001). QuickBooks notes: Kaiser placement, admitted 03/15/2024, $5,000 a month, home #15 (7124 Hayward Drive). No move-out date in QuickBooks: the stay ends with the last month billed (June 2024). Date of birth not in QuickBooks (01/01/1901 placeholder).');
  v_ck0 := md5(concat_ws('|',
    (select (to_jsonb(r)-'updated_at')::text from resident r where r.id=v_res),
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11 (imported 12/22/2026)

NEW resident B11 (Abounding Peace QuickBooks customer 207, Kaiser). Added: Kaiser March to June 2024 (4 invoices, $12,672.00, all paid by Kaiser). A further $3,000.00 deposit on 07/08/2024 ("additional payment") was booked in QuickBooks straight to income, not to these invoices: not imported. Move-out date and date of birth not recorded in QuickBooks.',v_llc,false,'app_manager');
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
    (select string_agg((to_jsonb(s)-'updated_at')::text, ',' order by s.id) from resident_stay s where s.resident_id=v_res and s.id is distinct from v_stay and s.id is distinct from v_stay2),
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
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res and id is distinct from v_stay and id is distinct from v_stay2) = v_sn,
    'new_stay', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay),
    'new_stay2', (select jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) from resident_stay where id=v_stay2),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Abounding Peace Elderly Care (LLC-0001) - piece B11%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 4 or (v_out->>'inv_total')::numeric <> 12672.0 or (v_out->>'pay_total')::numeric <> 12672.0
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 12672.0 or (v_out->>'line_count')::int <> 4 or (v_out->>'pay_count')::int <> 4
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->'new_stay') is distinct from jsonb_build_array(v_sno,'2024-03-15'::date,'2024-06-30'::date,v_llc,v_fac,false)
     or jsonb_typeof(v_out->'new_stay2') <> 'null'
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 12672.0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'inv_by_payer') <> '{"2d94da69-57c0-42bd-a873-bae3f88a132a": 4}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person LM committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person LM skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
