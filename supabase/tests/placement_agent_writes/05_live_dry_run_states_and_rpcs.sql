-- LIVE dry run, four states plus the two invoker RPCs. ONE implicit transaction that ends in an unconditional RAISE EXCEPTION, so
-- nothing persists: every migration statement runs inside a sub-block that is rolled back, and every probe write runs in its own
-- rolled-back sub-block. Not an apply (CLAUDE.md section 0A rule 1). Ran on live 2026-11-28; afterwards live gate hashes, the ledger
-- (max 20261127182000, 528 rows) and invoice / profile / alias row counts were as before.
--
--   A  live today       B  this PR only (gate functions)       C  #1240 only (head c6f6521, comments stripped)       D  #1240 then this PR
--
-- Probe letters per login (real JWT subject, role 'authenticated'), after the gate value (t/f = can_write_billing_data()):
--   invoice I,U | billing_profile I,U | payer_alias I,U | intercompany_transfer U | payment U, line item U, collection case U |
--   line item I, billing_audit_log I
--   W = took effect (rolled back)   - = refused (42501) or no visible row   x = admitted by the policy, failed on a later constraint
-- RPC probes (zz_rpc): as a placement agent ("pl") and an executive director ("ex"), call discharge_resident / transfer_resident for real,
-- read the result and the resident's billing state inside the same sub-block, then roll back.
--
-- The three resident / bed ids below are PLACEHOLDERS so no record id is committed. Pick them with this read-only query (it found the
-- ones used on 2026-11-28): a resident with exactly one active assignment who has (1) only calendar-based active profiles, (2) a
-- usage-based (MasterCare) active profile, and a vacant bed in a different home than (2)'s current bed.
--   with act as (select a.resident_id, rm.facility_id from assignment a join resident r on r.id=a.resident_id join bed b on b.id=a.bed_id
--                  join room rm on rm.id=b.room_id where a.status='active' and r.status='active' and coalesce(r.is_soft_deleted,false)=false),
--        prof as (select bp.resident_id, bool_or(pa.billing_type='usage_based') u, bool_or(pa.billing_type='calendar_based') c
--                   from billing_profile bp left join payer_alias pa on pa.id=bp.payer_alias_id
--                  where bp.status='active' and coalesce(bp.is_soft_deleted,false)=false group by 1),
--        one as (select resident_id from assignment where status='active' group by 1 having count(*)=1)
--   select 'calendar_only' k, resident_id from act join prof using(resident_id) join one using(resident_id) where c and not u limit 1
--   union all select 'usage', resident_id from act join prof using(resident_id) join one using(resident_id) where u limit 1;
--   -- vacant bed in another home: bed b2 join room r2 where r2.facility_id <> <the usage resident's current facility> and no active assignment.
--
-- RESULT (2026-11-28, 8 active logins; letters as above; "pl" = placement agent, "ex" = executive director):
--   placement_agent (2 logins)   A today t  xW WW WW - WWW WW | B this PR f  -- -- -- - WWW WW | C #1240 t  xW WW WW - -W- WW | D both f  -- -- -- - --- --
--   compliance_manager (2)       A t xW WW WW - WWW WW        | B t (same)                      | C t xW WW WW - -W- WW      | D t (same as C)
--   accounting mgr / app mgr / executive / office mgr: identical in A, B, C and D
--   A pl dischargeCal  ok, active profiles after = 0      B pl dischargeCal   ok, active profiles after = 1  (billing NOT ended, silent)
--   A pl dischargeUse  ok, 1 new invoice                  B pl dischargeUse   RAISED 42501 (accounting_invoice)
--   A pl transferUse   ok, final invoice created          B pl transferUse    ok, NO invoice, final_invoice.success=false, RLS error
--   A/B ex transferUse ok, final invoice created (identical before and after)
create or replace function pg_temp.zz_try(p_sql text) returns text language plpgsql as $f$
declare v_n bigint := 0;
begin
  begin
    execute p_sql;
    get diagnostics v_n = row_count;
    raise exception 'ZZUNDO';
  exception when others then
    if sqlerrm = 'ZZUNDO' then return case when v_n > 0 then 'W' else '-' end; end if;
    return case when sqlstate = '42501' then '-' else 'x' end;
  end;
end $f$;

