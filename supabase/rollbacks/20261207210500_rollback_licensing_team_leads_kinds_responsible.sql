-- Rollback for 20261207210500_licensing_team_leads_kinds_responsible.sql.
-- NOT a migration (outside supabase/migrations on purpose). Run by hand only if the change must be undone.
--
-- Refuses while any Appeals / Annual Visits item or any assigned licensing task exists, because putting back the
-- old kind CHECK and the old "no parties" CHECK would otherwise fail (or hide data). Remove or re-home those first.
do $$
begin
  if exists (select 1 from public.licensing_item where kind in ('appeal', 'annual_visit')) then
    raise exception 'Appeals / Annual Visits items exist; resolve and move them before rolling back.';
  end if;
  if exists (select 1 from public.task where task_type = 'licensing_item' and (assigned_to is not null or assigned_by is not null)) then
    raise exception 'Assigned licensing tasks exist; clear the responsible person on those items before rolling back.';
  end if;
end $$;

alter table public.task drop constraint task_licensing_item_no_parties_check;
alter table public.task add constraint task_licensing_item_no_parties_check check (
  task_type is distinct from 'licensing_item'
  or (assigned_to is null and assigned_by is null and reviewer_id is null
      and requested_approver_id is null and escalated_to is null));

alter table public.licensing_item drop constraint licensing_item_kind_check;
alter table public.licensing_item add constraint licensing_item_kind_check
  check (kind in ('application', 'license_change', 'enforcement'));

-- Keep the new columns' data (deadline / target task links) out of the way, then drop them.
alter table public.licensing_item drop column deadline_task_id, drop column target_task_id, drop column responsible_user_id;

-- Functions: put back the 20261009042645 definitions of licensing_stages, licensing_stage_label, is_licensing_access,
-- licensing_stamp_actor, licensing_item_sync_task_title, licensing_item_create, licensing_item_resolve and
-- licensing_item_remove (copy them from that file), then:
drop function if exists public.licensing_item_update(uuid, jsonb);
drop function if exists public.licensing_sync_item_tasks(uuid);
drop function if exists public.licensing_close_dated_tasks(public.licensing_item, text, text);
drop function if exists public.licensing_assignable_user(uuid);
notify pgrst, 'reload schema';
