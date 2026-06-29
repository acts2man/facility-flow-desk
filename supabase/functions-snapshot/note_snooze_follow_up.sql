CREATE OR REPLACE FUNCTION public.note_snooze_follow_up(p_follow_up_id uuid, p_new_due_date date, p_reason_code text, p_reason_text text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare r note_follow_up%rowtype; v_notified boolean := false; v_prev date;
begin
  select * into r from note_follow_up where id = p_follow_up_id;
  if r.id is null then return jsonb_build_object('error','follow_up_not_found'); end if;
  if r.snooze_count >= 5 then return jsonb_build_object('error','max_snoozes'); end if;
  if r.snooze_count = 4 and coalesce(r.manager_approval_granted,false) = false then
    return jsonb_build_object('error','manager_approval_required');
  end if;
  v_prev := r.due_date;
  if r.snooze_count = 3 then v_notified := true; end if;
  update note_follow_up set
    due_date = p_new_due_date,
    snooze_count = r.snooze_count + 1,
    escalation_notified = case when r.snooze_count = 3 then true else escalation_notified end,
    manager_approval_granted = case when r.snooze_count = 4 then false else manager_approval_granted end,
    snooze_history = coalesce(snooze_history,'[]'::jsonb) || jsonb_build_object(
      'event_type','snoozed','previous_due_date', v_prev, 'new_due_date', p_new_due_date,
      'reason_code', p_reason_code, 'reason_text', p_reason_text, 'snoozed_at', now()),
    updated_at = now()
    where id = p_follow_up_id;
  return jsonb_build_object('success', true, 'notified_author', v_notified);
end; $function$
