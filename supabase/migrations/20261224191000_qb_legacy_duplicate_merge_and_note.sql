-- B23 (2026-12-23): two record fixes after leadership answers. Data only: no table, column, policy, grant or function changes.
-- Migration version stamp: set at merge time (later than the live ledger max; it was 20261224173000 when this was built).
--
-- Block 1 (Q.B.): the Golden Heritage resident (LLC-0003, 3b8f0c11-...b11002, "keep") and the Sacramento Senior Living placeholder
--   (LLC-0010, 65dc2242-...6c, "dup") are the same person (leadership decision 12/23/2026). The dup's January 2025 billing (invoice
--   2171115-QB 3,500.00 paid, its line, payment QB 1701 / check 138, its ended Private Pay (Full) profile and its import note) moves to
--   keep by exact id; keep gets stay #2 (2025-01-01..2025-01-31, LLC-0010 home #25, not current) and discharge_date 2025-01-31 (only if
--   it is still 2024-12-31). The dup record is NOT deleted: its stay #1 stays, and it gets an internal note saying it is a duplicate.
--   Invoice and payment amounts, balances, statuses, numbers, LLC and facility are not changed.
-- Block 2 (E.M.): one internal note on d663498e-...26 about the move-out and the held $443.82. No other change.
-- Each block is GUARDED and all-or-nothing (inner begin..exception -> RAISE WARNING), so this file cannot fail the deploy and a re-run
-- writes nothing. Identity is checked by id plus md5 of the stored name (placeholder or filled). No names in this file.
-- Proof: local Postgres 16 copy of the live rows with the live trigger functions (md5-checked); see b23/localproof.txt and REPORT.md.

do $b23qb$
declare
  v_dry boolean := false;
  v_keep uuid := '3b8f0c11-b110-4f11-9a11-000000b11002';
  v_dup  uuid := '65dc2242-0453-5012-a21e-8896111a5b6c';
  v_inv  uuid := '14fcabe2-d0ca-48a4-9def-c4ad52037fc7';
  v_line uuid := 'c92ea0d2-171a-4630-91e5-656d715db772';
  v_pay  uuid := 'dfb6e40e-ceab-4eaa-8ea9-ef51875c8776';
  v_prof uuid := 'f9283772-3ca4-53dd-8c22-b4822daa532f';
  v_note uuid := '07b952c3-04a5-5917-8f32-a2d364415273';
  v_dstay uuid := 'a192c3c0-add2-5c1c-8aa8-400c350e049f';
  v_kstay1 uuid := '08a46c41-647b-5600-810b-928105f48aad';
  v_fac  uuid := '73b2db90-3961-4e3e-9df7-3289eb0c9412';
  v_stay2 uuid := '3df8388c-31e6-5e3a-9949-9c18d4e93679';
  v_dnote uuid := '22ff0afc-ffec-5d32-bbcc-c1d7d5b00383';
  v_moved uuid[];
  r record; v_n bigint; v_hits text := ''; v_rc int; v_disch_changed boolean := false;
  a0 bigint; t0 bigint; pp0 bigint; cc0 bigint; ce0 bigint; blo0 text; a1 bigint; t1 bigint;
  v_fp_moved0 text; v_fp_moved1 text; v_fp_keep0 text; v_fp_keep1 text; v_fp_dup0 text; v_fp_dup1 text; v_out jsonb;
