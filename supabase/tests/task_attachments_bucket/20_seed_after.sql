-- objects in the NEW bucket, inserted as the superuser. T1 = visible to the overseer(21) + assignee(03); T2 = assignee(03), rsc(05); T3 = legal case.
-- U03 / U04 = "staging folders" of login 03 / 04 ({uid}/{uuid}/file). The app no longer writes such paths; they are seeded (and referenced by
-- real tasks / comments below) to prove that NO reference and NO own-folder rule opens them.
\set ON_ERROR_STOP 1
insert into storage.objects (bucket_id, name) values
  ('task-attachments', 'a0000000-0000-0000-0000-000000000001/seed1.png'),
  ('task-attachments', 'a0000000-0000-0000-0000-000000000002/seed2.png'),
  ('task-attachments', 'a0000000-0000-0000-0000-000000000003/legal.pdf'),
  ('task-attachments', '00000000-0000-0000-0000-000000000003/b0000000-0000-0000-0000-000000000001/staged_on_t1.png'),
  ('task-attachments', '00000000-0000-0000-0000-000000000003/b0000000-0000-0000-0000-000000000002/staged_on_t2.png'),
  ('task-attachments', '00000000-0000-0000-0000-000000000003/b0000000-0000-0000-0000-000000000003/staged_in_t1_comment.png'),
  ('task-attachments', '00000000-0000-0000-0000-000000000003/b0000000-0000-0000-0000-000000000004/orphan.png'),
  ('task-attachments', '00000000-0000-0000-0000-000000000004/b0000000-0000-0000-0000-000000000005/mine_u04.png');
-- stored urls exactly as getPublicUrl() writes them (a PRIVATE bucket still gets the /object/public/ shape; the app signs it on read)
update public.task set attachments = '[{"name":"staged_on_t1.png","url":"https://x.supabase.co/storage/v1/object/public/task-attachments/00000000-0000-0000-0000-000000000003/b0000000-0000-0000-0000-000000000001/staged_on_t1.png"}]'
  where id = 'a0000000-0000-0000-0000-000000000001';
update public.task set attachments = '[{"name":"staged_on_t2.png","url":"https://x.supabase.co/storage/v1/object/public/task-attachments/00000000-0000-0000-0000-000000000003/b0000000-0000-0000-0000-000000000002/staged_on_t2.png"}]'
  where id = 'a0000000-0000-0000-0000-000000000002';
insert into public.task_comment (task_id, body, attachments) values ('a0000000-0000-0000-0000-000000000001', 'c',
  '[{"name":"c.png","url":"https://x.supabase.co/storage/v1/object/public/task-attachments/00000000-0000-0000-0000-000000000003/b0000000-0000-0000-0000-000000000003/staged_in_t1_comment.png"}]');
