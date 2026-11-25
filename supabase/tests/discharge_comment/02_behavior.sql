-- All rows are synthetic and this transaction always rolls back.
begin;
do $proof$
declare
  operator_id uuid := gen_random_uuid(); observer_id uuid := gen_random_uuid(); inactive_id uuid := gen_random_uuid();
  resident_id uuid := gen_random_uuid(); active_id uuid := gen_random_uuid(); deleted_id uuid := gen_random_uuid();
  baseline jsonb; result text;
begin
  insert into public.user_profile values (operator_id,true,false,'user','resident_services'),
    (observer_id,true,false,'user','other'), (inactive_id,false,true,'admin','admin');
  insert into public.resident (id,status,discharge_reason,discharge_type,discharge_date,assigned_facility_id,is_soft_deleted)
    values (resident_id,'discharged','Original','voluntary_left','2031-01-02',gen_random_uuid(),false),
           (active_id,'active',null,null,null,null,false), (deleted_id,'discharged',null,null,null,null,true);
  select to_jsonb(r) - 'discharge_reason' - 'updated_at' into baseline from public.resident r where r.id=resident_id;
  if has_function_privilege('anon','public.edit_resident_discharge_comment(uuid,text,text)','EXECUTE')
     or has_function_privilege('anon','public.can_edit_resident_discharge_comment()','EXECUTE') then
    raise exception 'FAIL anonymous grant';
  end if;
  perform set_config('request.jwt.claim.sub', observer_id::text, true);
  if public.can_edit_resident_discharge_comment() then raise exception 'FAIL observer permission'; end if;
  begin
    perform public.edit_resident_discharge_comment(resident_id, 'Original', 'Disallowed');
    raise exception 'FAIL observer edited comment' using errcode='XX000';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub', inactive_id::text, true);
  if public.can_edit_resident_discharge_comment() then raise exception 'FAIL inactive admin permission'; end if;
  perform set_config('request.jwt.claim.sub', operator_id::text, true);
  if not public.can_edit_resident_discharge_comment() then raise exception 'FAIL resident services permission'; end if;

  result := public.edit_resident_discharge_comment(resident_id, 'Original', ' Updated ');
  if result is distinct from 'Updated'
     or (select to_jsonb(r) - 'discharge_reason' - 'updated_at' from public.resident r where r.id=resident_id) is distinct from baseline
     or not exists (select 1 from public.audit_log a where actor_id=operator_id and entity_id=resident_id::text
       and field_changes->'discharge_reason'=jsonb_build_object('old','Original','new','Updated')) then
    raise exception 'FAIL expected only the comment and its audit to change';
  end if;
  result := public.edit_resident_discharge_comment(resident_id, 'Original', 'Updated');
  if result is distinct from 'Updated' or (select count(*) from public.audit_log) <> 1 then
    raise exception 'FAIL retried identical write duplicated the audit';
  end if;
  begin
    perform public.edit_resident_discharge_comment(resident_id, 'Original', 'Stale');
    raise exception 'FAIL stale editor overwrote comment' using errcode='XX000';
  exception when serialization_failure then null; end;
  begin
    perform public.edit_resident_discharge_comment(active_id, null, 'Wrong status');
    raise exception 'FAIL active resident was editable' using errcode='XX000';
  exception when raise_exception then null; end;
  begin
    perform public.edit_resident_discharge_comment(deleted_id, null, 'Deleted');
    raise exception 'FAIL soft-deleted resident was editable' using errcode='XX000';
  exception when raise_exception then null; end;
  begin
    perform public.edit_resident_discharge_comment(resident_id, 'Updated', repeat('a', 2001));
    raise exception 'FAIL oversized comment was accepted' using errcode='XX000';
  exception when invalid_parameter_value then null; end;

  perform set_config('fixture.skip_audit', 'on', true);
  begin
    perform public.edit_resident_discharge_comment(resident_id, 'Updated', 'Cannot audit');
    raise exception 'FAIL audit failure allowed the write' using errcode='XX000';
  exception when raise_exception then null; end;
  if (select discharge_reason from public.resident where id=resident_id) is distinct from 'Updated' then
    raise exception 'FAIL audit failure did not roll back the comment';
  end if;
  perform set_config('fixture.skip_audit', 'off', true);
  result := public.edit_resident_discharge_comment(resident_id, 'Updated', E' \n\t ');
  if result is not null or (select count(*) from public.audit_log) <> 2 then
    raise exception 'FAIL clearing did not save null and audit the change';
  end if;
  raise notice 'PASS isolated discharge-comment edit, authorization, stale writes, lifecycle exclusion, and audit rollback';
end;
$proof$;
rollback;
