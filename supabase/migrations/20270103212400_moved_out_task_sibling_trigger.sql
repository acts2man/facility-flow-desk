-- Trigger for the shared "Resident moved out" task (function in 20270103212300). One table change per file.
set local lock_timeout = '3s';

drop trigger if exists trg_task_close_moved_out_siblings on public.task;
create trigger trg_task_close_moved_out_siblings
  after update of status on public.task
  for each row
  when (new.task_type = 'resident_moved_out' and new.status = 'approved' and old.status is distinct from 'approved')
  execute function public.task_close_moved_out_siblings();