begin
 begin
  v_moved := array[v_inv, v_line, v_pay, v_prof, v_note];
  -- identity (md5 of lower(first||' '||last): keep = filled name or its import placeholder; dup = its placeholder or the filled name)
  if not exists (select 1 from resident where id=v_keep and llc_id='LLC-0003' and not coalesce(is_soft_deleted,false)
                 and md5(lower(first_name||' '||last_name)) in ('d2ca748033190fac475a11d4ff1dcf45','8a95ff55e16a5c4a0a7cb66e63b47b78')) then raise exception 'ABORT keep identity'; end if;
  if not exists (select 1 from resident where id=v_dup and llc_id='LLC-0010' and not coalesce(is_soft_deleted,false)
                 and md5(lower(first_name||' '||last_name)) in ('57c4d67c6fa72bdfe216a1dec50e0360','d2ca748033190fac475a11d4ff1dcf45')) then raise exception 'ABORT dup identity'; end if;
  if exists (select 1 from resident_stay where id=v_stay2) or exists (select 1 from resident_note where id=v_dnote) then raise exception 'ABORT already applied (stay #2 or duplicate note id exists)'; end if;
  if not exists (select 1 from facility where id=v_fac and llc_id='LLC-0010') then raise exception 'ABORT facility'; end if;
  -- keep: exactly stay #1 (2024-09-20..2024-12-31), no stay #2, nothing current, nothing overlapping January 2025
  if (select count(*) from resident_stay where resident_id=v_keep) <> 1
     or not exists (select 1 from resident_stay where id=v_kstay1 and resident_id=v_keep and stay_number=1 and not is_current and discharge_date='2024-12-31')
    then raise exception 'ABORT keep stays differ from expected'; end if;
  if exists (select 1 from accounting_invoice where resident_id=v_keep and id<>v_inv and coalesce(status,'')<>'void' and not coalesce(is_soft_deleted,false)
             and period_start<='2025-01-31' and period_end>='2025-01-01') then raise exception 'ABORT keep already has a January 2025 invoice'; end if;
  -- dup: exactly these rows, as read from live 2026-12-23
  if (select array_agg(id) from accounting_invoice where resident_id=v_dup) is distinct from array[v_inv]
     or not exists (select 1 from accounting_invoice where id=v_inv and number='2171115-QB' and llc_id='LLC-0010' and total=3500 and amount_paid=3500 and balance=0
                    and credits_applied=0 and write_offs_applied=0 and status='paid' and period_start='2025-01-01' and period_end='2025-01-31'
                    and billing_profile_id=v_prof and voided_at is null and not coalesce(is_soft_deleted,false)) then raise exception 'ABORT dup invoice differs'; end if;
  if (select array_agg(id) from invoice_line_item where resident_id=v_dup) is distinct from array[v_line]
     or (select array_agg(id) from invoice_line_item where invoice_id=v_inv) is distinct from array[v_line]
     or not exists (select 1 from invoice_line_item where id=v_line and amount=3500) then raise exception 'ABORT dup invoice line differs'; end if;
  if (select array_agg(id) from accounting_payment where resident_id=v_dup) is distinct from array[v_pay]
     or (select array_agg(id) from accounting_payment where invoice_id=v_inv) is distinct from array[v_pay]
     or not exists (select 1 from accounting_payment where id=v_pay and qb_payment_id='1701' and amount=3500 and payment_date='2024-12-23' and reference_number='138'
                    and llc_id='LLC-0010' and coalesce(status,'')='completed' and not coalesce(is_soft_deleted,false)) then raise exception 'ABORT dup payment differs'; end if;
  if (select array_agg(id) from billing_profile where resident_id=v_dup) is distinct from array[v_prof]
     or not exists (select 1 from billing_profile where id=v_prof and status='ended' and not coalesce(billing_active,false) and not coalesce(recurring_enabled,false) and next_invoice_date is null)
    then raise exception 'ABORT dup profile differs'; end if;
  if (select array_agg(id) from resident_note where resident_id=v_dup) is distinct from array[v_note] then raise exception 'ABORT dup notes differ'; end if;
  if (select array_agg(id) from resident_stay where resident_id=v_dup) is distinct from array[v_dstay] then raise exception 'ABORT dup stays differ'; end if;
  -- dup: nothing anywhere else. Every base table with a resident_id column, plus every column with a foreign key to resident.
  -- audit_log is history (it keeps the dup's insert events) and is the only table allowed to hold the dup id.
  for r in (select c.table_schema s, c.table_name t, c.column_name col from information_schema.columns c
              join information_schema.tables tb on tb.table_schema=c.table_schema and tb.table_name=c.table_name and tb.table_type='BASE TABLE'
             where c.table_schema not in ('pg_catalog','information_schema') and c.column_name='resident_id'
            union
            select n.nspname, cl.relname, a.attname from pg_constraint k join pg_class cl on cl.oid=k.conrelid join pg_namespace n on n.oid=cl.relnamespace
              join pg_attribute a on a.attrelid=k.conrelid and a.attnum=any(k.conkey)
             where k.contype='f' and k.confrelid='public.resident'::regclass and cl.relkind in ('r','p')) loop
    continue when r.s='public' and r.t in ('accounting_invoice','invoice_line_item','accounting_payment','billing_profile','resident_note','resident_stay','audit_log');
    execute format('select count(*) from %I.%I where %I::text = $1', r.s, r.t, r.col) into v_n using v_dup::text;
    if v_n > 0 then v_hits := v_hits || format(' %s.%s=%s', r.t, r.col, v_n); end if;
  end loop;
  if v_hits <> '' then raise exception 'ABORT dup has other rows:%', v_hits; end if;
  if exists (select 1 from system_alert s where to_jsonb(s)::text like any (array['%'||v_dup||'%','%'||v_inv||'%','%'||v_pay||'%']))
     or exists (select 1 from task s where to_jsonb(s)::text like any (array['%'||v_dup||'%','%'||v_inv||'%','%'||v_pay||'%']))
    then raise exception 'ABORT an alert or task names the dup, its invoice or its payment'; end if;

  -- before
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into pp0 from placement_payout;
  select count(*) into cc0 from collection_case; select count(*) into ce0 from collection_effort;
  select md5(coalesce(string_agg(to_jsonb(o)::text, ',' order by o.id),'')) into blo0 from bed_lease_payout_obligation o;
  select md5(coalesce((select string_agg((to_jsonb(x) - 'resident_id' - 'updated_at')::text, ',' order by x.id) from accounting_invoice x where id=v_inv),'')
          || coalesce((select string_agg((to_jsonb(x) - 'resident_id')::text, ',' order by x.id) from invoice_line_item x where id=v_line),'')
          || coalesce((select string_agg((to_jsonb(x) - 'resident_id' - 'updated_at')::text, ',' order by x.id) from accounting_payment x where id=v_pay),'')
          || coalesce((select string_agg((to_jsonb(x) - 'resident_id' - 'updated_at')::text, ',' order by x.id) from billing_profile x where id=v_prof),'')
          || coalesce((select string_agg((to_jsonb(x) - 'resident_id' - 'updated_at')::text, ',' order by x.id) from resident_note x where id=v_note),'')) into v_fp_moved0;
  select md5(coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from accounting_invoice x where resident_id=v_keep),'')
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from invoice_line_item x where resident_id=v_keep),'')
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from accounting_payment x where resident_id=v_keep),'')
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from billing_profile x where resident_id=v_keep),'')
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from resident_note x where resident_id=v_keep),'')
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from resident_stay x where resident_id=v_keep),'')) into v_fp_keep0;
  select md5((to_jsonb(r0) - 'updated_at')::text || coalesce((select to_jsonb(s)::text from resident_stay s where id=v_dstay),'')) into v_fp_dup0 from resident r0 where id=v_dup;

  -- move, by exact id and current owner; each must touch exactly one row
  update accounting_invoice set resident_id=v_keep where id=v_inv and resident_id=v_dup; get diagnostics v_rc = row_count; if v_rc<>1 then raise exception 'ABORT invoice move %', v_rc; end if;
  update invoice_line_item set resident_id=v_keep where id=v_line and resident_id=v_dup; get diagnostics v_rc = row_count; if v_rc<>1 then raise exception 'ABORT line move %', v_rc; end if;
  update accounting_payment set resident_id=v_keep where id=v_pay and resident_id=v_dup; get diagnostics v_rc = row_count; if v_rc<>1 then raise exception 'ABORT payment move %', v_rc; end if;
  update billing_profile set resident_id=v_keep where id=v_prof and resident_id=v_dup; get diagnostics v_rc = row_count; if v_rc<>1 then raise exception 'ABORT profile move %', v_rc; end if;
  update resident_note set resident_id=v_keep where id=v_note and resident_id=v_dup; get diagnostics v_rc = row_count; if v_rc<>1 then raise exception 'ABORT note move %', v_rc; end if;

  insert into resident_stay (id, resident_id, stay_number, move_in_date, discharge_date, discharge_reason, facility_id, llc_id, placement_type, is_current, notes)
  values (v_stay2, v_keep, 2, '2025-01-01', '2025-01-31', 'discharged', v_fac, 'LLC-0010', 'in_house', false,
    'Created 2026-12-23 from the Sacramento Senior Living QuickBooks record (CRM LLC-0010, home #25 Sacramento Senior Living; invoice 2171115 for January 2025, paid by check 138). '
    || 'Leadership confirmed on 12/23/2026 that this is the same person as the Golden Heritage record, so the stay and its billing were moved here per leadership decision. '
    || 'The 1/31/2025 move-out is the end of that January invoice period (QuickBooks records no move-out date).');
  update resident set discharge_date='2025-01-31' where id=v_keep and discharge_date='2024-12-31';
  get diagnostics v_rc = row_count; v_disch_changed := v_rc = 1;

  insert into resident_note (id, resident_id, note_type, body, llc_id, pinned, author_role) values (v_dnote, v_dup, 'internal',
'Duplicate record (12/23/2026)

This record is a duplicate of resident ' || v_keep || ' (the Golden Heritage record, LLC-0003). Leadership confirmed on 12/23/2026 that both are the same person. Per leadership decision, all billing on this record (invoice 2171115-QB for January 2025, its line, payment QB 1701 / check 138, the Private Pay (Full) profile and the QuickBooks import note) was moved to that record on 12/23/2026, and that record now has the January 2025 stay as stay #2. This record and its stay #1 are kept until deletion is approved. Do not add billing here.',
    'LLC-0010', false, 'app_manager');

  -- after
  select count(*) into a1 from system_alert; select count(*) into t1 from task;
  select md5(coalesce((select string_agg((to_jsonb(x) - 'resident_id' - 'updated_at')::text, ',' order by x.id) from accounting_invoice x where id=v_inv),'')
          || coalesce((select string_agg((to_jsonb(x) - 'resident_id')::text, ',' order by x.id) from invoice_line_item x where id=v_line),'')
          || coalesce((select string_agg((to_jsonb(x) - 'resident_id' - 'updated_at')::text, ',' order by x.id) from accounting_payment x where id=v_pay),'')
          || coalesce((select string_agg((to_jsonb(x) - 'resident_id' - 'updated_at')::text, ',' order by x.id) from billing_profile x where id=v_prof),'')
          || coalesce((select string_agg((to_jsonb(x) - 'resident_id' - 'updated_at')::text, ',' order by x.id) from resident_note x where id=v_note),'')) into v_fp_moved1;
  select md5(coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from accounting_invoice x where resident_id=v_keep and id<>all(v_moved)),'')
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from invoice_line_item x where resident_id=v_keep and id<>all(v_moved)),'')
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from accounting_payment x where resident_id=v_keep and id<>all(v_moved)),'')
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from billing_profile x where resident_id=v_keep and id<>all(v_moved)),'')
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from resident_note x where resident_id=v_keep and id<>all(v_moved)),'')
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from resident_stay x where resident_id=v_keep and id<>v_stay2),'')) into v_fp_keep1;
  select md5((to_jsonb(r0) - 'updated_at')::text || coalesce((select to_jsonb(s)::text from resident_stay s where id=v_dstay),'')) into v_fp_dup1 from resident r0 where id=v_dup;
  select jsonb_build_object(
    'moved_rows_unchanged_except_owner', v_fp_moved0=v_fp_moved1,
    'keep_existing_rows_unchanged', v_fp_keep0=v_fp_keep1,
    'dup_row_and_stay_unchanged', v_fp_dup0=v_fp_dup1,
    'keep_inv', (select jsonb_build_object('n',count(*),'total',sum(total),'paid',sum(amount_paid),'bal',sum(balance),'wo',sum(credits_applied+write_offs_applied)) from accounting_invoice where resident_id=v_keep),
    'keep_lines', (select jsonb_build_object('n',count(*),'sum',sum(amount)) from invoice_line_item where resident_id=v_keep),
    'keep_pay', (select jsonb_build_object('n',count(*),'sum',sum(amount)) from accounting_payment where resident_id=v_keep),
    'keep_profiles', (select count(*) from billing_profile where resident_id=v_keep),
    'keep_notes', (select count(*) from resident_note where resident_id=v_keep),
    'keep_stays', (select jsonb_agg(jsonb_build_array(stay_number,move_in_date,discharge_date,llc_id,facility_id,is_current) order by stay_number) from resident_stay where resident_id=v_keep),
    'keep_discharge_date', (select discharge_date from resident where id=v_keep), 'keep_discharge_changed', v_disch_changed,
    'moved_inv', (select jsonb_build_array(number,llc_id,facility_id,total,amount_paid,balance,status,billing_profile_id) from accounting_invoice where id=v_inv),
    'moved_pay', (select jsonb_build_array(qb_payment_id,amount,payment_date,invoice_id,llc_id) from accounting_payment where id=v_pay),
    'pay_vs_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_keep and amount_paid <> coalesce((select sum(amount) from accounting_payment p where p.invoice_id=i.id and not coalesce(p.is_soft_deleted,false)),0)),
    'line_vs_inv_mismatch', (select count(*) from accounting_invoice i where resident_id=v_keep and total <> coalesce((select sum(amount) from invoice_line_item l where l.invoice_id=i.id),0)),
    'inv_profile_owner_mismatch', (select count(*) from accounting_invoice i join billing_profile b on b.id=i.billing_profile_id where i.resident_id=v_keep and b.resident_id<>v_keep),
    'dup_left', (select jsonb_build_object('inv',(select count(*) from accounting_invoice where resident_id=v_dup),'lines',(select count(*) from invoice_line_item where resident_id=v_dup),
                   'pay',(select count(*) from accounting_payment where resident_id=v_dup),'prof',(select count(*) from billing_profile where resident_id=v_dup),
                   'notes',(select count(*) from resident_note where resident_id=v_dup),'stays',(select count(*) from resident_stay where resident_id=v_dup))),
    'new_alerts', a1-a0, 'new_tasks', t1-t0, 'new_placement_payouts', (select count(*) from placement_payout)-pp0,
    'new_collection_cases', (select count(*) from collection_case)-cc0, 'new_collection_efforts', (select count(*) from collection_effort)-ce0,
    'bed_lease_obligations_unchanged', blo0 = (select md5(coalesce(string_agg(to_jsonb(o)::text, ',' order by o.id),'')) from bed_lease_payout_obligation o)
  ) into v_out;
  if not (v_out->>'moved_rows_unchanged_except_owner')::boolean or not (v_out->>'keep_existing_rows_unchanged')::boolean or not (v_out->>'dup_row_and_stay_unchanged')::boolean
     or v_out->'keep_inv' <> '{"n": 5, "total": 15166.60, "paid": 15166.60, "bal": 0, "wo": 0}'::jsonb
     or v_out->'keep_lines' <> '{"n": 5, "sum": 15166.60}'::jsonb or v_out->'keep_pay' <> '{"n": 5, "sum": 15166.60}'::jsonb
     or (v_out->>'keep_profiles')::int <> 2 or (v_out->>'keep_notes')::int <> 2
     or v_out->'keep_stays' <> jsonb_build_array(jsonb_build_array(1,'2024-09-20','2024-12-31','LLC-0003',null,false), jsonb_build_array(2,'2025-01-01','2025-01-31','LLC-0010',v_fac,false))
     or (v_out->>'keep_discharge_date') is distinct from '2025-01-31'
     or v_out->'moved_inv' <> jsonb_build_array('2171115-QB','LLC-0010',v_fac,3500,3500,0,'paid',v_prof)
     or v_out->'moved_pay' <> jsonb_build_array('1701',3500,'2024-12-23',v_inv,'LLC-0010')
     or (v_out->>'pay_vs_inv_mismatch')::int <> 0 or (v_out->>'line_vs_inv_mismatch')::int <> 0 or (v_out->>'inv_profile_owner_mismatch')::int <> 0
     or v_out->'dup_left' <> '{"inv": 0, "lines": 0, "pay": 0, "prof": 0, "notes": 1, "stays": 1}'::jsonb
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'new_placement_payouts')::int <> 0
     or (v_out->>'new_collection_cases')::int <> 0 or (v_out->>'new_collection_efforts')::int <> 0 or not (v_out->>'bed_lease_obligations_unchanged')::boolean then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'B23 Q.B. duplicate merge committed: %', v_out;
 exception when others then
  raise warning 'B23 Q.B. duplicate merge skipped, nothing written: %', sqlerrm;
 end;
