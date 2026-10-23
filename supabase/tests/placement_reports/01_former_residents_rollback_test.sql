-- Placement Reports → Former Residents: rollback proof against LIVE.
-- Nothing persists: run it between "begin;" and "rollback;". Not part of the
-- CI suite (it needs real logins and real residents).
--
-- How to run (Supabase MCP execute_sql, or psql as postgres):
--   begin;
--   \i supabase/migrations/20261023153526_placement_reports_former_residents.sql
--   \i supabase/tests/placement_reports/01_former_residents_rollback_test.sql
--   rollback;
-- (With execute_sql, paste the migration text and this file between "begin;"
-- and "rollback;" in one call; the last SELECT is the result.)
--
-- Seat used for the report calls: Troy (app_manager). Joyce Obrien is the
-- owner's deceased test case (status discharged, reason "Passed away 02/09/26").

create temp table zz_out(sec int, seq int, view text, line text) on commit drop;
grant all on zz_out to authenticated, anon;

create function pg_temp.as_user(p_uid uuid) returns void language sql as $f$
  select set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true)
$f$;

-- ── 1. Who passes can_view_placement_reports(), one active login at a time ──
do $$
declare u record; ok boolean;
begin
  for u in
    select up.id, up.email, coalesce(normalize_role(fa.assigned_role), '(none)') as fr
      from user_profile up
      left join functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.is_active
     order by 3, 2
  loop
    perform pg_temp.as_user(u.id);
    set local role authenticated;
    ok := public.can_view_placement_reports();
    reset role;
    if ok then
      insert into zz_out values (1, 0, 'ACCESS allowed', u.fr || ' | ' || u.email);
    end if;
  end loop;
end $$;
insert into zz_out
select 1, 1, 'ACCESS count', count(*)::text from zz_out where view = 'ACCESS allowed';

-- ── 2. A refused login gets 42501 from the report; anon has no EXECUTE ──
do $$
declare v_uid uuid; v text;
begin
  select up.id into v_uid
    from user_profile up join functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active and normalize_role(fa.assigned_role) = 'resident_services_coordinator'
     and not (coalesce(fa.additional_roles, '[]'::jsonb) ?| array['placement_agent'])
     and not (coalesce(up.tab_access, '[]'::jsonb) ? 'Reports')
   limit 1;
  perform pg_temp.as_user(v_uid);
  set local role authenticated;
  begin
    perform * from public.placement_report_former_residents();
    v := 'OK (NOT refused)';
  exception when others then v := sqlstate || ' ' || sqlerrm;
  end;
  reset role;
  insert into zz_out values (2, 0, 'REFUSED rsc without grant', v);
  insert into zz_out values (2, 1, 'anon EXECUTE', has_function_privilege('anon', 'public.placement_report_former_residents(date,date,boolean,boolean)', 'execute')::text);
  insert into zz_out values (2, 2, 'authenticated EXECUTE', has_function_privilege('authenticated', 'public.placement_report_former_residents(date,date,boolean,boolean)', 'execute')::text);
end $$;

-- ── 3. The three views (+ all time with deceased), as Troy ──
select pg_temp.as_user('41e48971-5109-4b7f-b81c-02177f6cf06a');
set local role authenticated;

insert into zz_out
select 3, row_number() over (), v.view,
       concat_ws(' | ',
         btrim(f.first_name || ' ' || f.last_name),
         coalesce(f.home_name, 'Home not recorded') || coalesce(' (' || f.llc_name || ')', ''),
         coalesce(f.discharge_date::text, 'Date not recorded'),
         coalesce(f.discharge_type, '—'),
         coalesce(left(f.discharge_reason, 70), '—'),
         case when f.is_deceased then 'DECEASED' else 'not deceased' end,
         jsonb_array_length(f.notes) || ' notes',
         coalesce(f.responsible_party_name, 'No contact on file'),
         coalesce(f.days_since_discharge::text || ' days', '—'))
  from (values (1, 'DEFAULT last 60 days', false, false),
               (2, 'INCLUDE DECEASED (60 days)', false, true),
               (3, 'ALL TIME', true, false),
               (4, 'ALL TIME + deceased', true, true)) v(o, view, all_time, dec)
  cross join lateral public.placement_report_former_residents(null, null, v.all_time, v.dec) f
 order by v.o;

