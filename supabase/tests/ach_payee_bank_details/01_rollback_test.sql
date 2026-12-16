-- Proof for 20261216041000_ach_payee_bank_details_edit.sql. ALWAYS ROLLED BACK.
--
-- HOW TO RUN ON LIVE: paste the migration's full text, then THIS file, into ONE
-- execute_sql call (one implicit transaction). The DO block ends in RAISE
-- EXCEPTION, so the three functions, the fixture worker and every audit_log row
-- written here are rolled back; the report comes back as the error text.
-- The migration contains no DROP, so the MCP holds no confirmation prompt.
--
-- Afterwards confirm nothing persisted:
--   select to_regprocedure('public.save_ach_account_last4(uuid,text,boolean)'); -- null
--   select count(*) from staff where first_name = 'ZZAchTest';                  -- 0
--   select count(*) from audit_log where entity_type = 'staff_llc_ach_enrollment'; -- 0
--
-- WHO THE TEST RUNS AS. No person is named in this file. The three logins are
-- resolved by role from the live tables:
--   * v_mapped  — an active login in the payroll tier whose effective_actor_uuid()
--                 is a DIFFERENT id (the platform-owner seat). Proves the audit
--                 row records the mapped person, not the owner.
--   * v_plain   — an active payroll-tier login that maps to itself.
--   * v_denied  — an active login whose primary functional role is NOT in the tier
--                 and who is not a platform admin (can_manage_ach_enrollment()).
-- Each is impersonated with `set local request.jwt.claims` + `set local role
-- authenticated`, which is the production path: auth.uid() reads that claim and
-- the EXECUTE grant is the one a browser has.

create or replace function pg_temp.chk(p_name text, p_ok boolean, p_detail text default '')
returns text language sql as $$
  select case when p_ok then 'PASS ' else 'FAIL ' end || p_name
         || case when coalesce(p_detail, '') = '' then '' else '  [' || left(p_detail, 240) || ']' end || E'\n'
$$;

do $proof$
declare
  out_txt   text := '';
  fails     int  := 0;
  v_mapped  uuid;
  v_plain   uuid;
  v_denied  uuid;
  v_mapped_effective uuid;
  v_staff   uuid := gen_random_uuid();
  v_other   uuid := gen_random_uuid();
  v_llcs    text[];
  v_res     jsonb;
  v_n       int;
  v_txt     text;
  v_bool    boolean;
  v_before  jsonb;
  v_after   jsonb;
  v_sqlstate text;
  v_rollup_before jsonb;
  v_rollup_after  jsonb;