end $b23qb$;

do $b23em$
declare
  v_dry boolean := false;
  v_res uuid := 'd663498e-ba3d-512e-adca-7583ea689126';
  v_note uuid := '2f33be37-77ff-50f8-8d7f-747dcf61d23f';
  v_start text := 'Move-out per the weekly report (added 12/23/2026)';
  v_n0 int; a0 bigint; t0 bigint; ce0 bigint; v_fp0 text; v_fp1 text; v_out jsonb;
begin
 begin
  if not exists (select 1 from resident where id=v_res and llc_id='LLC-0007' and not coalesce(is_soft_deleted,false)
                 and md5(lower(first_name||' '||last_name)) in ('a4b959a0ee3623c14e48083a694f90cd','5802f107840fbfe5edad3d6d877901a5')) then raise exception 'ABORT identity'; end if;
  if exists (select 1 from resident_note where resident_id=v_res and body like v_start||'%') or exists (select 1 from resident_note where id=v_note)
    then raise exception 'SKIP the note already exists'; end if;
  -- the facts the note states, as read from live 2026-12-23
  if (select count(*) from resident_stay where resident_id=v_res) <> 1
     or not exists (select 1 from resident_stay where resident_id=v_res and stay_number=1 and not is_current and discharge_date='2024-10-31')
    then raise exception 'ABORT stay history differs (expected one stay ending 2024-10-31)'; end if;
  if (select jsonb_build_array(count(*), sum(p.amount), count(distinct p.invoice_id)) from accounting_payment p join accounting_invoice i on i.id=p.invoice_id
        where p.resident_id=v_res and p.qb_payment_id='413' and p.payment_date='2024-11-04' and p.method='cash' and not coalesce(p.is_soft_deleted,false)
          and i.payer_alias_id='8b9b9573-03e5-488f-80c8-a750ce08d6f2') <> '[5, 5564.00, 5]'::jsonb
     or exists (select 1 from accounting_payment where resident_id=v_res and qb_payment_id='413' and payer_alias_id is distinct from '8b9b9573-03e5-488f-80c8-a750ce08d6f2')
    then raise exception 'ABORT QB payment 413 rows differ (expected 5 x Private Pay, 5,564.00)'; end if;
  select count(*) into v_n0 from resident_note where resident_id=v_res;
  select count(*) into a0 from system_alert; select count(*) into t0 from task; select count(*) into ce0 from collection_effort;
  select md5(to_jsonb(r)::text
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from resident_stay x where resident_id=v_res),'')
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from accounting_invoice x where resident_id=v_res),'')
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from accounting_payment x where resident_id=v_res),'')
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from resident_note x where resident_id=v_res),'')) into v_fp0 from resident r where id=v_res;

  insert into resident_note (id, resident_id, note_type, body, llc_id, pinned, author_role) values (v_note, v_res, 'internal', v_start || '

The weekly report says he moved out of home #27 as of 11/20/2024 and will not return. QuickBooks billing ended on 10/31/2024 and the November invoice (QB 100788) was voided, so the stay history keeps 10/31/2024 as the last day.

The 11/4/2024 cash receipt of $6,007.82 (QB payment 413) is in the CRM as $5,564.00 on five Private Pay (Resident''s Portion) invoices (May to September 2024, 1,112.80 each). The other $443.82 is held as a possible overpayment (open question LG-Q15) and is not in the CRM.',
    'LLC-0007', false, 'app_manager');

  select md5(to_jsonb(r)::text
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from resident_stay x where resident_id=v_res),'')
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from accounting_invoice x where resident_id=v_res),'')
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from accounting_payment x where resident_id=v_res),'')
          || coalesce((select string_agg(to_jsonb(x)::text, ',' order by x.id) from resident_note x where resident_id=v_res and id<>v_note),'')) into v_fp1 from resident r where id=v_res;
  select jsonb_build_object('notes', (select count(*) from resident_note where resident_id=v_res), 'notes_before', v_n0, 'other_rows_unchanged', v_fp0=v_fp1,
    'new_alerts', (select count(*) from system_alert)-a0, 'new_tasks', (select count(*) from task)-t0, 'new_collection_efforts', (select count(*) from collection_effort)-ce0) into v_out;
  if (v_out->>'notes')::int <> v_n0+1 or not (v_out->>'other_rows_unchanged')::boolean
     or (v_out->>'new_alerts')::int <> 0 or (v_out->>'new_tasks')::int <> 0 or (v_out->>'new_collection_efforts')::int <> 0 then
    raise exception 'ABORT post-check failed: %', v_out;
  end if;
  if v_dry then raise exception 'DRY RUN (rolled back): %', v_out; end if;
  raise notice 'B23 E.M. note committed: %', v_out;
 exception when others then
  raise warning 'B23 E.M. note skipped, nothing written: %', sqlerrm;
 end;
end $b23em$;
