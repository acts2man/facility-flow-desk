-- Hand-made Maintenance requests. Runs after the 20261221201500 proof's own seed and checks.
-- The stand-in scope gate is set to the live body: leadership or a Maintenance member see every home (and a request with no home).
create or replace function public.maintenance_review_scope_ok(p uuid) returns boolean language sql stable as $$
  select public.overseer__is_leadership() or public.overseer__is_member()
      or exists (select 1 from public.proof_scope where user_id = auth.uid() and facility_id = p) $$;
insert into public.task (id, task_type, title, description, priority, assigned_to, assigned_by, facility_id, attachments) values
  ('00000000-0000-0000-0000-00000000b001','maintenance_request','Home 9- entrance of home','Step is loose','urgent',
   '00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-00000000f009',
   '[{"url":"https://x.supabase.co/storage/v1/object/public/task-attachments/b001/1-IMG_1.jpeg","name":"IMG_1.jpeg"},
     {"url":"https://x.supabase.co/storage/v1/object/public/task-attachments/b001/2-quote.pdf","name":"quote.pdf"}]'),
  ('00000000-0000-0000-0000-00000000b002','maintenance_request','Sewer leaking','Smell by the back door','normal',
   '00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000b1',null,'[]'),
  ('00000000-0000-0000-0000-00000000b003','maintenance_request','Old blinds','done already','normal',
   '00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-00000000f009','[]'),
  ('00000000-0000-0000-0000-00000000b004','task','Not a repair','plain task','normal',
   '00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-00000000f009','[]');
update public.task set status = 'approved' where id = '00000000-0000-0000-0000-00000000b003';
-- Vendor ids for the checks (signed-in users cannot read maintenance_vendor).
create or replace function public.proof_vendor_id(p text) returns uuid language sql stable security definer set search_path = public, pg_temp
  as $$ select id from public.maintenance_vendor where name = p $$;
grant execute on function public.proof_vendor_id(text) to authenticated;
