-- QuickBooks legacy import, Love and Serenity Home Care (CRM LLC-0008, home #2): batch QB-LEGACY-2026-12-LLC0008-P3-B05.
-- The Dec 2022 - Apr 2023 group. 28 QuickBooks customers were checked; 27 have no real money in this company (their invoices
-- were entered after the fact for sister homes and netted to $0.00 or cancelled by QuickBooks deletion credit memos). One
-- former resident who is not in the CRM has one real paid invoice, imported here. Migration version stamp: 20261222094400.
-- New INACTIVE legacy resident (placeholder initials; real name filled afterwards by one exact-id update, never in this
-- repository; 1901-01-01 stands in for the date of birth), stay #1 (not current), one ended Private Pay (Full) profile (never
-- billed by the CRM), one internal note, and:
--   Ay.Mcle.: 1 invoices $4,000.00 (1 lines), 1 payment rows $4,000.00, 1 profile(s), home #2 Love and Serenity II, open balance $0.00.
-- Held for review (not imported): June 2023 invoice whose only payment is a deposit line into the bank-feed account
-- "DO NOT USE - Payments to deposit". Left out: $0.00 netted invoices and a voided invoice.
-- Payer: existing Private Pay (Full) only. Nothing here bills, schedules or emails. No assignment, bed or occupancy row.
-- The block is guarded and all-or-nothing: an existing id, name fingerprint, invoice number (bare, legacy or any suffix, in
-- any company; commas, spaces and leading zeros ignored), QuickBooks payment id, same reference and date, a missing payer, or
-- any post-check mismatch rolls the block back with a WARNING (never fails the deploy; re-running writes nothing).
-- Proof: local Postgres 16 (b05/migration.localproof.txt).

do $imp$
declare
  v_dry boolean := false;
  v_batch text := 'QB-LEGACY-2026-12-LLC0008-P3-B05';
  v_llc text := 'LLC-0008';
  v_fac uuid := '34c9d09e-d6b4-48b4-b596-d38bfeb2a5c8';
  v_res uuid := 'e78be3ed-bbe9-50af-a280-02a3e3a9c9fc';
  v_stay uuid := '03974d51-ecd3-51cf-9b36-f058ed747a3e';
  v_note uuid := 'b0ebfb75-be69-5ad4-bfef-0d9a07adfaf7';
  v_iv jsonb; v_out jsonb; a0 int; t0 int; a1 int; t1 int; pp0 int;
  v_tag text := 'QB legacy import 2026-12-22 | Love and Serenity QB customer 29';
  j_prof jsonb := '[{"pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "pn": "Private Pay (Full Private Pay)", "pt": "private_pay_full_private_pay", "bt": "private_pay", "rate": 4000, "s": "2022-06-08", "e": "2023-06-30", "rt": "monthly", "id": "1d7dca99-f540-5094-b379-6de6d27cd2d7", "n": "Historical profile from QuickBooks legacy import (Love and Serenity Home Care, QB customer 29). Private Pay (Full); monthly rate 4,000.00. Never billed by the CRM."}]'::jsonb;
  j_inv jsonb := '[{"lf": false, "leg": "407,011", "num": "407011-AMC", "dt": "2023-04-19", "due": "2023-05-01", "ps": "2023-05-01", "pe": "2023-05-31", "tot": 4000.0, "paid": 4000.0, "wo": 0.0, "st": "paid", "qid": "60", "pk": "PPF", "pa": "4c9964f7-ab4c-4dd0-be7d-dc6208a7d629", "cu": "7cab6557-29e6-4925-8565-04dc07ee9558", "ln": "QB invoice 407,011 (id 60), billed to Private Pay (Full). Paid in full in QuickBooks."}]'::jsonb;
  j_line jsonb := '[{"num": "407011-AMC", "d": "Shared room - May 2023", "ct": "room_and_board", "q": 1, "u": 4000, "a": 4000, "ps": "2023-05-01", "pe": "2023-05-31"}]'::jsonb;
  j_pay jsonb := '[{"qb": "503", "num": "407011-AMC", "a": 4000, "d": "2023-05-02", "m": "check", "ref": "1053", "n": "QB deposit account Undeposited Funds (deleted)."}]'::jsonb;
  j_pni jsonb := '[]'::jsonb;