create or replace function pg_temp.zz_sig(p_uid uuid) returns text language plpgsql as $f$
declare v_gate boolean; v_sig text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  set local role authenticated;
  v_gate := public.can_write_billing_data();
  v_sig := pg_temp.zz_try($q$insert into public.accounting_invoice (llc_id) values ('ZZ-DRYRUN')$q$)
        || pg_temp.zz_try($q$update public.accounting_invoice set llc_id = llc_id where id = (select id from public.accounting_invoice limit 1)$q$) || ' '
        || pg_temp.zz_try($q$insert into public.billing_profile (resident_id, payer_name) select resident_id, 'ZZ-DRYRUN' from public.billing_profile limit 1$q$)
        || pg_temp.zz_try($q$update public.billing_profile set payer_name = payer_name where id = (select id from public.billing_profile limit 1)$q$) || ' '
        || pg_temp.zz_try($q$insert into public.payer_alias (alias, canonical) values ('ZZ-DRYRUN', 'zz_dryrun')$q$)
        || pg_temp.zz_try($q$update public.payer_alias set alias = alias where id = (select id from public.payer_alias limit 1)$q$) || ' '
        || pg_temp.zz_try($q$update public.intercompany_transfer set amount = amount where id = (select id from public.intercompany_transfer limit 1)$q$) || ' '
        || pg_temp.zz_try($q$update public.accounting_payment set amount = amount where id = (select id from public.accounting_payment limit 1)$q$)
        || pg_temp.zz_try($q$update public.invoice_line_item set amount = amount where id = (select id from public.invoice_line_item limit 1)$q$)
        || pg_temp.zz_try($q$update public.collection_case set status = status where id = (select id from public.collection_case limit 1)$q$) || ' '
        || pg_temp.zz_try($q$insert into public.invoice_line_item (invoice_id, description, unit_price, amount) select id, 'ZZ-DRYRUN', 1, 1 from public.accounting_invoice limit 1$q$)
        || pg_temp.zz_try($q$insert into public.billing_audit_log (entity_type, action) values ('zz_dryrun', 'zz_dryrun')$q$);
  reset role;
  return left(v_gate::text, 1) || ' ' || v_sig;
end $f$;

create or replace function pg_temp.zz_rpc(p_uid uuid, p_kind text, p_rid uuid, p_bed uuid) returns text language plpgsql as $f$
declare v_out text; v_res jsonb; v_act int; v_inv0 int; v_inv1 int; v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  begin
    select count(*) into v_inv0 from public.accounting_invoice where resident_id = p_rid;
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', p_uid::text, true);
    set local role authenticated;
    if p_kind = 'discharge' then
      v_res := public.discharge_resident(p_rid, v_today, 'discharged', null, 'ZZ dry run');
    else
      v_res := public.transfer_resident(p_rid, p_bed, v_today);
    end if;
    reset role;
    select count(*) into v_act from public.billing_profile where resident_id = p_rid and status = 'active';
    select count(*) into v_inv1 from public.accounting_invoice where resident_id = p_rid;
    v_out := format('ok success=%s activeProfilesAfter=%s newInvoices=%s finalInvoiceOk=%s err=%s',
      v_res->>'success', v_act, v_inv1 - v_inv0, coalesce(v_res->'final_invoice'->>'success', '-'), left(coalesce(v_res->'final_invoice'->>'error', ''), 70));
    raise exception 'ZZUNDO';
  exception when others then
    if sqlerrm = 'ZZUNDO' then return v_out; end if;
    return 'RAISED ' || sqlstate || ' ' || left(sqlerrm, 70);
  end;
end $f$;

do $dry$
declare
  v_ids uuid[]; v_roles text[]; i int; r record; v_out text := '';
  sA text[] := '{}'; sB text[] := '{}'; sC text[] := '{}'; sD text[] := '{}';
  v_pl uuid; v_ex uuid; v_rpc text := '';
  rid_cal uuid := '00000000-0000-0000-0000-000000000001';   -- PLACEHOLDER: calendar-only resident, see header
  rid_use uuid := '00000000-0000-0000-0000-000000000002';   -- PLACEHOLDER: usage-based (MasterCare) resident
  bed_x   uuid := '00000000-0000-0000-0000-000000000003';   -- PLACEHOLDER: vacant bed in another home
  v_md5w text; v_md5r text;
begin
  select array_agg(up.id order by coalesce(fa.assigned_role,'~'), up.id),
         array_agg(coalesce(fa.assigned_role, '(none)') || case when up.role = 'admin' then '+admin' else '' end order by coalesce(fa.assigned_role,'~'), up.id)
    into v_ids, v_roles
    from public.user_profile up left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email) where up.is_active;
  select up.id into v_pl from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email) where up.is_active and fa.assigned_role = 'placement_agent' order by up.id limit 1;
  select up.id into v_ex from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email) where up.is_active and fa.assigned_role = 'executive_director' order by up.id limit 1;

  -- A: live today
  for i in 1 .. array_length(v_ids, 1) loop sA := sA || pg_temp.zz_sig(v_ids[i]); end loop;
  v_rpc := v_rpc || format(E'A pl dischargeCal: %s\nA pl dischargeUsage: %s\nA pl transferUsage: %s\nA ex transferUsage: %s\n',
    pg_temp.zz_rpc(v_pl, 'discharge', rid_cal, null), pg_temp.zz_rpc(v_pl, 'discharge', rid_use, null), pg_temp.zz_rpc(v_pl, 'transfer', rid_use, bed_x), pg_temp.zz_rpc(v_ex, 'transfer', rid_use, bed_x));

  -- B: this PR only
  begin
    execute $m1097$
