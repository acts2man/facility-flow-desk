-- QuickBooks legacy import, Golden Residence Senior Care (CRM LLC-0005). Batch QB-LEGACY-2026-12-LLC0005-P3-B02: FILL-IN.
-- Migration version stamp: 20261222124300.
-- People who ALREADY are residents in the CRM. Only QuickBooks invoices / payments the CRM does not have are added;
-- no existing row is changed or deleted, and no resident, assignment, bed or active billing profile is touched.
-- Each block checks the existing resident by fixed id AND name fingerprint (md5 of the lower-case name; no name is written here),
-- then adds ended historical billing profiles (never billed, recurring off), one internal note, where needed one history stay
-- (not current; no assignment, bed or occupancy), and the missing invoices and payments (llc_id LLC-0005):
--   person WD: 7 invoices $14,164.88 (7 lines), 7 payment rows $14,164.88, 0 write-offs $0.00, 2 ended profiles, 2 PNI rows, open balance $0.00.
-- Held (not imported, see REPORT.md, GR-Q21): Private Pay 1024 (Sep 2025, $1,400.00) + QB payment 63 (check 1149, looks returned by the bank 09/09/2025).
-- Old MasterCare invoices QuickBooks still shows open (1147, 194, 214, 235) are already in the CRM and not touched (REPORT.md, For Desiree).
-- Guards (each block is all-or-nothing): invoice number / bare QB number / legacy number in ANY company and ANY status (commas,
-- spaces, leading zeros ignored; only the listed rows of other people in other companies that share a QB number are exempt);
-- a CRM invoice of the same person, same payer TYPE (MasterCare / private) and an overlapping period (any company, not void); an
-- existing QuickBooks payment id (as qb_payment_id, or as a same-amount reference number) in LLC-0005, or a payment with the same
-- check / ACH reference and date; any post-check mismatch; and a checksum of every row the person already has (resident,
-- stays, profiles, invoices, lines, payments, PNI, notes, collection cases and efforts, assignments, bed-lease obligations)
-- taken before and after the block, which must match. The payment trigger payment_clears_collections_queue refreshes
-- last_activity_at and recomputes balance_due on a NOT-closed collection case of the same person and payer; the block puts
-- back exactly what the trigger wrote (the corrected restore of legacylane/fix7). A failed block rolls back with a WARNING
-- (never fails the deploy; re-running writes nothing). Attribution: System. Nothing here bills, schedules or emails.
-- Proof: b02/migration.localproof.txt.

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0005-P3-B02';
  v_llc text := 'LLC-0005';
  v_fac uuid := 'f1d61413-85e3-4c62-affd-54f7503c799a';
  v_res uuid := '546d3f62-f82a-4dfe-9619-76289dcc6a5d';
  v_note uuid := '9db1f348-0b23-5c1d-b729-bbaee452f87b';
  v_stay uuid := null;
  v_iv jsonb; v_out jsonb; v_cc jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int; cs0 int; v_ck0 text; v_ck1 text; v_sn int;
  v_tag text := 'QB legacy import 2026-12-22 (fill-in B02) | Golden Residence Senior Care QB customer 44 (MasterCare) and 56 (Private Pay)';
  j_prof jsonb := '[{"pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "pn": "MasterCare Long-Term", "pt": "mastercare_long_term", "bt": "long_term", "rate": 3582.44, "s": "2025-08-01", "e": "2025-09-30", "rt": "monthly", "id": "488d860c-1a65-5220-8a29-ecc30d6e558f", "n": "Historical profile from QuickBooks legacy import (Golden Residence Senior Care, CRM LLC-0005, QB customer 44 (MasterCare) and 56 (Private Pay)). MasterCare Long-Term; monthly rate 3,582.44, 2025-08-01 to 2025-09-30. Ended; never billed by the CRM (fill-in B02)."}, {"pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "pn": "Private Pay (Resident''s Portion)", "pt": "PrivatePay", "bt": "private_pay", "rate": 1400.0, "s": "2025-08-01", "e": "2026-01-31", "rt": "monthly", "id": "b38ecbf6-1d02-5487-ab34-d237e03d34d1", "n": "Historical profile from QuickBooks legacy import (Golden Residence Senior Care, CRM LLC-0005, QB customer 44 (MasterCare) and 56 (Private Pay)). Private Pay (Resident''s Portion); monthly rate 1,400.00, 2025-08-01 to 2026-01-31. Ended; never billed by the CRM (fill-in B02)."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "1012", "num": "1012-WD", "dt": "2025-07-20", "due": "2025-08-04", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 1400.0, "paid": 1400.0, "wo": 0.0, "st": "paid", "qid": "30", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1012 (id 30), billed to Private Pay (Resident''s Portion), Golden Residence Senior Care QuickBooks (fill-in B02). QuickBooks bills the coming month on the 20th. Paid in full in QuickBooks."}, {"lf": false, "leg": "1013", "num": "1013-WD", "dt": "2025-08-31", "due": "2025-10-15", "ps": "2025-08-01", "pe": "2025-08-31", "tot": 3582.44, "paid": 3582.44, "wo": 0.0, "st": "paid", "qid": "31", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1013 (id 31), billed to MasterCare Long-Term, Golden Residence Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"lf": false, "leg": "1025", "num": "1025-WD", "dt": "2025-09-30", "due": "2025-11-14", "ps": "2025-09-01", "pe": "2025-09-30", "tot": 3582.44, "paid": 3582.44, "wo": 0.0, "st": "paid", "qid": "45", "pk": "MCL", "pa": "70391de7-21d5-4c81-b4b4-7f87b6a7b02b", "cu": "0b4438f5-5836-47b0-b36d-77da6baf5bc8", "ln": "QB invoice 1025 (id 45), billed to MasterCare Long-Term, Golden Residence Senior Care QuickBooks (fill-in B02). Paid in full in QuickBooks."}, {"lf": false, "leg": "1049", "num": "1049-WD", "dt": "2025-09-20", "due": "2025-10-05", "ps": "2025-10-01", "pe": "2025-10-31", "tot": 1400.0, "paid": 1400.0, "wo": 0.0, "st": "paid", "qid": "98", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1049 (id 98), billed to Private Pay (Resident''s Portion), Golden Residence Senior Care QuickBooks (fill-in B02). QuickBooks bills the coming month on the 20th. Paid in full in QuickBooks."}, {"lf": false, "leg": "1069", "num": "1069-WD", "dt": "2025-10-20", "due": "2025-11-04", "ps": "2025-11-01", "pe": "2025-11-30", "tot": 1400.0, "paid": 1400.0, "wo": 0.0, "st": "paid", "qid": "142", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1069 (id 142), billed to Private Pay (Resident''s Portion), Golden Residence Senior Care QuickBooks (fill-in B02). QuickBooks bills the coming month on the 20th. Paid in full in QuickBooks."}, {"lf": false, "leg": "1086", "num": "1086-WD", "dt": "2025-11-20", "due": "2025-12-05", "ps": "2025-12-01", "pe": "2025-12-31", "tot": 1400.0, "paid": 1400.0, "wo": 0.0, "st": "paid", "qid": "253", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1086 (id 253), billed to Private Pay (Resident''s Portion), Golden Residence Senior Care QuickBooks (fill-in B02). QuickBooks bills the coming month on the 20th. Paid in full in QuickBooks."}, {"lf": false, "leg": "1111", "num": "1111-WD", "dt": "2025-12-20", "due": "2026-01-04", "ps": "2026-01-01", "pe": "2026-01-31", "tot": 1400.0, "paid": 1400.0, "wo": 0.0, "st": "paid", "qid": "294", "pk": "RP", "pa": "8b9b9573-03e5-488f-80c8-a750ce08d6f2", "cu": "381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a", "ln": "QB invoice 1111 (id 294), billed to Private Pay (Resident''s Portion), Golden Residence Senior Care QuickBooks (fill-in B02). QuickBooks bills the coming month on the 20th. Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "1012-WD", "d": "Board & Care Services - Resident''s portion, Aug 2025", "ct": "room_and_board", "q": 1, "u": 1400.0, "a": 1400.0, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "1013-WD", "d": "Board & Care Services - MasterCare Long-Term, Aug 2025", "ct": "room_and_board", "q": 1, "u": 3582.44, "a": 3582.44, "ps": "2025-08-01", "pe": "2025-08-31"}, {"num": "1025-WD", "d": "Board & Care Services - MasterCare Long-Term, Sep 2025", "ct": "room_and_board", "q": 1, "u": 3582.44, "a": 3582.44, "ps": "2025-09-01", "pe": "2025-09-30"}, {"num": "1049-WD", "d": "Board & Care Services - Resident''s portion, Oct 2025", "ct": "room_and_board", "q": 1, "u": 1400.0, "a": 1400.0, "ps": "2025-10-01", "pe": "2025-10-31"}, {"num": "1069-WD", "d": "Board & Care Services - Resident''s portion, Nov 2025", "ct": "room_and_board", "q": 1, "u": 1400.0, "a": 1400.0, "ps": "2025-11-01", "pe": "2025-11-30"}, {"num": "1086-WD", "d": "Board & Care Services - Resident''s portion, Dec 2025", "ct": "room_and_board", "q": 1, "u": 1400.0, "a": 1400.0, "ps": "2025-12-01", "pe": "2025-12-31"}, {"num": "1111-WD", "d": "Board & Care Services - Resident''s portion, Jan 2026", "ct": "room_and_board", "q": 1, "u": 1400.0, "a": 1400.0, "ps": "2026-01-01", "pe": "2026-01-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "34", "num": "1012-WD", "a": 1400.0, "d": "2025-08-04", "m": "check", "ref": "1146", "n": "QuickBooks deposited it to \"ABOUNDING PEACE CHKN (2233) - 1 (deleted)\""}, {"qb": "240", "num": "1013-WD", "a": 3582.44, "d": "2025-11-17", "m": "ach", "ref": "", "n": ""}, {"qb": "278", "num": "1025-WD", "a": 3582.44, "d": "2025-10-01", "m": "ach", "ref": "", "n": ""}, {"qb": "130", "num": "1049-WD", "a": 1400.0, "d": "2025-10-06", "m": "check", "ref": "556", "n": ""}, {"qb": "231", "num": "1069-WD", "a": 1400.0, "d": "2025-11-05", "m": "check", "ref": "559", "n": ""}, {"qb": "279", "num": "1086-WD", "a": 1400.0, "d": "2025-12-05", "m": "check", "ref": "561", "n": ""}, {"qb": "321", "num": "1111-WD", "a": 1400.0, "d": "2026-01-02", "m": "check", "ref": "564", "n": ""}]'::jsonb;
  j_pni jsonb := '[{"k": "QB invoice 1104 (id 280)", "t": "purchase", "a": 150.0, "d": "2025-12-08", "ds": "Transportation", "src": "Golden Residence Senior Care", "ref": "1104", "m": "other", "n": "Billed on QuickBooks invoice 1104 (due 12/23/2025), paid by check 562 (QB payment 290)."}, {"k": "QB payment 290", "t": "deposit", "a": 150.0, "d": "2025-12-15", "ds": "Check for the transportation charge (QB invoice 1104)", "src": "Resident", "ref": "562", "m": "check", "n": "Paid QuickBooks invoice 1104."}]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  -- existing resident: fixed id AND name fingerprint; nothing about the resident row is changed
  if not exists (select 1 from resident where id=v_res and md5(lower(first_name||' '||last_name)) in ('713b27252fce1b06f8eec89f028aca87')) then raise exception 'ABORT resident id / name fingerprint does not match'; end if;
  if exists (select 1 from resident_note where id=v_note) then raise exception 'ABORT note id already exists'; end if;
  if v_stay is not null and exists (select 1 from resident_stay where id=v_stay or (resident_id=v_res and llc_id=v_llc)) then raise exception 'ABORT stay id or an LLC-0005 stay of this person already exists'; end if;
  if (select count(*) from payer_alias where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b','8b9b9573-03e5-488f-80c8-a750ce08d6f2')) <> 2 or (select count(*) from accounting_customer where id in ('0b4438f5-5836-47b0-b36d-77da6baf5bc8','381b9bf0-6e3a-4a2c-ad58-7f4f42ceed2a')) <> 2 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (every company, every status incl. void): the CRM number, the bare QB number (also as the prefix of a suffixed
  -- number) or either as legacy_qb_invoice_number (also its prefix); commas, spaces and leading zeros ignored. Only exceptions:
  -- the listed rows of OTHER people in OTHER companies that share a QB number (read live 2026-12-22).
  if exists (select 1 from accounting_invoice a, (select ltrim(x.leg,'0') leg, ltrim(x.num,'0') num from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0') in (x.num, x.leg)
                    or split_part(ltrim(regexp_replace(coalesce(a.number,''),'[ ,]','','g'),'0'),'-',1) = x.leg
                    or ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0') in (x.leg, x.num)
                    or split_part(ltrim(regexp_replace(coalesce(a.legacy_qb_invoice_number,''),'[ ,]','','g'),'0'),'-',1) = x.leg) and not (a.number='1049-ET' and a.resident_id='e0f325f4-cfbe-492d-bef0-8e9bd7e47b2a') and not (a.number='1086-ET' and a.resident_id='e0f325f4-cfbe-492d-bef0-8e9bd7e47b2a') and not (a.number='1111-TD' and a.resident_id='b6cc9f27-e812-4244-84d3-8f5edde1a2fb') and not (a.number='1086-PF' and a.resident_id='a6012d79-c46d-4cdb-836d-457de431fb65') and not (a.number='1111-RC' and a.resident_id='33b1ec41-73d8-43bc-b8a6-a20901380793') and not (a.number='1025-LG' and a.resident_id='6b228db1-13aa-45c7-b119-cf1533bbf742') and not (a.number='1049-OS' and a.resident_id='195624ba-0a7f-4f68-ae69-a51190db44d3') and not (a.number='1013-RP' and a.resident_id='a6dd9a73-30c7-4638-8d23-e204ebf2d6f9') and not (a.number='1069-MU' and a.resident_id='959f2ba7-7036-4572-aa36-61e621fe469c') and not (a.number='1013-DM' and a.resident_id='cc3dfe37-a71e-59ae-8295-1a830fd93099') and not (a.number='1012-CS' and a.resident_id='94ef9509-8ab5-5276-b6b1-b2a96716b1b1') and not (a.number='1013-WBH' and a.resident_id='0c0d1f3f-d2a9-4ce2-996b-bc8f3eb6fb63') and not (a.number='1012-LS' and a.resident_id='f0b358ee-ca78-4800-8661-9417001b4711') and not (a.number='1025-KM' and a.resident_id='e0839723-5f2b-413c-ab54-5ccc7e067ee9') and not (a.number='1012-CPL' and a.resident_id='fb558358-9e4b-4211-b328-86c365ba98dd') and not (a.number='1025-MG' and a.resident_id='43756b59-d42a-4d06-8839-e7cfac2a9c48') and not (a.number='1012-AW' and a.resident_id='f1e4fff5-06f0-4c13-86b0-b0dbc1a40140') and not (a.number='1013-AW' and a.resident_id='f1e4fff5-06f0-4c13-86b0-b0dbc1a40140') and not (a.number='1025-EM' and a.resident_id='aaef7819-fdd4-5993-bc57-495f031c22f3'))
    then raise exception 'ABORT invoice exists'; end if;
  -- overlap guard: the CRM already bills this person, the same payer TYPE (both MasterCare types = mastercare; private pays one
  -- group), an overlapping period (any company, not void, not soft-deleted)
  if exists (select 1 from accounting_invoice a join payer_alias pa on pa.id=a.payer_alias_id, jsonb_to_recordset(j_inv) x(pa uuid, ps date, pe date)
             where a.resident_id=v_res and split_part(pa.canonical,'_',1)=(select split_part(canonical,'_',1) from payer_alias where id=x.pa)
               and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false)
               and a.period_start<=x.pe and a.period_end>=x.ps and a.import_batch_id is distinct from v_batch) then raise exception 'ABORT overlapping invoice for the same payer type already in the CRM'; end if;
  -- payment guards: the QB payment id as qb_payment_id, or as a same-amount reference number, in LLC-0005; a payment of this
  -- person or of LLC-0006 with the same check / Bill.com reference and date
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(qb text, a numeric) where a.llc_id=v_llc
               and (a.qb_payment_id=x.qb or (ltrim(coalesce(a.reference_number,''),'0')=x.qb and a.amount=x.a) or a.reference_number='QB Payment ID '||x.qb)) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d and (a.llc_id=v_llc or a.resident_id=v_res)) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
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
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B02%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B02 (imported 12/22/2026)

