-- Read-only proof of who can read public.vendor (incl. tax_id_last4), for 20261126050200_vendor_finance_gate_commit_live_policy.sql.
-- Paste the WHOLE file as ONE statement. It runs the migration's statements, then checks real roles, and ALWAYS ends in
-- RAISE EXCEPTION, so nothing persists. Report is in the error text: "RESULT pass=N fail=M ...".
-- Expected on live: pass=6 fail=0.
do $proof$
declare
  v_pass int := 0; v_fail int := 0; v_report text := '';
  v_fin uuid; v_nofin uuid; v_n int; v_total int; v_pol int;
begin
  select count(*) into v_total from public.vendor;                       -- as the owner role (sees all)
  alter table public.vendor enable row level security;
  begin
    if not exists (select 1 from pg_policies where schemaname='public' and tablename='vendor' and policyname='vendor_finance_only') then
      create policy vendor_finance_only on public.vendor for all to authenticated
        using (public.has_finance_access()) with check (public.has_finance_access());
    end if;
  end;
  -- 1. exactly one policy, the finance gate
  select count(*) into v_pol from pg_policies where schemaname='public' and tablename='vendor';
  if v_pol = 1 and exists (select 1 from pg_policies where schemaname='public' and tablename='vendor' and policyname='vendor_finance_only'
                             and cmd='ALL' and roles = '{authenticated}' and qual ~ 'has_finance_access' and with_check ~ 'has_finance_access')
    then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL policy shape ('||v_pol||' policies)'; end if;
  if (select relrowsecurity from pg_class where oid='public.vendor'::regclass) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL RLS off'; end if;

  -- pick one active login that passes the gate and one that does not (existing accounts, only their ids are used)
  select up.id into v_fin from public.user_profile up where up.is_active and (up.role='admin' or up.department='accounting' or up.departments ? 'accounting') limit 1;
  select up.id into v_nofin from public.user_profile up where up.is_active and coalesce(up.role,'')<>'admin' and coalesce(up.department,'')<>'accounting'
     and not (coalesce(up.departments,'[]'::jsonb) ? 'accounting')
     and not exists (select 1 from public.finance_access_grant g where g.user_id=up.id and g.revoked_at is null) limit 1;

  -- 2. a finance login reads every row
  perform set_config('request.jwt.claims', json_build_object('sub',v_fin,'role','authenticated')::text, true);
  set local role authenticated;
  select count(*) into v_n from public.vendor;
  reset role;
  if v_n = v_total and v_total > 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL finance login saw '||v_n||' of '||v_total; end if;

  -- 3. a signed-in login WITHOUT finance access reads nothing, including tax_id_last4
  perform set_config('request.jwt.claims', json_build_object('sub',v_nofin,'role','authenticated')::text, true);
  set local role authenticated;
  select count(*) into v_n from public.vendor;
  reset role;
  if v_n = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL non-finance login saw '||v_n||' rows'; end if;

  -- 4. ... and cannot write
  begin
    perform set_config('request.jwt.claims', json_build_object('sub',v_nofin,'role','authenticated')::text, true);
    set local role authenticated;
    update public.vendor set tax_id_last4 = tax_id_last4;
    get diagnostics v_n = row_count;
    reset role;
    if v_n = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL non-finance login updated '||v_n||' rows'; end if;
  exception when others then reset role; v_pass:=v_pass+1; end;

  -- 5. signed out reads nothing
  begin
    set local role anon;
    select count(*) into v_n from public.vendor;
    reset role;
    if v_n = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_report:=v_report||E'\nFAIL anon saw '||v_n||' rows'; end if;
  exception when insufficient_privilege then reset role; v_pass:=v_pass+1; end;

  raise exception 'RESULT pass=% fail=% %', v_pass, v_fail, v_report;
end
$proof$;