insert into zz_out
select 4, 0, 'COUNT ' || v.view, (select count(*) from public.placement_report_former_residents(null, null, v.all_time, v.dec))::text
  from (values ('DEFAULT last 60 days', false, false),
               ('INCLUDE DECEASED (60 days)', false, true),
               ('ALL TIME', true, false),
               ('ALL TIME + deceased', true, true)) v(view, all_time, dec);

-- ── 4. Joyce Obrien ──
insert into zz_out
select 5, 0, 'JOYCE ' || v.view,
       case when exists (select 1 from public.placement_report_former_residents(null, null, v.all_time, v.dec) f
                          where f.first_name ilike 'joyce%' and f.last_name ilike 'o%brien%')
            then 'SHOWN' else 'HIDDEN' end
  from (values ('DEFAULT', false, false), ('INCLUDE DECEASED (60d)', false, true),
               ('ALL TIME', true, false), ('ALL TIME + deceased', true, true)) v(view, all_time, dec);
reset role;

-- ── 5. Rule checks over ALL TIME + deceased (the widest view) ──
-- (as postgres with Troy's claims: the function reads auth.uid(), not the role)
select pg_temp.as_user('41e48971-5109-4b7f-b81c-02177f6cf06a');
create temp table zz_all on commit drop as select * from public.placement_report_former_residents(null, null, true, true);
create temp table zz_def on commit drop as select * from public.placement_report_former_residents();
create temp table zz_at  on commit drop as select * from public.placement_report_former_residents(null, null, true, false);

insert into zz_out values
 (6, 1, 'RULE 1 statuses returned (widest view)', (select string_agg(distinct resident_status, ',') from zz_all)),
 (6, 2, 'RULE 2 do_not_readmit rows returned', (select count(*)::text from zz_all a join resident r on r.id = a.resident_id where r.do_not_readmit)),
 (6, 3, 'RULE 3 deceased rows without the box (all time)', (select count(*)::text from zz_at where is_deceased)),
 (6, 4, 'RULE 3 status=deceased rows without the box', (select count(*)::text from zz_at where resident_status = 'deceased')),
 (6, 5, 'RULE 4 rows matching an active resident', (select count(*)::text from zz_all a where exists (select 1 from resident x where x.status = 'active' and x.id <> a.resident_id and x.first_name = a.first_name and x.last_name = a.last_name and x.date_of_birth = (select date_of_birth from resident where id = a.resident_id)))),
 (6, 6, 'RULE 5 default range rows outside last 60 days or undated', (select count(*)::text from zz_def where discharge_date is null or discharge_date < (now() at time zone 'America/Los_Angeles')::date - 60)),
 (6, 7, 'RULE 5 undated rows under ALL TIME', (select count(*)::text from zz_at where discharge_date is null)),
 (6, 8, 'excluded by rule 2 (discharged, dnr)', (select count(*)::text from resident where status = 'discharged' and do_not_readmit)),
 (6, 9, 'excluded soft-deleted (discharged/deceased)', (select count(*)::text from resident where status in ('discharged','deceased') and coalesce(is_soft_deleted, false))),
 (6, 10, 'home from assignment / resident record / none (all time + deceased)', (select count(*) filter (where home_source = 'assignment') || ' / ' || count(*) filter (where home_source = 'resident_record') || ' / ' || count(*) filter (where home_source is null) from zz_all)),
 (6, 11, 'no data changed: function is STABLE, no writes', (select string_agg(proname || '=' || provolatile::text, ',') from pg_proc where proname in ('can_view_placement_reports','placement_report_former_residents')));

select sec, seq, view, line from zz_out order by sec, view, seq;
