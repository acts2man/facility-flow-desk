-- The live triggers on public.task that act on these rows. Their FUNCTIONS are the real committed ones (cut from their own
-- migrations by the verify script); only the CREATE TRIGGER lines are here.
drop trigger if exists trg_task_sync_completed_flag on public.task;
create trigger trg_task_sync_completed_flag before insert or update on public.task
  for each row execute function public.task_sync_completed_flag();

drop trigger if exists trg_task_due_date_guard on public.task;
create trigger trg_task_due_date_guard before update of due_date, original_due_date, assigned_to on public.task
  for each row when (new.due_date is distinct from old.due_date
                  or new.original_due_date is distinct from old.original_due_date
                  or new.assigned_to is distinct from old.assigned_to)
  execute function public.task_due_date_guard();