begin
  -- ── the three logins, by role only ────────────────────────────────────────
  select up.id into v_mapped
    from public.user_profile up
    join public.functional_assignment fa on fa.user_email = up.email
   where up.is_active
     and public.normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager')
     and public.effective_actor_uuid(up.id) is distinct from up.id
   limit 1;

  select up.id into v_plain
    from public.user_profile up
    join public.functional_assignment fa on fa.user_email = up.email
   where up.is_active
     and public.normalize_role(fa.assigned_role) in ('app_manager','executive_director','office_manager')
     and public.effective_actor_uuid(up.id) = up.id
   limit 1;

  select up.id into v_denied
    from public.user_profile up
    join public.functional_assignment fa on fa.user_email = up.email
   where up.is_active
     and coalesce(up.role, '') <> 'admin'
     and public.normalize_role(fa.assigned_role) is not null
     and public.normalize_role(fa.assigned_role) not in ('app_manager','executive_director','office_manager')
     and not exists (
       select 1 from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar
        where public.normalize_role(ar) in ('app_manager','executive_director','office_manager'))
   limit 1;

  out_txt := out_txt || pg_temp.chk('fixture: a payroll seat that maps to another id exists', v_mapped is not null);
  out_txt := out_txt || pg_temp.chk('fixture: a payroll seat that maps to itself exists', v_plain is not null);
  out_txt := out_txt || pg_temp.chk('fixture: a non-payroll seat exists', v_denied is not null);
  v_mapped_effective := public.effective_actor_uuid(v_mapped);

  -- ── grants and security mode ──────────────────────────────────────────────
  out_txt := out_txt || pg_temp.chk('save_ach_account_last4 is SECURITY DEFINER',
    (select prosecdef from pg_proc where oid = 'public.save_ach_account_last4(uuid,text,boolean)'::regprocedure));
  out_txt := out_txt || pg_temp.chk('save_ach_bank_name is SECURITY DEFINER',
    (select prosecdef from pg_proc where oid = 'public.save_ach_bank_name(uuid,text,boolean)'::regprocedure));
  out_txt := out_txt || pg_temp.chk('can_edit_ach_bank_details is SECURITY INVOKER (delegates only)',
    not (select prosecdef from pg_proc where oid = 'public.can_edit_ach_bank_details()'::regprocedure));

  out_txt := out_txt || pg_temp.chk('anon cannot EXECUTE save_ach_account_last4',
    not has_function_privilege('anon', 'public.save_ach_account_last4(uuid,text,boolean)', 'EXECUTE'));
  out_txt := out_txt || pg_temp.chk('anon cannot EXECUTE save_ach_bank_name',
    not has_function_privilege('anon', 'public.save_ach_bank_name(uuid,text,boolean)', 'EXECUTE'));
  out_txt := out_txt || pg_temp.chk('anon cannot EXECUTE can_edit_ach_bank_details',
    not has_function_privilege('anon', 'public.can_edit_ach_bank_details()', 'EXECUTE'));
  out_txt := out_txt || pg_temp.chk('authenticated CAN EXECUTE save_ach_account_last4',
    has_function_privilege('authenticated', 'public.save_ach_account_last4(uuid,text,boolean)', 'EXECUTE'));
  out_txt := out_txt || pg_temp.chk('the audit writer is callable by NO client role',
    not has_function_privilege('authenticated', 'public.ach_bank_detail_audit(uuid,text,text,text,text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.ach_bank_detail_audit(uuid,text,text,text,text)', 'EXECUTE'));

  -- ── fixture: one worker at 3 companies + a second worker left alone ───────
  select array_agg(llc_id order by llc_id) into v_llcs
    from (select llc_id from public.llc where llc_id is not null order by llc_id limit 3) q;
  out_txt := out_txt || pg_temp.chk('fixture: 3 companies available', coalesce(array_length(v_llcs,1),0) = 3);

  insert into public.staff (id, first_name, last_name) values
    (v_staff, 'ZZAchTest', 'Propagate'), (v_other, 'ZZAchTest', 'Untouched');

  insert into public.staff_llc_ach_enrollment (staff_id, llc_id, status, account_last4, bank_name, submitted_on, approved_on)
  values
    (v_staff, v_llcs[1], 'active',  '1111', 'Old Bank A', date '2026-01-02', date '2026-01-07'),
    (v_staff, v_llcs[2], 'active',  '2222', null,         date '2026-02-02', date '2026-02-07'),
    (v_staff, v_llcs[3], 'pending', null,   'Old Bank C', date '2026-03-02', null),
    (v_other, v_llcs[1], 'active',  '9999', 'Other Bank', date '2026-01-02', date '2026-01-07');

  select jsonb_agg(jsonb_build_object('llc', llc_id, 'status', status,
           'submitted_on', submitted_on, 'approved_on', approved_on) order by llc_id)
    into v_before from public.staff_llc_ach_enrollment where staff_id = v_staff;

  -- The single rollup task ("N ACH payees need to be set up"), as it stands after
  -- the fixture rows went in. The saves below must not move it.
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title, 'status', status,
           'due', due_date, 'assigned_to', assigned_to) order by id), '[]'::jsonb)
    into v_rollup_before from public.task where title ~* 'ACH payees? needs? to be set up';

  -- ── refusals ──────────────────────────────────────────────────────────────
  -- anon: no claim at all.
  begin
    execute 'set local role authenticated';
    perform set_config('request.jwt.claims', '', true);
    perform public.save_ach_account_last4(v_staff, '4321', false);
    out_txt := out_txt || pg_temp.chk('an anonymous caller is refused', false, 'it returned instead of raising');
  exception when others then
    v_sqlstate := sqlstate;
    out_txt := out_txt || pg_temp.chk('an anonymous caller is refused 42501', v_sqlstate = '42501', v_sqlstate || ' ' || sqlerrm);
  end;
  execute 'reset role';

  -- a signed-in login outside the tier.
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', v_denied)::text, true);
    execute 'set local role authenticated';
    perform public.save_ach_account_last4(v_staff, '4321', false);
    out_txt := out_txt || pg_temp.chk('a non-payroll login is refused', false, 'it returned instead of raising');
  exception when others then
    v_sqlstate := sqlstate;
    out_txt := out_txt || pg_temp.chk('a non-payroll login is refused 42501', v_sqlstate = '42501', v_sqlstate || ' ' || sqlerrm);
  end;
  execute 'reset role';
  out_txt := out_txt || pg_temp.chk('nothing was written by either refusal',
    (select count(*) from public.staff_llc_ach_enrollment where staff_id = v_staff and account_last4 = '4321') = 0);

  -- validation, as an authorized caller.
  perform set_config('request.jwt.claims', json_build_object('sub', v_plain)::text, true);
  for v_txt in select * from unnest(array['123', '12345', 'abcd', '12a4', '', ' ']) loop
    begin
      perform public.save_ach_account_last4(v_staff, v_txt, false);
      out_txt := out_txt || pg_temp.chk('a last 4 of "' || v_txt || '" is refused', false, 'accepted');
    exception when others then
      v_sqlstate := sqlstate;
      out_txt := out_txt || pg_temp.chk('a last 4 of "' || v_txt || '" is refused 22023', v_sqlstate = '22023', v_sqlstate);
    end;
  end loop;
  begin
    perform public.save_ach_account_last4(v_staff, null, false);
    out_txt := out_txt || pg_temp.chk('a NULL last 4 is refused', false, 'accepted');
  exception when others then
    out_txt := out_txt || pg_temp.chk('a NULL last 4 is refused 22023', sqlstate = '22023', sqlstate);
  end;

  -- a worker with no enrollment at all.
  begin
    perform public.save_ach_account_last4(gen_random_uuid(), '4321', false);
    out_txt := out_txt || pg_temp.chk('a worker with no enrollment is refused', false, 'accepted');
  exception when others then
    out_txt := out_txt || pg_temp.chk('a worker with no enrollment is refused P0002', sqlstate = 'P0002', sqlstate);
  end;

  -- ── the dry run writes nothing ────────────────────────────────────────────
  v_res := public.save_ach_account_last4(v_staff, '4321', true);
  out_txt := out_txt || pg_temp.chk('dry run reports all 3 companies', (v_res ->> 'company_count')::int = 3, v_res::text);
  out_txt := out_txt || pg_temp.chk('dry run reports 3 rows would change', (v_res ->> 'would_change')::int = 3);
  out_txt := out_txt || pg_temp.chk('dry run wrote nothing',
    (select count(*) from public.staff_llc_ach_enrollment where staff_id = v_staff and account_last4 = '4321') = 0
    and (select count(*) from public.audit_log where entity_type = 'staff_llc_ach_enrollment') = 0);
  v_res := public.save_ach_account_last4(v_staff, '4321');
  out_txt := out_txt || pg_temp.chk('the default is a dry run (argument omitted)', (v_res ->> 'dry_run')::boolean);

  -- ── the propagating save, as the MAPPED (owner) seat ──────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_mapped)::text, true);
  execute 'set local role authenticated';
  v_res := public.save_ach_account_last4(v_staff, '4321', false);
  execute 'reset role';

  out_txt := out_txt || pg_temp.chk('the save changed all 3 rows', (v_res ->> 'changed_count')::int = 3, v_res::text);
  select count(*) into v_n from public.staff_llc_ach_enrollment
   where staff_id = v_staff and account_last4 = '4321';
  out_txt := out_txt || pg_temp.chk('every company now carries the new last 4', v_n = 3);
  out_txt := out_txt || pg_temp.chk('the row that held NOTHING was filled too',
    (select account_last4 from public.staff_llc_ach_enrollment where staff_id = v_staff and llc_id = v_llcs[3]) = '4321');
  out_txt := out_txt || pg_temp.chk('the OTHER worker was not touched',
    (select account_last4 from public.staff_llc_ach_enrollment where staff_id = v_other) = '9999');

  -- ── status / submitted_on / approved_on are untouched ─────────────────────
  select jsonb_agg(jsonb_build_object('llc', llc_id, 'status', status,
           'submitted_on', submitted_on, 'approved_on', approved_on) order by llc_id)
    into v_after from public.staff_llc_ach_enrollment where staff_id = v_staff;
  out_txt := out_txt || pg_temp.chk('status, submitted_on and approved_on are unchanged',
    v_before = v_after, v_before::text || ' vs ' || v_after::text);

  -- ── the audit rows ────────────────────────────────────────────────────────
  select count(*) into v_n from public.audit_log
   where entity_type = 'staff_llc_ach_enrollment' and field_changes ? 'account_last4';
  out_txt := out_txt || pg_temp.chk('one audit row per changed company (3)', v_n = 3);

  out_txt := out_txt || pg_temp.chk('each audit row carries old -> new',
    (select count(*) from public.audit_log
      where entity_type = 'staff_llc_ach_enrollment'
        and field_changes -> 'account_last4' ->> 'new' = '4321'
        and (field_changes -> 'account_last4' -> 'old') is not null) = 3,
    (select jsonb_agg(field_changes -> 'account_last4') from public.audit_log
      where entity_type = 'staff_llc_ach_enrollment')::text);

  out_txt := out_txt || pg_temp.chk('the row that held nothing records old = null',
    (select count(*) from public.audit_log
      where entity_type = 'staff_llc_ach_enrollment'
        and field_changes -> 'account_last4' -> 'old' = 'null'::jsonb) = 1);

  out_txt := out_txt || pg_temp.chk('the actor is the MAPPED id, not the caller',
    (select count(distinct actor_id) from public.audit_log where entity_type = 'staff_llc_ach_enrollment') = 1
    and (select distinct actor_id from public.audit_log where entity_type = 'staff_llc_ach_enrollment') = v_mapped_effective
    and v_mapped_effective is distinct from v_mapped,
    (select distinct actor_id::text from public.audit_log where entity_type = 'staff_llc_ach_enrollment'));

  out_txt := out_txt || pg_temp.chk('the actor name is the MAPPED person''s, resolved from that id',
    (select distinct a.actor_name from public.audit_log a where a.entity_type = 'staff_llc_ach_enrollment')
      = (select coalesce(nullif(btrim(coalesce(up.first_name,'')||' '||coalesce(up.last_name,'')),''),
                         nullif(btrim(up.display_name),''))
           from public.user_profile up where up.id = v_mapped_effective));

  out_txt := out_txt || pg_temp.chk('the actor name is NOT the caller''s own name',
    (select distinct a.actor_name from public.audit_log a where a.entity_type = 'staff_llc_ach_enrollment')
      is distinct from
    (select coalesce(nullif(btrim(coalesce(up.first_name,'')||' '||coalesce(up.last_name,'')),''),
                     nullif(btrim(up.display_name),''))
       from public.user_profile up where up.id = v_mapped));

  out_txt := out_txt || pg_temp.chk('every audit row is source=user, action=update, no resident attached',
    (select count(*) from public.audit_log
      where entity_type = 'staff_llc_ach_enrollment'
        and source = 'user' and action = 'update' and event_category = 'mutation'
        and resident_id is null) = 3);

  out_txt := out_txt || pg_temp.chk('the note names the worker, so /audit-log search finds it',
    (select count(*) from public.audit_log
      where entity_type = 'staff_llc_ach_enrollment' and notes ilike '%ZZAchTest Propagate%') = 3,
    (select min(notes) from public.audit_log where entity_type = 'staff_llc_ach_enrollment'));

  out_txt := out_txt || pg_temp.chk('/audit-log renders it as old -> new',
    (select public._audit_update_details(field_changes) -> 0 ->> 'value'
       from public.audit_log
      where entity_type = 'staff_llc_ach_enrollment'
        and field_changes -> 'account_last4' ->> 'old' = '1111') = '1111 → 4321');

  -- ── saving the same value again is a no-op ────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_plain)::text, true);
  v_res := public.save_ach_account_last4(v_staff, '4321', false);
  out_txt := out_txt || pg_temp.chk('re-saving the same last 4 changes nothing', (v_res ->> 'changed_count')::int = 0);
  out_txt := out_txt || pg_temp.chk('re-saving writes no extra audit row',
    (select count(*) from public.audit_log where entity_type = 'staff_llc_ach_enrollment' and field_changes ? 'account_last4') = 3);

  -- ── bank name: propagates to every company too ────────────────────────────
  execute 'set local role authenticated';
  v_res := public.save_ach_bank_name(v_staff, '  New Bank  ', true);
  out_txt := out_txt || pg_temp.chk('bank name dry run: 3 would change, nothing written',
    (v_res ->> 'would_change')::int = 3
    and (select count(*) from public.staff_llc_ach_enrollment where staff_id = v_staff and bank_name = 'New Bank') = 0, v_res::text);
  v_res := public.save_ach_bank_name(v_staff, '  New Bank  ', false);
  execute 'reset role';
  out_txt := out_txt || pg_temp.chk('the bank name saved, trimmed, at all 3 companies',
    (v_res ->> 'new_bank_name') = 'New Bank' and (v_res ->> 'changed_count')::int = 3
    and (select count(*) from public.staff_llc_ach_enrollment where staff_id = v_staff and bank_name = 'New Bank') = 3, v_res::text);
  out_txt := out_txt || pg_temp.chk('the OTHER worker''s bank name was not touched',
    (select bank_name from public.staff_llc_ach_enrollment where staff_id = v_other) = 'Other Bank');
  out_txt := out_txt || pg_temp.chk('one audit row per company for the bank name (3)',
    (select count(*) from public.audit_log where entity_type = 'staff_llc_ach_enrollment' and field_changes ? 'bank_name') = 3);

  v_res := public.save_ach_bank_name(v_staff, '   ', false);
  out_txt := out_txt || pg_temp.chk('a blank bank name clears it everywhere (it is a label, not an identifier)',
    (v_res -> 'new_bank_name') = 'null'::jsonb
    and (select count(*) from public.staff_llc_ach_enrollment where staff_id = v_staff and bank_name is not null) = 0);

  begin
    perform public.save_ach_bank_name(gen_random_uuid(), 'X', false);
    out_txt := out_txt || pg_temp.chk('a worker with no enrollment is refused (bank name)', false, 'accepted');
  exception when others then
    out_txt := out_txt || pg_temp.chk('a worker with no enrollment is refused P0002 (bank name)', sqlstate = 'P0002', sqlstate);
  end;

  begin
    perform public.save_ach_bank_name(v_staff, repeat('x', 121), false);
    out_txt := out_txt || pg_temp.chk('an over-long bank name is refused', false, 'accepted');
  exception when others then
    out_txt := out_txt || pg_temp.chk('an over-long bank name is refused 22023', sqlstate = '22023', sqlstate);
  end;

  -- the bank-name saver is gated too.
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', v_denied)::text, true);
    execute 'set local role authenticated';
    perform public.save_ach_bank_name(v_staff, 'Sneaky', false);
    out_txt := out_txt || pg_temp.chk('a non-payroll login cannot set a bank name', false, 'accepted');
  exception when others then
    v_sqlstate := sqlstate;
    out_txt := out_txt || pg_temp.chk('a non-payroll login cannot set a bank name (42501)', v_sqlstate = '42501', v_sqlstate);
  end;
  execute 'reset role';

  -- ── nothing else in the table moved ───────────────────────────────────────
  out_txt := out_txt || pg_temp.chk('no payee_name_at_bank was touched anywhere',
    (select count(*) from public.staff_llc_ach_enrollment where staff_id in (v_staff, v_other) and payee_name_at_bank is not null) = 0);
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title, 'status', status,
           'due', due_date, 'assigned_to', assigned_to) order by id), '[]'::jsonb)
    into v_rollup_after from public.task where title ~* 'ACH payees? needs? to be set up';
  out_txt := out_txt || pg_temp.chk('the rollup task "N ACH payees need to be set up" did not move',
    v_rollup_before = v_rollup_after, v_rollup_before::text || ' vs ' || v_rollup_after::text);
  out_txt := out_txt || pg_temp.chk('no task or alert row was created for this worker',
    (select count(*) from public.task where title ilike '%ZZAchTest%') = 0
    and (select count(*) from public.system_alert where context_key like '%' || v_staff::text || '%') = 0);

  fails := (length(out_txt) - length(replace(out_txt, 'FAIL ', ''))) / length('FAIL ');
  raise exception E'\n==== ACH payee bank details: % check(s), % FAILED ====\n%\n(rolled back)',
    (length(out_txt) - length(replace(out_txt, E'\n', ''))), fails, out_txt;
end $proof$;
