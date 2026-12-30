-- Delete a licensing / ombudsman visit (owner request 2026-12-29: "I need to be able to delete them").
--
-- facility_visit_delete(visit) removes the visit with its citations, allegations, on-site list and civil penalty
-- (all ON DELETE CASCADE), and the visit's document rows. Before that it cancels every open task the visit made
-- (one per citation, and the civil penalty mail / pay tasks) with a task_event saying why, and resolves the leadership
-- "citation recorded" alerts of that visit. It returns the storage paths of the removed documents so the screen can
-- remove the files too (best effort; the bucket is private either way).
--
-- Who: a licensing seat (is_facility_licensing_access(): executive_director, app_manager, home_director,
-- compliance_manager, office_manager), never a login the overseer lock applies to. The same seats may already remove
-- a citation. Refused while the visit's civil penalty is ready to pay or paid: that is a money record.
-- Writes facility_licensing_visit (+ cascades), facility_document, task, task_event and system_alert only.

create or replace function public.facility_visit_delete(p_visit uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v       public.facility_licensing_visit;
  v_pen   public.facility_visit_civil_penalty;
  t       record;
  v_paths text[];
  v_tasks int := 0;
  v_docs  int := 0;
begin
  if auth.uid() is null or not public.is_facility_licensing_access() or public.overseer_lock_applies() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select * into v from public.facility_licensing_visit where id = p_visit for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'That visit no longer exists.');
  end if;
  select * into v_pen from public.facility_visit_civil_penalty where visit_id = p_visit for update;
  if found and v_pen.status in ('ready_to_pay', 'paid') then
    return jsonb_build_object('ok', false, 'error',
      'This visit has a civil penalty that accounting is paying or has paid, so it cannot be deleted.');
  end if;
  if found and v_pen.status <> 'cancelled' then
    return jsonb_build_object('ok', false, 'error',
      'This visit has a civil penalty. Edit the visit, answer No to the civil penalty question and save, then delete it.');
  end if;

  for t in
    select tk.id, tk.status from public.task tk
     where tk.status in ('pending', 'rework', 'submitted')
       and (tk.id in (select d.task_id from public.facility_licensing_deficiency d where d.visit_id = p_visit and d.task_id is not null)
            or tk.id in (v_pen.mail_task_id, v_pen.pay_task_id))
  loop
    update public.task
       set status = 'cancelled', closed_at = coalesce(closed_at, now()), snoozed_until = null, last_activity_at = now()
     where id = t.id;
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (t.id, 'cancelled', t.status, 'cancelled', auth.uid(), 'The licensing / ombudsman visit was deleted');
    v_tasks := v_tasks + 1;
  end loop;

  update public.system_alert
     set resolved_at = now()
   where resolved_at is null
     and alert_type = 'facility_visit_cited'
     and context_key like 'facility_visit_cited:' || p_visit::text || ':%';

  select coalesce(array_agg(storage_path) filter (where storage_path is not null), '{}') into v_paths
    from public.facility_document where entity_type = 'licensing_visit' and entity_id = p_visit;
  delete from public.facility_document where entity_type = 'licensing_visit' and entity_id = p_visit;
  get diagnostics v_docs = row_count;
  if v_pen.id is not null then
    v_paths := v_paths || coalesce((select array_agg(storage_path) from public.facility_visit_civil_penalty_file
                                     where penalty_id = v_pen.id), '{}');
  end if;

  delete from public.facility_licensing_visit where id = p_visit;

  return jsonb_build_object('ok', true, 'tasks_cancelled', v_tasks, 'documents_removed', v_docs,
                            'storage_paths', to_jsonb(v_paths));
end;
$$;
revoke all on function public.facility_visit_delete(uuid) from public, anon;
grant execute on function public.facility_visit_delete(uuid) to authenticated;
comment on function public.facility_visit_delete(uuid) is
  'Deletes a licensing / ombudsman visit and what it made (2026-12-29). Licensing seats only, never an overseer; refused while its civil penalty is ready to pay or paid.';
