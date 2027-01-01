-- Phone notifications for Internal Chat, step 1 of 2: the phone-notification queue may also open Communications.
--
-- task_push_queue (migration 20270104051700) only allowed a url under /tasks. A chat notification opens /communications.
-- The body rule is NOT changed: the sentence is still one general line ending "Open the CRM." with no name, no title
-- and no message text, because it shows on a locked screen.
--
-- WHO CAN READ OR WRITE: unchanged. Row security on, no policy, no grant to anon or authenticated; service role only.
set local lock_timeout = '3s';

alter table public.task_push_queue drop constraint if exists task_push_queue_url_tasks;
alter table public.task_push_queue add constraint task_push_queue_url_tasks
  check (url ~ '^(/tasks(\?task=[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})?|/communications)$');
