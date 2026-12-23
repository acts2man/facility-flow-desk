-- QuickBooks legacy import (Vita Bella, LLC-0012), batch QB-LEGACY-2026-12-LLC0012-P3-B22: fill-in for A.B., a former resident who already exists in the
-- CRM from the Legacy Senior Care (LLC-0007) import (stay #1 December 2024). This adds her Vita Bella history as stay #2; the resident
-- row itself is not inserted or changed (a fingerprint of the row is compared before and after).
-- Migration version stamp: set at merge time (later than the live ledger max).
--   A.B.: stay #2 2025-02-08..2025-10-08 (not current, home #14 placeholder: QB names no home); 2 ended legacy profiles (MasterCare
--   Long-Term, Private Pay (Resident's Portion)); 9 invoices $18,341.49 (9 lines), 13 QB payments in 18 payment rows $18,341.49,
--   open balance $0.00; one internal note (no names or contact details).
-- Held for review, NOT imported: QB payment 6494 ($13,432.48) and the five MasterCare Recuperative invoices it pays (1138617, 1138654,
-- 1138666, 1138667, 1138727); zero-dollar QB invoice 220807899. No MasterCare Recuperative profile is created (every recuperative invoice
-- is held). Due dates are QuickBooks's own. No late fee, no PNI, no write-off. Nothing here bills, schedules or emails; no assignment,
-- bed or occupancy row. Identity is checked by resident id plus md5 of the stored name (placeholder or filled).
-- The block is GUARDED and all-or-nothing: identity, no clashing invoice number (any company) / QB payment id / reference+date /
-- overlapping invoice / profile, stay or note id, then every total after writing. Any mismatch rolls the block back and leaves a
-- WARNING, so this migration cannot fail the deploy and re-running it writes nothing.
-- Proof: rolled-back and applied runs on a local Postgres 16 copy of the live rows (see b22_AB/AB.dry.json, REPORT.md).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0012-P3-B22';
  v_llc text := 'LLC-0012';
  v_fac uuid := '383e4806-a2bf-4a24-8ec8-0742db9f2762';
  v_res uuid := '673d4819-1e0f-5999-8fe9-4bb49872eafc';
  v_stay uuid := '094f5d23-8c62-5754-bed4-58d1dd23ebbe';
  v_note uuid := '0013842c-668d-5eb7-9a11-cf56f55eb0b1';
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; asg0 int; st0 int; nt0 int;
  v_fp0 text; v_fp1 text; v_ex0 text; v_ex1 text; v_note_new boolean := false;
  v_tag text := 'QB legacy import 2026-12-23 | Vita Bella QB customers 274 (MasterCare) and 275 (Private Pay)';
  j_prof jsonb := '[{"pk": "MCLT", "id": "1ce82d68-087a-556f-858d-118657563fe6", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 5717.99, "rt": "monthly", "s": "2025-07-01", "e": "2025-10-08", "n": "Historical profile from QuickBooks legacy import (Vita Bella, CRM LLC-0012, QB customer 274). MasterCare Long-Term; monthly rate 5,717.99 (QB notes \"MC Rate 5717.99\"; transition to Long-Term 3/11/2025). Dates cover the Long-Term invoices that exist in QB (7/2025-10/8/2025). Never billed by the CRM."}, {"pk": "RP", "id": "12b116b0-a2a5-5cd4-8759-039202a10321", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1082.02, "rt": "monthly", "s": "2025-04-01", "e": "2025-10-08", "n": "Historical profile from QuickBooks legacy import (Vita Bella, CRM LLC-0012, QB customer 275). Private Pay (Resident''s Portion); monthly 1,082.02 (QB notes \"Private Portion $1082.02\"). Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1138706", "num": "1138706-AB", "qid": "4000", "dt": "2025-03-20", "due": "2025-04-02", "ps": "2025-04-01", "pe": "2025-04-30", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "tot": 1082.01, "paid": 1082.01, "st": "paid", "ln": "QB invoice 1138706 (id 4000), QB customer 275. Paid 1082.01 (QB payments 4024 999.01 + 4638 83.00)."}, {"lf": false, "leg": "1138771", "num": "1138771-AB", "qid": "4383", "dt": "2025-04-21", "due": "2025-05-04", "ps": "2025-05-01", "pe": "2025-05-31", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "tot": 1082.02, "paid": 1082.02, "st": "paid", "ln": "QB invoice 1138771 (id 4383), QB customer 275. Paid 1082.02 (QB payments 4024 83.99 + 5068 998.03)."}, {"lf": false, "leg": "1138830", "num": "1138830-AB", "qid": "4614", "dt": "2025-06-03", "due": "2025-06-16", "ps": "2025-06-01", "pe": "2025-06-30", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "tot": 1082.02, "paid": 1082.02, "st": "paid", "ln": "QB invoice 1138830 (id 4614), QB customer 275. Paid 1082.02 (QB payments 4637 1000.00 + 5068 1.97 + 5069 80.05)."}, {"lf": false, "leg": "1138871", "num": "1138871-AB", "qid": "4873", "dt": "2025-07-02", "due": "2025-07-15", "ps": "2025-07-01", "pe": "2025-07-31", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "tot": 1082.02, "paid": 1082.02, "st": "paid", "ln": "QB invoice 1138871 (id 4873), QB customer 275. Paid 1082.02 (QB payments 4912 1000.00 + 4913 82.02)."}, {"lf": false, "leg": "1138964", "num": "1138964-AB", "qid": "5174", "dt": "2025-09-03", "due": "2025-09-16", "ps": "2025-09-01", "pe": "2025-09-30", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "tot": 1082.02, "paid": 1082.02, "st": "paid", "ln": "QB invoice 1138964 (id 5174), QB customer 275. Paid 1082.02 (QB payments 5175 1000.00 + 5176 82.02). QB has no private-portion invoice for August 2025."}, {"lf": false, "leg": "220808035", "num": "220808035-AB", "qid": "7010", "dt": "2025-12-30", "due": "2026-01-12", "ps": "2025-10-01", "pe": "2025-10-08", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "tot": 19.81, "paid": 19.81, "st": "paid", "ln": "QB invoice 220808035 (id 7010), QB customer 275, memo \"Clearing Account\". A QB bookkeeping invoice made 12/30/2025 to absorb the small overpayments on three money orders (4913 11.98, 5069 3.95, 5176 2.98) plus QB payment 7011 0.90; not a care charge. Period set to the last stay days (QB gives none)."}, {"lf": false, "leg": "1138894", "num": "1138894-AB", "qid": "4959", "dt": "2025-07-20", "due": "2025-08-10", "ps": "2025-07-01", "pe": "2025-07-31", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "tot": 5717.99, "paid": 5717.99, "st": "paid", "ln": "QB invoice 1138894 (id 4959), QB customer 274. Paid 5717.99 (QB payment 6416). QB gives no period; July 2025 inferred from the invoice date."}, {"lf": false, "leg": "1138942", "num": "1138942-AB", "qid": "5124", "dt": "2025-09-30", "due": "2025-11-29", "ps": "2025-09-01", "pe": "2025-09-30", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "tot": 5717.99, "paid": 5717.99, "st": "paid", "ln": "QB invoice 1138942 (id 5124), QB customer 274. Paid 5717.99 (QB payment 7158)."}, {"lf": false, "leg": "1138982", "num": "1138982-AB", "qid": "5863", "dt": "2025-10-08", "due": "2025-12-07", "ps": "2025-10-01", "pe": "2025-10-08", "pk": "MCLT", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "tot": 1475.61, "paid": 1475.61, "st": "paid", "ln": "QB invoice 1138982 (id 5863), QB customer 274, memo \"Prorated for Final Billing 10/01/2025-10/08/2025\". Paid 1475.61 (QB payment 7159)."}]'::jsonb;
  j_line jsonb := '[{"num": "1138706-AB", "d": "Private portion - April 2025 (QB line \"FOR APRIL\")", "ct": "room_and_board", "q": 1, "u": 1082.01, "a": 1082.01, "ps": "2025-04-01", "pe": "2025-04-30"}, {"num": "1138771-AB", "d": "Private portion - May 2025 (QB line \"Billing for May\")", "ct": "room_and_board", "q": 1, "u": 1082.02, "a": 1082.02, "ps": "2025-05-01", "pe": "2025-05-31"}, {"num": "1138830-AB", "d": "Private portion - June 2025 (QB line \"Billing for JUNE\")", "ct": "room_and_board", "q": 1, "u": 1082.02, "a": 1082.02, "ps": "2025-06-01", "pe": "2025-06-30"}, {"num": "1138871-AB", "d": "Private portion - July 2025 (QB line \"July\")", "ct": "room_and_board", "q": 1, "u": 1082.02, "a": 1082.02, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "1138964-AB", "d": "Private portion - September 2025 (QB line \"Sept.\")", "ct": "room_and_board", "q": 1, "u": 1082.02, "a": 1082.02, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "220808035-AB", "d": "Clearing account (QB invoice dated 12/30/2025, QB line \"Clearing Account\")", "ct": "manual_charge", "q": 1, "u": 19.81, "a": 19.81, "ps": "2025-10-01", "pe": "2025-10-08"}, {"num": "1138894-AB", "d": "MasterCare Long-Term (QB line \"with Level of Care\", no period stated; July 2025 inferred from the invoice date)", "ct": "room_and_board", "q": 1, "u": 5717.99, "a": 5717.99, "ps": "2025-07-01", "pe": "2025-07-31"}, {"num": "1138942-AB", "d": "MasterCare Long-Term - September 2025 (QB line \"with Level of Care Sept.\")", "ct": "room_and_board", "q": 1, "u": 5717.99, "a": 5717.99, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "1138982-AB", "d": "MasterCare Long-Term 10/1-10/8/2025, final, prorated (QB quantity 8 days)", "ct": "room_and_board", "q": 1, "u": 1475.61, "a": 1475.61, "ps": "2025-10-01", "pe": "2025-10-08"}]'::jsonb;
  j_pay jsonb := '[{"qb": "4024", "num": "1138706-AB", "a": 999.01, "d": "2025-04-01", "m": "check", "ref": "883062 & 883061", "g": false, "n": "Two money orders (883062, 883061), 1,083.00 in all, to WF Checking x3856; QB allocation (QB LinkedTxn)."}, {"qb": "4024", "num": "1138771-AB", "a": 83.99, "d": "2025-04-01", "m": "check", "ref": "883062 & 883061", "g": false, "n": "QB allocation (QB LinkedTxn)."}, {"qb": "4637", "num": "1138830-AB", "a": 1000.0, "d": "2025-06-09", "m": "check", "ref": "money gram", "g": true, "n": "MoneyGram money order (QB method Check), WF Checking x3856."}, {"qb": "4638", "num": "1138706-AB", "a": 83.0, "d": "2025-06-09", "m": "check", "ref": "money gram", "g": true, "n": "MoneyGram money order (QB method Check), WF Checking x3856."}, {"qb": "4912", "num": "1138871-AB", "a": 1000.0, "d": "2025-07-14", "m": "check", "ref": "Money Order", "g": true, "n": "Money order (QB method Check), WF Checking x3856."}, {"qb": "4913", "num": "1138871-AB", "a": 82.02, "d": "2025-07-14", "m": "check", "ref": "Money Order", "g": true, "n": "Money order 94.00 (QB reference reads \"Money Oder\"); QB allocation (QB LinkedTxn)."}, {"qb": "4913", "num": "220808035-AB", "a": 11.98, "d": "2025-07-14", "m": "check", "ref": "Money Order", "g": true, "n": "QB allocation (QB LinkedTxn): overpayment moved to the 12/30/2025 clearing invoice."}, {"qb": "5068", "num": "1138771-AB", "a": 998.03, "d": "2025-08-04", "m": "check", "ref": "Money Order", "g": true, "n": "Money order 1,000.00; QB allocation (QB LinkedTxn)."}, {"qb": "5068", "num": "1138830-AB", "a": 1.97, "d": "2025-08-04", "m": "check", "ref": "Money Order", "g": true, "n": "QB allocation (QB LinkedTxn)."}, {"qb": "5069", "num": "1138830-AB", "a": 80.05, "d": "2025-08-04", "m": "check", "ref": "Money Order", "g": true, "n": "Money order 84.00; QB allocation (QB LinkedTxn)."}, {"qb": "5069", "num": "220808035-AB", "a": 3.95, "d": "2025-08-04", "m": "check", "ref": "Money Order", "g": true, "n": "QB allocation (QB LinkedTxn): overpayment moved to the 12/30/2025 clearing invoice."}, {"qb": "5175", "num": "1138964-AB", "a": 1000.0, "d": "2025-09-03", "m": "check", "ref": "22106190069", "g": false, "n": "Money order (QB method Check); QB memo \"22-106190069 Money Order\"."}, {"qb": "5176", "num": "1138964-AB", "a": 82.02, "d": "2025-09-03", "m": "check", "ref": "22-106190070", "g": false, "n": "Money order 85.00; QB allocation (QB LinkedTxn)."}, {"qb": "5176", "num": "220808035-AB", "a": 2.98, "d": "2025-09-03", "m": "check", "ref": "22-106190070", "g": false, "n": "QB allocation (QB LinkedTxn): overpayment moved to the 12/30/2025 clearing invoice."}, {"qb": "7011", "num": "220808035-AB", "a": 0.9, "d": "2025-12-30", "m": "other", "ref": "", "g": true, "n": "No method or reference in QB. Posted in QB to account 169 \"Cash & Cash Equivalents\" (the bank-feed account), not WF Checking x3856. Entered with the clearing invoice on 12/30/2025; a bookkeeping entry, not new cash."}, {"qb": "6416", "num": "1138894-AB", "a": 5717.99, "d": "2025-10-03", "m": "other", "ref": "", "g": true, "n": "No method or reference in QB. Posted in QB to account 169 \"Cash & Cash Equivalents\" (the bank-feed account), not WF Checking x3856."}, {"qb": "7158", "num": "1138942-AB", "a": 5717.99, "d": "2026-01-21", "m": "ach", "ref": "Paid into Acct 3856", "g": true, "n": "QB method 8 (ACH/EFT), memo \"Paid into Acct 3856\". Posted in QB to account 169 \"Cash & Cash Equivalents\" (the bank-feed account), not WF Checking x3856."}, {"qb": "7159", "num": "1138982-AB", "a": 1475.61, "d": "2026-01-21", "m": "ach", "ref": "Paid into Acct 3856", "g": true, "n": "QB method 8 (ACH/EFT), memo \"Paid into Acct 3856\". Posted in QB to account 169 \"Cash & Cash Equivalents\" (the bank-feed account), not WF Checking x3856."}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- identity: this exact resident id, stored name = the import placeholder or the filled name (md5 only), not soft-deleted
  if not exists (select 1 from resident where id=v_res and not coalesce(is_soft_deleted,false)
                 and md5(lower(first_name||' '||last_name)) in ('7e317f711ed9a0bb2023260a7189298d','95ef3f1c9178435a39f8ea8ccfd3599e')) then raise exception 'ABORT resident identity'; end if;
  if exists (select 1 from resident_stay where resident_id=v_res and stay_number=2) or exists (select 1 from resident_stay where id=v_stay) then raise exception 'ABORT stay 2 already exists'; end if;
  if exists (select 1 from resident_stay where resident_id=v_res and (is_current or daterange(move_in_date, coalesce(discharge_date,'infinity'::date),'[]') && daterange('2025-02-08','2025-10-08','[]'))) then raise exception 'ABORT an existing stay overlaps or is current'; end if;
  if not exists (select 1 from facility where id=v_fac and llc_id=v_llc) then raise exception 'ABORT facility'; end if;
  if (select count(*) from payer_alias where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2') and active) <> 2
     or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg)
    then raise exception 'ABORT invoice exists'; end if;
  -- the -AB suffix must not belong to someone else in this company
  if exists (select 1 from accounting_invoice where llc_id=v_llc and number like '%-AB' and resident_id is distinct from v_res) then raise exception 'ABORT suffix AB used by another resident in this company'; end if;
  -- overlap guard: the CRM already bills this person, same payer type (mastercare / private), an overlapping period (any company, not void)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  -- same reference and date: a real check / money-order number anywhere in this company or on this person; generic QB references
  -- ("Money Order", "money gram", "Paid into Acct 3856") are shared with other residents' payments on the same days, so for those only this person
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date, g boolean) where x.ref<>''
             and lower(ltrim(regexp_replace(coalesce(a.reference_number,''),'[ -]','','g'),'0'))=lower(ltrim(regexp_replace(x.ref,'[ -]','','g'),'0')) and a.payment_date=x.d
             and (a.resident_id=v_res or (not x.g and a.llc_id=v_llc))) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from accounting_payment where resident_id=v_res and import_batch_id=v_batch) or exists (select 1 from accounting_invoice where import_batch_id=v_batch) then raise exception 'ABORT batch already present'; end if;

  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into asg0 from assignment where resident_id=v_res; select count(*) into st0 from resident_stay where resident_id=v_res; select count(*) into nt0 from resident_note where resident_id=v_res;
  select md5(to_jsonb(r)::text) into v_fp0 from resident r where id=v_res;
  select md5(coalesce((select string_agg(to_jsonb(a)::text,',' order by id) from accounting_invoice a where resident_id=v_res),'')
          ||coalesce((select string_agg(to_jsonb(a)::text,',' order by id) from accounting_payment a where resident_id=v_res),'')
          ||coalesce((select string_agg(to_jsonb(a)::text,',' order by id) from billing_profile a where resident_id=v_res),'')
          ||coalesce((select string_agg(to_jsonb(a)::text,',' order by id) from resident_stay a where resident_id=v_res),'')
          ||coalesce((select string_agg(to_jsonb(a)::text,',' order by id) from resident_note a where resident_id=v_res),'')) into v_ex0;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'la',last_activity_at,'b',balance_due,'s',status,'c',closed_at)),'[]'::jsonb) into v_cc from collection_case where resident_id=v_res;

  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 2, '2025-02-08', '2025-10-08', 'discharged', v_fac, v_llc, 'in_house', false, 'Created 2026-12-23 from QuickBooks legacy import (Vita Bella, CRM LLC-0012). Home NOT named in QB (the only address is 7000 Franklin Blvd Suite 140, the MasterCare office): placed on home #14 as the LLC placeholder - check the real home. Move-in 2/8/2025 (DOA in QB notes, first billed day), moved out 10/8/2025 (QB notes, last billed day). MasterCare Recuperative until the 3/11/2025 transition to MasterCare Long-Term, plus a private portion.');
  insert into billing_profile (id, resident_id, payer_alias_id, payer_name, payer_type, billing_type, rate_type, rate_amount, pay_terms, start_date, end_date, status, billing_active, recurring_enabled, is_legacy_import, legacy_imported_at, notes)
    select x.id, v_res, x.pa, x.pn, x.pt, x.bt, x.rt, x.rate, 'net_15', x.s, x.e, 'ended', false, false, true, now(), x.n
    from jsonb_to_recordset(j_prof) x(id uuid, pa uuid, pn text, pt text, bt text, rt text, rate numeric, s date, e date, n text);
  with ins as (insert into accounting_invoice (llc_id,facility_id,customer_id,resident_id,billing_profile_id,payer_alias_id,number,legacy_qb_invoice_number,date,due_date,period_start,period_end,subtotal,tax,total,balance,amount_paid,credits_applied,write_offs_applied,status,invoice_type,delivery_status,terms,late_fee_applied,notes,is_legacy_import,legacy_imported_at,legacy_import_notes,import_source,import_batch_id)
    select v_llc,v_fac,x.cu,v_res,(select (p->>'id')::uuid from jsonb_array_elements(j_prof) p where p->>'pk'=x.pk),x.pa,x.num,x.leg,x.dt,x.due,x.ps,x.pe,x.tot,0,x.tot,0,x.paid,0,0,x.st,'standard','not_sent',null,coalesce(x.lf,false),v_tag||' | QB invoice id '||x.qid,true,now(),x.ln,'quickbooks',v_batch
    from jsonb_to_recordset(j_inv) x(lf boolean,leg text,num text,qid text,dt date,due date,ps date,pe date,pk text,pa uuid,cu uuid,tot numeric,paid numeric,st text,ln text) returning id,number)
  select jsonb_object_agg(number,id) into v_iv from ins;
  insert into invoice_line_item (invoice_id,resident_id,description,charge_type,quantity,unit_price,amount,period_start,period_end)
    select (v_iv->>x.num)::uuid,v_res,x.d,x.ct,x.q,x.u,x.a,x.ps,x.pe from jsonb_to_recordset(j_line) x(num text,d text,ct text,q numeric,u numeric,a numeric,ps date,pe date);
  insert into accounting_payment (llc_id,facility_id,invoice_id,customer_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status,notes,is_legacy_import,legacy_imported_at,qb_payment_id,import_source,import_batch_id,payment_kind)
    select v_llc,v_fac,(v_iv->>x.num)::uuid,i.customer_id,v_res,i.payer_alias_id,x.a,x.d,x.m,nullif(x.ref,''),'completed',v_tag||' | QB payment '||x.qb||case when x.n<>'' then ' | '||x.n else '' end,true,now(),x.qb,'quickbooks',v_batch,'care'
    from jsonb_to_recordset(j_pay) x(qb text,num text,a numeric,d date,m text,ref text,n text) join accounting_invoice i on i.id=(v_iv->>x.num)::uuid;
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Vita Bella%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Vita Bella (imported 12/23/2026)