Fill-in B02 (QB customers 44 MasterCare, 56 Private Pay). Added: MasterCare Long-Term Aug and Sep 2025 (1013, 1025; $3,582.44 each), Private Pay resident''s portion Aug, Oct, Nov, Dec 2025 and Jan 2026 (1012, 1049, 1069, 1086, 1111; $1,400.00 each) with the payments QuickBooks applied, and the $150.00 transportation charge on QB invoice 1104 (12/08/2025) as a PNI purchase with its PNI deposit (check 562). Held (question GR-Q21): Private Pay 1024 (Sep 2025, $1,400.00) and its check 1149 (QB payment 63): the bank shows a $1,400.00 deposit 09/04/2025 and "DEPOSITED ITEM RETN UNPAID" -$1,400.00 on 09/09/2025, so the check looks returned. Not imported: the 10/03/2025 $3,582.44 deposit to income (same money as QB payment 278).',v_llc,false,'app_manager');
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
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id join payer_alias pq on pq.id=a.payer_alias_id and split_part(pq.canonical,'_',1)=split_part(pi.canonical,'_',1) and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') where i.resident_id=v_res and i.import_batch_id=v_batch),
    'stays_unchanged', (select count(*) from resident_stay where resident_id=v_res) = v_sn + (case when v_stay is null then 0 else 1 end),
    'stay', (select jsonb_build_object('n',stay_number,'in',move_in_date,'out',discharge_date,'llc',llc_id,'current',is_current) from resident_stay where id=v_stay),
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
    'note_count', (select count(*) from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account - Golden Residence Senior Care (LLC-0005) - fill-in B02%'),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase' and notes like 'Legacy import from QuickBooks (batch '||v_batch||')%'),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 7 or (v_out->>'inv_total')::numeric <> 14164.88 or (v_out->>'pay_total')::numeric <> 14164.88
     or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 14164.88 or (v_out->>'line_count')::int <> 7 or (v_out->>'pay_count')::int <> 7
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'pay_extra_rows')::int <> 0 or not (v_out->>'inv_llc_ok')::boolean
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or coalesce((v_out->'stay'->>'current')::boolean,false) or (v_stay is not null and (v_out->'stay'->>'llc') is distinct from v_llc) or not (v_out->>'current_stays_unchanged')::boolean or not (v_out->>'stays_unchanged')::boolean
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_paid')::numeric <> 14164.88 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 2 or (v_out->>'pni_deposits')::numeric <> 150.0 or (v_out->>'pni_purchases')::numeric <> 150.0
     or (v_out->>'note_count')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 2
     or (v_out->'inv_by_payer') <> '{"70391de7-21d5-4c81-b4b4-7f87b6a7b02b": 2, "8b9b9573-03e5-488f-80c8-a750ce08d6f2": 5}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import person WD committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import person WD skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
