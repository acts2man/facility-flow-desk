-- Extra fixture columns for 20261221220500 (throwaway cluster only). Shapes read from live 2026-12-21: task.attachments is jsonb
-- ([{url, name, uploaded_at, uploaded_by}]) and task.priority allows 'urgent'.
alter table public.task add column if not exists attachments jsonb default '[]'::jsonb;
alter table public.task drop constraint if exists task_priority_check;
alter table public.task add constraint task_priority_check check (priority in ('low','normal','high','urgent'));