Vita Bella QuickBooks (CRM LLC-0012), three customers for this person: 264 "MC Recup" (MasterCare Recuperative, deleted), 274 "MasterCare" (under Mastercare) and 275 "PP" (Private Pay, deleted). Second stay: Vita Bella 2/8/2025 to 10/8/2025, after the Legacy Senior Care stay of December 2024.

QB customer notes, copied without names or contact details:
- MC Recup: DOA 02/08/2025. Master Care Recuperative Program. Total Monthly Rate: 202.07 Daily. Long Term: Y. Respite: N. (QB address on file: the MasterCare office, 7000 Franklin Blvd. Suite 140, Sacramento.)
- PP: Moved out 10/08/2025. Transitioned 3/11. Private Portion $1082.02. 3/19 text [staff member] for information.
- MasterCare: Moved out 10/08/2025 (knife situation, client will not be allowed back). Transition date: 3/11/2025. MC Rate 5717.99. Private Portion 1082.01.
- The QB notes also list a deleted customer "- mc": invoices 1138672 3/19/25 "Prorated for March 3/11-3/31" $3,973.45, 1138733 4/30/25 (04/01-04/15) $3,131.05, 1138734 4/30/25 (04/16-04/30) $2,928.98, a 6/18/25 credit memo -$10,033.48 "Created by QB Online to adjust balance for deletion" and a 6/18/25 $0.00 link payment. Those invoices no longer exist in QuickBooks and were not imported.