create or replace function public.can_read_billing_data() returns boolean language sql stable security definer set search_path to 'public' as $fn$
  select public.has_finance_access()
     or exists (
       select 1 from public.user_profile up
        left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
        where up.id = auth.uid() and up.is_active = true
          and (up.role = 'admin' or up.is_admin = true
               or fa.assigned_role in ('executive_director', 'office_manager', 'compliance_manager', 'app_manager',
                                       'accounting_manager', 'resident_services_coordinator', 'placement_agent'))
     );
$fn$;
revoke all on function public.can_read_billing_data() from public, anon;
grant execute on function public.can_read_billing_data() to authenticated, service_role;
create or replace function public.can_write_billing_data() returns boolean language sql stable security definer set search_path to 'public' as $fn$
  -- The established finance predicate, not re-implemented.
  select public.has_finance_access()
     or exists (
       select 1 from public.user_profile up
        left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
        where up.id = auth.uid() and up.is_active = true
          and (up.role = 'admin' or up.is_admin = true
               or fa.assigned_role in ('executive_director', 'office_manager', 'compliance_manager', 'app_manager',
                                       'accounting_manager', 'resident_services_coordinator'))
     );
$fn$;
revoke all on function public.can_write_billing_data() from public, anon;
grant execute on function public.can_write_billing_data() to authenticated, service_role;
    $m1097$;
    select md5(prosrc) into v_md5w from pg_proc where oid = 'public.can_write_billing_data()'::regprocedure;
    select md5(prosrc) into v_md5r from pg_proc where oid = 'public.can_read_billing_data()'::regprocedure;
    for i in 1 .. array_length(v_ids, 1) loop sB := sB || pg_temp.zz_sig(v_ids[i]); end loop;
    v_rpc := v_rpc || format(E'B pl dischargeCal: %s\nB pl dischargeUsage: %s\nB pl transferUsage: %s\nB ex transferUsage: %s\n',
      pg_temp.zz_rpc(v_pl, 'discharge', rid_cal, null), pg_temp.zz_rpc(v_pl, 'discharge', rid_use, null), pg_temp.zz_rpc(v_pl, 'transfer', rid_use, bed_x), pg_temp.zz_rpc(v_ex, 'transfer', rid_use, bed_x));
    raise exception 'ZZREVERT';
  exception when others then if sqlerrm <> 'ZZREVERT' then raise; end if; end;

  -- C: #1240 only, then D: #1240 followed by this PR's write gate (nested in the same rolled-back sub-block)
  begin
    execute $m1240$
-- PASTE the executable statements of supabase/migrations/20261128010000_rls_close_money_billing_tables.sql here (#1240; comments stripped
-- on 2026-11-28 at head c6f6521). Not duplicated in this repository on purpose: it belongs to another pull request.
    $m1240$;
    for i in 1 .. array_length(v_ids, 1) loop sC := sC || pg_temp.zz_sig(v_ids[i]); end loop;
    execute $m1097b$
create or replace function public.can_write_billing_data() returns boolean language sql stable security definer set search_path to 'public' as $fn$
  -- The established finance predicate, not re-implemented.
  select public.has_finance_access()
     or exists (
       select 1 from public.user_profile up
        left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
        where up.id = auth.uid() and up.is_active = true
          and (up.role = 'admin' or up.is_admin = true
               or fa.assigned_role in ('executive_director', 'office_manager', 'compliance_manager', 'app_manager',
                                       'accounting_manager', 'resident_services_coordinator'))
     );
$fn$;
    $m1097b$;
    for i in 1 .. array_length(v_ids, 1) loop sD := sD || pg_temp.zz_sig(v_ids[i]); end loop;
    raise exception 'ZZREVERT';
  exception when others then if sqlerrm <> 'ZZREVERT' then raise; end if; end;

  for r in
    select v_roles[g] as role, sA[g] a, sB[g] b, sC[g] c, sD[g] d, count(*) n from generate_subscripts(v_ids, 1) g group by 1,2,3,4,5 order by 1
  loop
    v_out := v_out || format(E'%s x %s\n  A today   %s\n  B this PR %s\n  C #1240   %s\n  D both    %s\n', r.n, r.role, r.a, r.b, r.c, r.d);
  end loop;
  raise exception E'ZZDRYRUN logins=%  after-this-PR md5 write=% read=%\n%\n%', array_length(v_ids, 1), v_md5w, v_md5r, v_out, v_rpc;
end
$dry$;
