-- Ask AI actions: the audit function also accepts calendar_event_cancel and calendar_event_move. Nothing else changes.
-- Who can read: audit_log's existing rules (unchanged). Who can write: any signed-in login may add a row about THEIR OWN
-- action, only through this function, only for the listed actions. No table, grant or policy is changed.
create or replace function public.ai_assistant_audit(p_action text, p_entity_type text, p_entity_id text, p_detail jsonb default null)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_me uuid := auth.uid();
  v_email text;
begin
  if v_me is null then
    raise exception 'You must be signed in.' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('calendar_event_add', 'resident_appointment_add', 'resident_compliance_date', 'task_add_self', 'task_add_note', 'task_mark_done', 'task_extension', 'calendar_event_cancel', 'calendar_event_move') then
    raise exception 'Unknown Ask AI action.' using errcode = '22023';
  end if;
  select email into v_email from public.user_profile where id = v_me;
  insert into public.audit_log (occurred_at, actor_id, actor_email, actor_name, source, event_category, action, entity_type, entity_id, field_changes, notes)
  values (now(), public.effective_actor_uuid(v_me), v_email, null, 'ask_ai', 'mutation', p_action, left(coalesce(p_entity_type, ''), 60),
          left(coalesce(p_entity_id, ''), 80), coalesce(p_detail, '{}'::jsonb), 'Done through Ask AI after the person pressed Confirm.');
end $$;
revoke all on function public.ai_assistant_audit(text, text, text, jsonb) from public, anon;
grant execute on function public.ai_assistant_audit(text, text, text, jsonb) to authenticated;
