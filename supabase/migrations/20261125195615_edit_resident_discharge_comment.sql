-- Save an already-discharged resident's comment without invoking the lifecycle RPC.
create or replace function public.can_edit_resident_discharge_comment()
returns boolean language sql stable security definer set search_path = public, pg_temp as $body$
  select exists (
    select 1 from public.user_profile
    where id = auth.uid() and is_active = true
      and (is_admin = true or role in ('admin', 'app_manager') or department in ('admin', 'resident_services'))
  );
$body$;
revoke all on function public.can_edit_resident_discharge_comment() from public, anon, authenticated;
grant execute on function public.can_edit_resident_discharge_comment() to authenticated;

create or replace function public.edit_resident_discharge_comment(
  p_resident_id uuid, p_expected_comment text, p_comment text
)
returns text language plpgsql security definer set search_path = public, pg_temp as $body$
declare
  v_status text;
  v_previous text;
  v_comment text := nullif(btrim(p_comment, E' \n\r\t'), '');
  v_audit_after timestamptz;
begin
  if public.can_edit_resident_discharge_comment() is not true then
    raise exception 'Only authorized resident services staff or administrators may edit this comment.' using errcode = '42501';
  end if;
  if length(v_comment) > 2000 then
    raise exception 'The discharge comment must be 2,000 characters or fewer.' using errcode = '22023';
  end if;

  select status, discharge_reason into v_status, v_previous from public.resident
    where id = p_resident_id and not coalesce(is_soft_deleted, false) for update;
  if not found or v_status is null or v_status not in ('discharged', 'deceased', 'voluntary_left', 'evicted') then
    raise exception 'The resident is no longer eligible for a discharge-comment edit.' using errcode = 'P0001';
  end if;
  if v_previous is not distinct from v_comment then return v_previous; end if;
  if v_previous is distinct from p_expected_comment then
    raise exception 'The discharge comment changed. Close the editor, refresh the record, and try again.' using errcode = '40001';
  end if;

  -- The existing resident audit trigger records old and new values and the effective actor.
  -- Its ordinary failure behavior is best-effort. For this RPC, require its audit row.
  v_audit_after := now();
  update public.resident set discharge_reason = v_comment where id = p_resident_id;
  if not exists (
    select 1 from public.audit_log a
    where a.entity_type = 'resident' and a.entity_id = p_resident_id::text
      and a.action = 'update' and a.actor_id = public.effective_actor_uuid()
      and a.occurred_at = v_audit_after
      and a.field_changes -> 'discharge_reason' = jsonb_build_object('old', v_previous, 'new', v_comment)
  ) then raise exception 'The audit record could not be saved. The comment was not changed.' using errcode = 'P0001'; end if;
  return v_comment;
end;
$body$;
revoke all on function public.edit_resident_discharge_comment(uuid, text, text) from public, anon, authenticated;
grant execute on function public.edit_resident_discharge_comment(uuid, text, text) to authenticated;
