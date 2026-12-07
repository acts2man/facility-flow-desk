-- Rollback for 20261207011500_overseer_task_delete_rule. Restores the live task_delete policy (read 2026-12-07) and removes everything the
-- migration added. DATA LOSS: task.created_by_user_id is dropped, so every stamp written since the migration is lost (an overseer's
-- own tasks would need re-stamping by hand). Re-applying the migration restores the rule but not the lost stamps.
drop trigger if exists trg_task_comment_overseer_author_guard on public.task_comment;
drop trigger if exists trg_task_overseer_delete_state_guard on public.task;
drop function if exists public.task_comment_overseer_author_guard();
drop function if exists public.task_overseer_delete_state_guard();
drop policy if exists task_comment_overseer_delete_lock on public.task_comment;

alter policy task_delete on public.task
  using (
    case when task_type = 'legal_case' then public.is_legal_exec()
         when task_type = 'permit_item' then public.is_exec_projects_access()
         when task_type = 'licensing_item' then public.is_licensing_access()
         else public.can_see_task(assigned_to, assigned_by, reviewer_id, requested_approver_id, escalated_to)
    end
  );

drop trigger if exists trg_task_created_by_immutable on public.task;
drop trigger if exists trg_task_stamp_created_by on public.task;
drop function if exists public.task_created_by_immutable();
drop function if exists public.task_stamp_created_by();
drop function if exists public.overseer_can_delete_task(uuid);
alter table public.task drop column if exists created_by_user_id;

notify pgrst, 'reload schema';
