-- Rollback for 20261212124700_maintenance_proof_photos.sql. Kept outside supabase/migrations on purpose.
-- Restores the four replaced functions to their previous text (cut from the migrations that defined them; identical to live on 2026-12-09),
-- drops everything the migration added, and removes the switch row. Photos already uploaded stay in the private bucket; the two proof tables
-- are dropped, so the list of which photos belonged to which submission is lost (the files and the task events remain).

create or replace function public.overseer_can_upload_photo(p_name text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  begin v_id := (storage.foldername(p_name))[1]::uuid; exception when others then return false; end;
  if p_name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$' then return false; end if;
  return exists (select 1 from public.walkthrough w where w.id = v_id and w.overseer_id = auth.uid() and w.status = 'draft')
      or (public.overseer__is_member() and exists (select 1 from public.overseer_repair_state s where s.task_id = v_id));
end $$;


create or replace function public.overseer_can_read_photo(p_name text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  begin v_id := (storage.foldername(p_name))[1]::uuid; exception when others then return false; end;
  return exists (select 1 from public.walkthrough w where w.id = v_id and (
            w.overseer_id = auth.uid()
            or (not w.is_practice and public.overseer__is_leadership())
            or (not w.is_practice and public.overseer__is_member() and exists (
                  select 1 from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id
                  where a.walkthrough_id = w.id and i.category = 'maintenance'))))
      or ((public.overseer__is_member() or public.overseer__is_leadership())
          and exists (select 1 from public.overseer_repair_state s where s.task_id = v_id));
end $$;


create or replace function public.task_walkthrough_item_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.task_type is distinct from 'walkthrough_item' then return new; end if;
  elsif tg_op = 'DELETE' then
    if old.task_type is distinct from 'walkthrough_item' then return old; end if;
  else
    if old.task_type is distinct from 'walkthrough_item' and new.task_type is distinct from 'walkthrough_item' then return new; end if;
  end if;
  -- the walkthrough functions run as the owner; so do the scheduled jobs and service role
  if current_user not in ('authenticated', 'anon') then return coalesce(new, old); end if;
  if tg_op in ('INSERT', 'DELETE') then
    raise exception 'Walkthrough tasks are created and removed by the walkthrough only.' using errcode = '42501';
  end if;
  if new.task_type is distinct from old.task_type or new.facility_id is distinct from old.facility_id
     or new.due_date is distinct from old.due_date or new.assigned_to is distinct from old.assigned_to
     or new.reviewer_id is distinct from old.reviewer_id or new.title is distinct from old.title
     or new.source_entity_id is distinct from old.source_entity_id or new.priority is distinct from old.priority then
    raise exception 'The owner, due date and details of a walkthrough task cannot be changed here.' using errcode = '42501';
  end if;
  if auth.uid() is distinct from old.assigned_to then
    raise exception 'You can see this task but not change it.' using errcode = '42501';
  end if;
  return new;
end $$;


create or replace function public.maintenance_close(p_task_id uuid, p_note text, p_photo_path text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.task; v_setting text;
begin
  if not public.overseer__is_member() then raise exception 'You do not have access to this.' using errcode = '42501'; end if;
  select * into t from public.task where id = p_task_id and task_type = 'walkthrough_item'
     and exists (select 1 from public.overseer_repair_state where task_id = p_task_id) for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That repair was not found.'); end if;
  if t.status not in ('pending', 'rework') then return jsonb_build_object('ok', false, 'error', 'That repair is already closed.'); end if;
  select photo_on_close into v_setting from public.task_type_setting where task_type = 'repair';
  if coalesce(v_setting, 'optional') = 'required' and p_photo_path is null then
    return jsonb_build_object('ok', false, 'error', 'A photo of the finished fix is required.');
  end if;
  if p_photo_path is not null and not public.overseer__photo_ok(p_photo_path, p_task_id) then
    return jsonb_build_object('ok', false, 'error', 'The photo is not valid.');
  end if;
  update public.task set status = 'approved', review_note = nullif(btrim(p_note), ''), reviewed_at = now(), updated_at = now() where id = p_task_id;
  update public.overseer_repair_state set closed_note = nullif(btrim(p_note), ''), closed_photo_path = p_photo_path where task_id = p_task_id;
  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (p_task_id, 'closed', t.status, 'approved', public.effective_actor_uuid(auth.uid()), 'Closed by a Maintenance member');
  return jsonb_build_object('ok', true);
end $$;


drop function if exists public.maintenance_proof_review_queue();
drop function if exists public.maintenance_proof_review(uuid, text, text);
drop function if exists public.maintenance_proof_submit(uuid, text);
drop function if exists public.maintenance_proof_add(uuid, text);
drop function if exists public.maintenance_proof_status(uuid);
drop function if exists public.maintenance_proof_enabled();
drop function if exists public.maintenance_proof_blocks_direct_status(uuid);
drop function if exists public.maintenance_proof__can_review(uuid);
drop function if exists public.maintenance_proof__can_read(uuid);
drop function if exists public.maintenance_proof__can_upload(uuid);
drop function if exists public.maintenance_proof__is_primary(uuid);
drop function if exists public.maintenance_proof__is_team_lead(uuid);
drop function if exists public.maintenance_proof__is_repair(uuid);
drop function if exists public.maintenance_proof__on();
drop table if exists public.maintenance_proof_review;
drop table if exists public.maintenance_proof_photo;
delete from public.overseer_portal_settings where key = 'maintenance_proof_enabled';
notify pgrst, 'reload schema';