begin
 begin
  perform set_config('app.suppress_discharge_task','on', true);
  perform set_config('app.suppress_duplicate_check','on', true);
  if exists (select 1 from resident where id=v_res) then raise exception 'ABORT resident id already exists'; end if;
  if exists (select 1 from resident where resident_match_key='ay.|mcle.|1901-01-01') then raise exception 'ABORT placeholder key in use'; end if;
  if exists (select 1 from resident where md5(lower(first_name||' '||last_name)) in ('69bff4136fe7673f0fcf45d6a8d8c64d','19a71f8623cb25f1c35b78106189e27f')) then raise exception 'ABORT a resident with this name already exists'; end if;
  if (select count(*) from payer_alias where id in ('4c9964f7-ab4c-4dd0-be7d-dc6208a7d629')) <> 1 or (select count(*) from accounting_customer where id in ('7cab6557-29e6-4925-8565-04dc07ee9558')) <> 1 then raise exception 'ABORT payer alias or customer missing'; end if;
  if exists (select 1 from billing_profile where id in (select (x->>'id')::uuid from jsonb_array_elements(j_prof) x)) then raise exception 'ABORT profile id already exists'; end if;
  -- invoice guard (any status, ANY company; commas, spaces and leading zeros ignored): the full CRM number, the bare QB number,
  -- a legacy number equal to either, or any other suffix of the same QB number. Only exceptions: the listed rows of different people in other companies, and this batch's own rows of another
  -- person whose QB number differs only by a leading zero (QB 01200041 and 1200041 are two different invoices).
  if exists (select 1 from accounting_invoice a, (select ltrim(replace(x.leg,',',''),'0') leg, ltrim(x.num,'0') num, replace(x.leg,',','') raw from jsonb_to_recordset(j_inv) x(leg text, num text)) x
             where (ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0') in (x.num, x.leg) or ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0') in (x.leg, x.num)
                    or split_part(ltrim(replace(replace(coalesce(a.number,''),',',''),' ',''),'0'),'-',1) = x.leg or split_part(ltrim(replace(replace(coalesce(a.legacy_qb_invoice_number,''),',',''),' ',''),'0'),'-',1) = x.leg)
                    and not (coalesce(a.import_batch_id,'')=v_batch and a.resident_id<>v_res and replace(coalesce(a.legacy_qb_invoice_number,''),',','')<>x.raw))
    then raise exception 'ABORT invoice exists'; end if;
  if exists (select 1 from accounting_payment a, (select distinct x.qb from jsonb_to_recordset(j_pay) x(qb text)) x where a.llc_id=v_llc and a.qb_payment_id=x.qb) then raise exception 'ABORT payment exists'; end if;
  if exists (select 1 from accounting_payment a, jsonb_to_recordset(j_pay) x(ref text, d date) where a.llc_id=v_llc and x.ref<>'' and ltrim(a.reference_number,'0')=ltrim(x.ref,'0') and a.payment_date=x.d) then raise exception 'ABORT a payment with the same reference and date exists'; end if;
  if exists (select 1 from pni_transaction t, jsonb_to_recordset(j_pni) x(k text) where t.llc_id=v_llc and t.notes like '%batch '||v_batch||'%'||x.k||'%') then raise exception 'ABORT pni exists'; end if;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;

  insert into resident (id, first_name, last_name, date_of_birth, resident_match_key, status, llc_id, move_in_date, discharge_date, discharge_reason, placement_type, assigned_facility_id)
  values (v_res, 'Ay.', 'Mcle.', '1901-01-01', 'ay.|mcle.|1901-01-01', 'discharged', v_llc, '2022-06-08', '2023-06-30',
          'Former resident, created from the QuickBooks legacy import. Moved in 2022-06-08 (QuickBooks customer notes); no move-out date in QuickBooks, last billed day 2023-06-30 (the July 2023 invoice was voided).', 'in_house', null);
  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay, v_res, 1, '2022-06-08', '2023-06-30', 'discharged', v_fac, v_llc, 'in_house', false,
          'Created 2026-12-22 from QuickBooks legacy import (Love and Serenity Home Care, CRM LLC-0008, home #2 Love and Serenity II (5942 Park Village Street)). Moved in 2022-06-08 (QuickBooks customer notes); no move-out date in QuickBooks, last billed day 2023-06-30 (the July 2023 invoice was voided).');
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
  insert into pni_transaction (resident_id,llc_id,txn_type,amount,transaction_date,description,source_name,reference_number,payment_method,reimbursable,notes,written_off_at,written_off_by,write_off_reason)
    select v_res,v_llc,x.t,x.a,x.d,x.ds,x.src,x.ref,x.m,true,'Legacy import from QuickBooks (batch '||v_batch||'). '||x.k||'. '||x.n,
           case when x.wd is not null then (x.wd::timestamp at time zone 'America/Los_Angeles') + interval '12 hours' end, case when x.wd is not null then 'System' end, x.wr
    from jsonb_to_recordset(j_pni) x(k text,t text,a numeric,d date,ds text,src text,ref text,m text,n text,wd date,wr text);
  if not exists (select 1 from resident_note where resident_id=v_res and body like 'Legacy import notes from the old QuickBooks account%') then
    insert into resident_note (id,resident_id,note_type,body,llc_id,pinned,author_role) values (v_note,v_res,'internal','Legacy import notes from the old QuickBooks account (imported 12/16/2026)

Move in 6/8/2022. Rate $4,000, shared room. Billing contact: conservator. Twin sister of another former resident whose QuickBooks billing is all netted to $0.00 (not imported). QuickBooks address: 573 Shaw River Way, and the May 2023 invoice carries the QuickBooks location "Love and Serenity of Elk Grove" (see LS-Q51). QuickBooks invoices for January to April 2023 were entered after the fact and netted to $0.00 against old deposits (no payment record): not imported. Held for review (not imported): QB invoice 496,008 (June 2023, $4,000), whose payment is only a deposit line on the invoice into the bank-feed account "DO NOT USE - Payments to deposit" (see LS-Q52). QB invoice 496,028 (July 2023) is voided.',v_llc,false,'app_manager');
  end if;

  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select jsonb_build_object(
    'resident', (select jsonb_build_object('status',status,'llc',llc_id,'in',move_in_date,'out',discharge_date,'fac',assigned_facility_id,'bed',assigned_bed_id) from resident where id=v_res),
    'stays', (select count(*) from resident_stay where resident_id=v_res),
    'current_stays', (select count(*) from resident_stay where resident_id=v_res and is_current),
    'profiles', (select jsonb_agg(jsonb_build_array(payer_name,status,billing_active,recurring_enabled,next_invoice_date,start_date,end_date,rate_amount) order by start_date,payer_name) from billing_profile where resident_id=v_res),
    'inv[n,date,due,period,total,paid,wo,bal,status,payer]', (select jsonb_agg(jsonb_build_array(number,date,due_date,period_start||'..'||period_end,total,amount_paid,write_offs_applied,balance,status,(select alias from payer_alias where id=payer_alias_id)) order by date,number) from accounting_invoice where resident_id=v_res),
    'inv_by_payer', (select jsonb_object_agg(pa,c) from (select payer_alias_id::text pa, count(*) c from accounting_invoice where resident_id=v_res group by 1) z),
    'inv_count', (select count(*) from accounting_invoice where resident_id=v_res and import_batch_id=v_batch),
    'inv_total', (select coalesce(sum(total),0) from accounting_invoice where resident_id=v_res),
    'inv_wo', (select coalesce(sum(write_offs_applied),0) from accounting_invoice where resident_id=v_res),
    'inv_late_fee_count', (select count(*) from accounting_invoice where resident_id=v_res and late_fee_applied),
    'inv_wo_count', (select count(*) from accounting_invoice where resident_id=v_res and status='write_off'),
    'inv_wrong_profile', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_res and (b.payer_alias_id<>i.payer_alias_id or b.resident_id<>v_res or i.period_start<b.start_date or i.period_end>b.end_date)),
    'inv_due_missing', (select count(*) from accounting_invoice where resident_id=v_res and due_date is null),
    'overlap_existing', (select count(*) from accounting_invoice i join payer_alias pi on pi.id=i.payer_alias_id join accounting_invoice a on a.resident_id=i.resident_id and a.id<>i.id and a.import_batch_id is distinct from v_batch and coalesce(a.status,'')<>'void' and a.voided_at is null and not coalesce(a.is_soft_deleted,false) and a.period_start is not null and a.period_end is not null and daterange(a.period_start,a.period_end,'[]') && daterange(i.period_start,i.period_end,'[]') join payer_alias pa on pa.id=a.payer_alias_id where i.resident_id=v_res and i.import_batch_id=v_batch and split_part(pa.canonical,'_',1)=split_part(pi.canonical,'_',1)),
    'inv_no_profile', (select count(*) from accounting_invoice where resident_id=v_res and (billing_profile_id is null or customer_id is null or payer_alias_id is null)),
    'pay_wrong_payer', (select count(*) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id where p.resident_id=v_res and (p.payer_alias_id<>i.payer_alias_id or p.customer_id<>i.customer_id)),
    'inv_balance', (select coalesce(sum(balance),0) from accounting_invoice where resident_id=v_res),
    'identity_fail', (select count(*) from accounting_invoice where resident_id=v_res and total <> amount_paid+credits_applied+write_offs_applied+balance),
    'line_count', (select count(*) from invoice_line_item where resident_id=v_res),
    'line_total', (select coalesce(sum(amount),0) from invoice_line_item where resident_id=v_res),
    'line_vs_invoice_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and total <> (select sum(amount) from invoice_line_item where invoice_id=i.id)),
    'pay[qb,inv,amt,date,method,ref]', (select jsonb_agg(jsonb_build_array(qb_payment_id,(select number from accounting_invoice where id=p.invoice_id),amount,payment_date,method,reference_number) order by payment_date,qb_payment_id,amount) from accounting_payment p where resident_id=v_res),
    'pay_count', (select count(*) from accounting_payment where resident_id=v_res),
    'pay_total', (select coalesce(sum(amount),0) from accounting_payment where resident_id=v_res),
    'pay_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_res and amount_paid <> coalesce((select sum(amount) from accounting_payment where invoice_id=i.id),0)),
    'notes', (select count(*) from resident_note where resident_id=v_res),
    'pni[type,amt,date,desc,src,ref,method]', (select jsonb_agg(jsonb_build_array(txn_type,amount,transaction_date,description,source_name,reference_number,payment_method) order by transaction_date,txn_type,amount) from pni_transaction where resident_id=v_res),
    'pni_count', (select count(*) from pni_transaction where resident_id=v_res),
    'pni_deposits', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='deposit'),
    'pni_purchases', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and txn_type='purchase'),
    'pni_written_off', (select coalesce(sum(amount),0) from pni_transaction where resident_id=v_res and written_off_at is not null and written_off_by='System' and txn_type='purchase'),
    'pni_written_off_count', (select count(*) from pni_transaction where resident_id=v_res and written_off_at is not null),
    'assignments', (select count(*) from assignment where resident_id=v_res),
    'new_alerts', a1-a0, 'new_tasks', t1-t0,
    'placement_payout_rows_new', (select count(*) from placement_payout)-pp0
  ) into v_out;
  if (v_out->>'inv_count')::int <> 1 or (v_out->>'inv_total')::numeric <> 4000.0 or (v_out->>'pay_total')::numeric <> 4000.0
     or (v_out->>'inv_wo')::numeric <> 0.0 or (v_out->>'inv_wo_count')::int <> 0 or (v_out->>'inv_late_fee_count')::int <> 0 or (v_out->>'line_total')::numeric <> 4000.0 or (v_out->>'line_count')::int <> 1 or (v_out->>'pay_count')::int <> 1
     or (v_out->>'inv_balance')::numeric <> 0 or (v_out->>'identity_fail')::int <> 0 or (v_out->>'inv_wrong_profile')::int <> 0 or (v_out->>'inv_no_profile')::int <> 0 or (v_out->>'pay_wrong_payer')::int <> 0 or (v_out->>'pay_inv_mismatch')::int <> 0
     or (v_out->>'line_vs_invoice_mismatch')::int <> 0 or (v_out->>'stays')::int <> 1 or (v_out->>'current_stays')::int <> 0 or (v_out->>'inv_due_missing')::int <> 0 or (v_out->>'overlap_existing')::int <> 0
     or (v_out->>'pni_count')::int <> 0 or (v_out->>'pni_deposits')::numeric <> 0.0 or (v_out->>'pni_purchases')::numeric <> 0.0 or (v_out->>'pni_written_off')::numeric <> 0.0 or (v_out->>'pni_written_off_count')::int <> 0
     or (v_out->>'assignments')::int <> 0 or (v_out->>'notes')::int <> 1 or jsonb_array_length(v_out->'profiles') <> 1
     or (v_out->'resident'->>'bed') is not null or (v_out->'inv_by_payer') <> '{"4c9964f7-ab4c-4dd0-be7d-dc6208a7d629": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'placement_payout_rows_new')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'QB legacy import Ay.Mcle. committed: %', v_out;
 exception when others then
  raise warning 'QB legacy import Ay.Mcle. skipped, nothing written: %', sqlerrm;
 end;
end $imp$;
