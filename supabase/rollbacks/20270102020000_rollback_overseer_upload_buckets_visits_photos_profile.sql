-- Restores overseer_can_add_object to the body it had before 20270102020000 (the version of 20270102003000).
create or replace function public.overseer_can_add_object(p_bucket text, p_name text)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select case
    when p_bucket = 'resident-documents' then public.overseer_can_access_resident(split_part(p_name, '/', 1))
    when p_bucket = 'walkthrough-photos' then true
    when p_bucket = 'task-attachments' then true
    when p_bucket = 'care-home-files' then public.care_home_task_photo_can_add(p_name)
    when p_bucket = 'support-attachments' then exists (
      select 1 from public.support_ticket t
      where t.id::text = split_part(p_name, '/', 1)
        and t.reporter_id = auth.uid())
    when p_bucket = 'billing-documents' then
      p_name ~ '^receipts/[^/]+/[^/]+$'
      and exists (
        select 1 from public.receipt_pending rp
        where rp.id::text = split_part(p_name, '/', 2)
          and rp.status in ('pending', 'submitted', 'rejected'))
    when p_bucket = 'home-sketches' then coalesce(public.home_sketch_photo_ok(p_name), false)
    when p_bucket = 'home-shutoff-photos' then coalesce(public.home_shutoff_photo_ok(p_name), false)
    else false end
$function$;
