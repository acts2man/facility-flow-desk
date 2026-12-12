begin;
create or replace function public._can_access_ssn()
 returns boolean
 language sql
as $function$
  select exists (
    select 1 from user_profile up
    left join functional_assignment fa on fa.user_email = up.email
    where up.id = auth.uid()
      and (up.role = 'admin' or normalize_role(fa.assigned_role) in
        ('executive_director','office_manager','accounting_manager',
         'resident_services_coordinator','app_manager','it_department',
         'compliance_manager'))
  );
$function$;

create or replace function public.sensitive_doc_pin_status()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare r sensitive_doc_pin%rowtype;
begin
  select * into r from sensitive_doc_pin where user_id = auth.uid();
  return jsonb_build_object(
    'can_access',      (_can_access_sensitive_docs() or _can_access_ssn()),
    'can_access_docs', _can_access_sensitive_docs(),
    'has_pin',      r.user_id is not null,
    'locked',       (r.locked_until is not null and r.locked_until > now()),
    'locked_until', r.locked_until);
end;
$function$;

create or replace function public.set_sensitive_doc_pin(p_current_pin text default null::text, p_new_pin text default null::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_uid   uuid := auth.uid();
  v_email text;
  v_check jsonb;
begin
  if not (_can_access_sensitive_docs() or _can_access_ssn()) then
    return jsonb_build_object('error', 'not_authorized');
  end if;
  if p_new_pin is null or p_new_pin !~ '^\d{6}$' then
    return jsonb_build_object('error', 'PIN must be exactly 6 digits');
  end if;
  if _sensitive_doc_pin_is_weak(p_new_pin) then
    return jsonb_build_object('error', 'PIN_TOO_SIMPLE');
  end if;

  if exists (select 1 from sensitive_doc_pin where user_id = v_uid) then
    v_check := _check_sensitive_doc_pin(p_current_pin, 'pin_change', null, null);
    if v_check ? 'error' then
      return v_check - 'attempt_failed';
    end if;
  end if;

  insert into sensitive_doc_pin (user_id, pin_hash, failed_attempts, locked_until, updated_at)
  values (v_uid, extensions.crypt(p_new_pin, extensions.gen_salt('bf', 10)), 0, null, now())
  on conflict (user_id) do update
    set pin_hash = excluded.pin_hash, failed_attempts = 0, locked_until = null, updated_at = now();

  select email into v_email from user_profile where id = v_uid;
  insert into sensitive_doc_access_log (user_id, user_email, action, success)
  values (v_uid, v_email, 'pin_set', true);
  return jsonb_build_object('success', true);
end;
$function$;

revoke all on function public.sensitive_doc_pin_status() from public, anon;
revoke all on function public.set_sensitive_doc_pin(text, text) from public, anon;

notify pgrst, 'reload schema';
do $$
declare r record; rep text := ''; st jsonb; v text; sv text; sl text; sp text; old_acc boolean; v_staff uuid;
begin
  select id into v_staff from staff limit 1;
  for r in select * from (values ('rsc_sophi','2d118e7e-a3c5-43d1-930e-699a13c570e0'), ('office_manager_tiko','4e2c7f9b-da59-41a4-80e8-711fcaf3c0de'), ('exec_director_nina','7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'), ('exec_director_csrreps','d3010beb-6d93-410c-a540-d596848d8e50'), ('exec_director_loveandserenity','1648296e-5654-48ce-b713-6ebe983aa84a'), ('app_manager_troy','41e48971-5109-4b7f-b81c-02177f6cf06a'), ('accounting_manager','115f6bc1-ba33-400d-9dc2-c4a0e1c842e0')) as t(label, uid) loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.uid, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    st := public.sensitive_doc_pin_status();
    old_acc := public._can_access_sensitive_docs();
    begin v := coalesce(public.verify_sensitive_doc_pin('999999','view',null,null)->>'error','(no error)'); exception when others then v := 'EXC '||sqlstate; end;
    begin sl := coalesce(public.staff_sensitive_docs_list(v_staff)->>'error','(no error: list returned)'); exception when others then sl := 'EXC '||sqlstate; end;
    begin sp := coalesce(public.set_sensitive_doc_pin(null,'135792')->>'error','(no error: PIN set)'); exception when others then sp := 'EXC '||sqlstate; end;
    execute 'reset role';
    rep := rep || E'\n' || r.label || ' | can_access=' || (st->>'can_access') || ' can_access_docs=' || (st->>'can_access_docs')
      || ' | old_can_access(docs gate)=' || old_acc || ' | has_pin_row=' || (st->>'has_pin')
      || ' | set_pin -> ' || sp || ' | verify_doc_pin -> ' || v || ' | staff_docs_list -> ' || sl;
  end loop;
  raise exception E'PROOF REPORT%', rep;
end $$;
rollback;
