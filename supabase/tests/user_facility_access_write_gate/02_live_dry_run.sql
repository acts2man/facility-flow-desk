-- LIVE DRY RUN for the user_facility_access write gate. NOT RUN YET: it needs the owner's go (CLAUDE.md section 0A allows a dry run over MCP
-- only when it ends in a rollback, and this one always does). One DO block: it applies the migration's statements, runs
-- login x operation against REAL active logins (one per functional-role / platform-role pair, labelled by ROLE ONLY: no names, emails or ids),
-- then ALWAYS ends in RAISE EXCEPTION, so nothing persists and the migration ledger is untouched. The result is the exception text.
-- Expected: only app_manager/user and the platform admins (admin) get OK; every other login gets insert=refused 42501, update=blocked, delete=blocked;
-- every login sees all rows; fp_changed=false.
-- NOTE: live has NO active home-limited login (caregiver, home_admin, care_home_*), so a non-administrator (e.g. office_manager) stands in for
-- "a login that must not be able to widen its own homes"; the home-limited seats themselves are proven in 01_write_gate.sql.
-- The statements between the two $mig$ markers are the migration's, comments removed; src/lib/__tests__/userFacilityAccessWriteGate.test.js
-- fails if they stop matching the committed file.
do $dry$
declare
  v_out text := ''; v_seat record; v_op text; v_n int; v_msg text; v_state text; v_res text;
  v_target uuid; v_fp_before text; v_fp_after text; v_rows int;
begin
  select md5(coalesce(string_agg(id::text || coalesce(user_id::text, '') || facility_id::text, ',' order by id), '')), count(*)
    into v_fp_before, v_rows from public.user_facility_access;
  select id into v_target from public.user_facility_access order by id limit 1;

  execute $mig$
alter table public.user_facility_access enable row level security;

drop policy if exists authenticated_all on public.user_facility_access;
drop policy if exists user_facility_access_read on public.user_facility_access;
drop policy if exists user_facility_access_insert on public.user_facility_access;
drop policy if exists user_facility_access_update on public.user_facility_access;
drop policy if exists user_facility_access_delete on public.user_facility_access;

create policy user_facility_access_read on public.user_facility_access
  for select to authenticated using (true);

create policy user_facility_access_insert on public.user_facility_access
  for insert to authenticated with check (public.can_administer_user_accounts());

create policy user_facility_access_update on public.user_facility_access
  for update to authenticated
  using (public.can_administer_user_accounts())
  with check (public.can_administer_user_accounts());

create policy user_facility_access_delete on public.user_facility_access
  for delete to authenticated using (public.can_administer_user_accounts());
  $mig$;

  v_out := v_out || 'policies=' || (select string_agg(policyname || ':' || cmd, ', ' order by policyname)
                                      from pg_policies where schemaname = 'public' and tablename = 'user_facility_access') || E'\n';

  for v_seat in
    select distinct on (lbl) lbl, uid from (
      select coalesce(fa.assigned_role, '(no functional role)') || ' / platform ' || coalesce(up.role, '?') as lbl, up.id as uid
        from public.user_profile up left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where up.is_active) s
     order by lbl, uid
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_seat.uid, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_seat.uid::text, true);
    execute 'set local role authenticated';
    v_res := '';
    foreach v_op in array array['select', 'insert', 'update', 'delete'] loop
      begin
        case v_op
          when 'select' then select count(*) into v_n from public.user_facility_access;
          when 'insert' then insert into public.user_facility_access(user_id, user_email, facility_id)
                             select auth.uid(), 'zz_dry_run', facility_id from public.user_facility_access where id = v_target; get diagnostics v_n = row_count;
          when 'update' then update public.user_facility_access set facility_id = facility_id where id = v_target; get diagnostics v_n = row_count;
          else delete from public.user_facility_access where id = v_target; get diagnostics v_n = row_count;
        end case;
        raise exception 'UNDO:%', v_n;
      exception when others then
        get stacked diagnostics v_msg = message_text, v_state = returned_sqlstate;
        v_res := v_res || v_op || '=' || case
          when v_msg like 'UNDO:%' then case when v_op = 'select' then 'sees ' || substring(v_msg from 6)
                                             when substring(v_msg from 6) = '0' then 'blocked' else 'OK' end
          else 'refused ' || v_state end || ' ';
      end;
    end loop;
    execute 'reset role';
    v_out := v_out || rpad(v_seat.lbl, 58) || v_res || E'\n';
  end loop;

  select md5(coalesce(string_agg(id::text || coalesce(user_id::text, '') || facility_id::text, ',' order by id), ''))
    into v_fp_after from public.user_facility_access;
  raise exception E'DRY RUN (rolled back). rows_before=% fp_changed=%\n%', v_rows, (v_fp_before <> v_fp_after), v_out;
end
$dry$;