Imported from QB: 9 invoices $18,341.49 (Private Portion April, May, June, July and September 2025; a 19.81 QB clearing invoice of 12/30/2025; MasterCare Long-Term July 2025, September 2025 and 10/1-10/8/2025), paid by 13 QB payments (18 payment rows) $18,341.49. Open balance 0.00. QB has no invoice for Private Portion August 2025 or MasterCare Long-Term March-June and August 2025.

Held for review, NOT imported: QB payment 6494 ($13,432.48, dated 7/26/2025, created in QB 10/11/2025, no method, account 169) and the five MasterCare Recuperative invoices it pays: 1138617 (2/8-2/15) 1,514.49, 1138654 (2/16-2/28) 2,524.84, 1138666 (3/1-3/15) 3,131.05, 1138667 (3/16-3/30) 2,928.98, 1138727 (3/31-4/15) 3,333.12, each with a $100 QB late fee. The real MasterCare deposits may be 4459 (5/5/2025, 3,873.45), 6616 (8/13/2025, 2,524.84) and 6695 (8/13/2025, 3,233.12). Also left out: zero-dollar QB invoice 220807899 (10/1/2025, "Moved out and wont be allowed back") and voided QB items.

QB does not name the home: the stay and invoices are on home #14 as the Vita Bella placeholder; check the real home.',v_llc,false,'app_manager');
    v_note_new := true;
  end if;
  -- a payment trigger may touch the person's collection case; put every value back
  update collection_case c set last_activity_at=(x->>'la')::timestamptz, balance_due=(x->>'b')::numeric, status=x->>'s', closed_at=(x->>'c')::timestamptz
    from jsonb_array_elements(v_cc) x where c.id=(x->>'id')::uuid and (c.last_activity_at is distinct from (x->>'la')::timestamptz
      or c.balance_due is distinct from (x->>'b')::numeric or c.status is distinct from x->>'s' or c.closed_at is distinct from (x->>'c')::timestamptz);
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select md5(to_jsonb(r)::text) into v_fp1 from resident r where id=v_res;
  select md5(coalesce((select string_agg(to_jsonb(a)::text,',' order by id) from accounting_invoice a where resident_id=v_res and import_batch_id is distinct from v_batch),'')
          ||coalesce((select string_agg(to_jsonb(a)::text,',' order by id) from accounting_payment a where resident_id=v_res and import_batch_id is distinct from v_batch),'')
          ||coalesce((select string_agg(to_jsonb(a)::text,',' order by id) from billing_profile a where resident_id=v_res and id not in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),'')
          ||coalesce((select string_agg(to_jsonb(a)::text,',' order by id) from resident_stay a where resident_id=v_res and id<>v_stay),'')
          ||coalesce((select string_agg(to_jsonb(a)::text,',' order by id) from resident_note a where resident_id=v_res and id<>v_note),'')) into v_ex1;
  select jsonb_build_object(
    'resident_unchanged', v_fp0=v_fp1,
    'existing_rows_unchanged', v_ex0=v_ex1,
    'stays', (select count(*) from resident_stay where resident_id=v_res), 'stays_before', st0,
    'this_stay', (select jsonb_build_object('n',stay_number,'in',move_in_date,'out',discharge_date,'fac',facility_id,'llc',llc_id,'current',is_current) from resident_stay where id=v_stay),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles_new', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount,pay_terms) order by start_date,payer_name) from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer,late_fee]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id),late_fee_applied) order by date,number) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res and import_batch_id=v_batch group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_paid', (select coalesce(sum(amount_paid),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_wo', (select coalesce(sum(write_offs_applied)+sum(credits_applied),0) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and late_fee_applied),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and i.import_batch_id=v_batch and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and due_date is null),
    'inv_not_llc', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and (llc_id<>v_llc or facility_id is distinct from v_fac or number not like '%-AB')),
    'held_present', (select count(*) from accounting_invoice where split_part(number,'-',1) in ('1138617','1138654','1138666','1138667','1138727','220807899') or legacy_qb_invoice_number in ('1138617','1138654','1138666','1138667','1138727','220807899'))
                    + (select count(*) from accounting_payment where llc_id=v_llc and qb_payment_id='6494'),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_total', (select coalesce(sum(l.amount),0) from invoice_line_item l join accounting_invoice i on i.id=l.invoice_id where i.resident_id=v_res and i.import_batch_id=v_batch),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and total <> coalesce((select sum(amount) from invoice_line_item where invoice_id=i.id),0)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res and import_batch_id=v_batch),
    'pay_rows', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_qb_ids', (select count(distinct qb_payment_id) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res and import_batch_id=v_batch),
    'pay_unapplied', (select count(*) from accounting_payment where resident_id=v_res and import_batch_id=v_batch and invoice_id is null),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and p.import_batch_id=v_batch and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id or p.llc_id<>v_llc)),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and import_batch_id=v_batch and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res), 'notes_before', nt0, 'note_added', v_note_new,
    'assignments', (select count(*) from assignment where resident_id=v_res), 'assignments_before', asg0,
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 9 or (v_out->>'inv_total')::numeric <> 18341.49 or (v_out->>'inv_paid')::numeric <> 18341.49 or (v_out->>'pay_total')::numeric <> 18341.49
     or (v_out->>'pay_rows')::int <> 18 or (v_out->>'pay_qb_ids')::int <> 13 or (v_out->>'line_total')::numeric <> 18341.49 or (v_out->>'line_count')::int <> 9
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'inv_wo')::numeric <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'identity_fail')::int <> 0
     or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'inv_not_llc')::int <> 0
     or (v_out->>'held_present')::int <> 0 or (v_out->>'overlap_existing')::int <> 0 or (v_out->>'line_vs_invoice_mismatch')::int <> 0
     or (v_out->>'pay_unapplied')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'stays')::int <> st0+1 or (v_out->>'current_stays')::int <> 0 or jsonb_array_length(v_out->'profiles_new') <> 2
     or (v_out->'inv_by_payer') <> '{"70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 3, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 6}'::jsonb
     or (v_out->>'notes')::int <> nt0 + (case when v_note_new then 1 else 0 end)
     or not (v_out->>'resident_unchanged')::boolean or not (v_out->>'existing_rows_unchanged')::boolean
     or (v_out->>'assignments')::int <> asg0 or (v_out->>'assignments')::int <> 0
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import A.B. (Vita Bella fill-in) committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import A.B. (Vita Bella fill-in) skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
