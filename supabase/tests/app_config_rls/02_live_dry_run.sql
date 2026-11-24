-- LIVE DRY RUN for the app_config write gate. Applies the migration and runs table x login x select/insert/update/delete
-- against REAL logins, all inside one DO block that ALWAYS ends in RAISE EXCEPTION, so nothing persists (the repo's
-- "rolled back" pattern; CLAUDE.md section 0A allows dry runs over MCP only when they end in a rollback).
-- Build the single statement to send:   node scripts/app-config-live-dry-run.mjs
-- The result is the exception text: one line per login, labelled by ROLE ONLY (no names, no emails, no values).
-- The helper function below is created INSIDE the same block, so it is rolled back with everything else.
do $dry$
declare
  v_out text := '';
  v_seat record;
  v_uid uuid;
  v_before_rows int;
  v_before_sandbox text;
begin
  select count(*), max(value) filter (where key = 'email_sandbox') into v_before_rows, v_before_sandbox from public.app_config;

  execute $fn$
    create function public.zz_matrix(p_uid uuid, p_role text default 'authenticated') returns text language plpgsql as $f$
    declare v_out text := ''; op text; v_n int; v_msg text;
    begin
      if p_uid is not null then
        perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
        perform set_config('request.jwt.claim.sub', p_uid::text, true);
      end if;
      execute format('set local role %I', p_role);
      foreach op in array array['select', 'insert', 'update', 'delete'] loop
        begin
          case op
            when 'select' then select count(*) into v_n from public.app_config;
            when 'insert' then insert into public.app_config(key, value) values ('zz_probe_rolled_back', 'x'); get diagnostics v_n = row_count;
            when 'update' then update public.app_config set value = value where key = 'email_sandbox'; get diagnostics v_n = row_count;
            else delete from public.app_config where key = 'email_sandbox'; get diagnostics v_n = row_count;
          end case;
          raise exception 'UNDO:%', v_n;
        exception when others then
          get stacked diagnostics v_msg = message_text;
          v_out := v_out || op || '=' || case
            when v_msg like 'UNDO:%' then case when op = 'select' then 'sees ' || substring(v_msg from 6)
                                               when substring(v_msg from 6) = '0' then 'blocked' else 'OK' end
            else 'refused' end || ' ';
        end;
      end loop;
      reset role;
      return btrim(v_out);
    end $f$
  $fn$;

  execute $mig$
{{MIGRATION}}
  $mig$;

  execute 'grant execute on function public.zz_matrix(uuid, text) to public';

  for v_seat in
    select * from (values
      (1, 'executive_director'), (2, 'app_manager'), (3, 'office_manager'), (4, 'compliance_manager'),
      (5, 'accounting_manager'), (6, 'resident_services_coordinator'), (7, 'placement_agent'), (8, 'home_director'),
      (9, 'home_admin'), (10, 'caregiver'), (11, 'it_department')
    ) s(n, role)
  loop
    select up.id into v_uid
      from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false) and fa.assigned_role = v_seat.role
     order by up.id limit 1;
    v_out := v_out || rpad(v_seat.role, 32) || ' ' || coalesce(public.zz_matrix(v_uid), '(no active login with this role on live)') || E'\n';
  end loop;

  select up.id into v_uid from public.user_profile up
   where coalesce(up.is_active, false) and up.role = 'admin'
     and not exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(up.email)) limit 1;
  v_out := v_out || rpad('platform admin, no role', 32) || ' ' || coalesce(public.zz_matrix(v_uid), '(none on live)') || E'\n';
  select up.id into v_uid from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where not coalesce(up.is_active, false) and fa.assigned_role in ('executive_director', 'app_manager') limit 1;
  v_out := v_out || rpad('INACTIVE exec / app manager', 32) || ' ' || coalesce(public.zz_matrix(v_uid), '(none on live)') || E'\n';
  v_out := v_out || rpad('anon (no login)', 32) || ' ' || public.zz_matrix(null, 'anon') || E'\n';
  v_out := v_out || 'privileges: authenticated_truncate=' || has_table_privilege('authenticated', 'public.app_config', 'truncate')
                 || ' anon_truncate=' || has_table_privilege('anon', 'public.app_config', 'truncate')
                 || ' anon_insert=' || has_table_privilege('anon', 'public.app_config', 'insert')
                 || ' policies=' || (select count(*) from pg_policies where schemaname = 'public' and tablename = 'app_config') || E'\n';
  v_out := v_out || 'rows before=' || v_before_rows || ' after=' || (select count(*) from public.app_config)
                 || ' email_sandbox unchanged=' || ((select value from public.app_config where key = 'email_sandbox') is not distinct from v_before_sandbox);

  raise exception E'DRY RUN (rolled back, nothing persisted):\n%', v_out;
end
$dry$;
