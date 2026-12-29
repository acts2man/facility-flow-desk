-- Training pair: a trainer can watch the trainee's in-progress walkthrough, read only.
-- A "training" cover window is an overseer_cover row whose note is exactly 'Training pair' (written only by the executive-only
-- overseer_cover_set; the table has no client write grant). The covering person (trainer) may READ the covered person's (trainee's)
-- non-practice walkthrough for the current week while the window is active (Pacific date, not cancelled, trainer login active).
-- Nothing here writes. It never touches the trainee's arrival/departure stamps, ownership, location checks or answers.
set local lock_timeout = '3s';

alter table public.overseer_cover
  add column if not exists training boolean generated always as (coalesce(note, '') = 'Training pair') stored;

create or replace function public.walkthrough_training_can_view(p_owner uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and p_owner is not null and exists (
    select 1 from public.overseer_cover c
    join public.user_profile cu on cu.id = c.covering_user_id and coalesce(cu.is_active, false)
    join public.user_profile tu on tu.id = c.covered_user_id and coalesce(tu.is_active, false)
    where c.training and c.cancelled_at is null
      and c.covering_user_id = auth.uid() and c.covered_user_id = p_owner
      and public.overseer__today() between c.starts_on and c.ends_on)
$$;

create or replace function public.walkthrough_training_can_read_photo(p_name text) returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  begin v_id := (storage.foldername(p_name))[1]::uuid; exception when others then return false; end;
  return exists (select 1 from public.walkthrough w
    where w.id = v_id and not w.is_practice and w.status <> 'cancelled'
      and w.week_start = public.overseer__week_start(public.overseer__today())
      and public.walkthrough_training_can_view(w.overseer_id));
end $$;

create or replace function public.walkthrough_training_view(p_owner uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.walkthrough_training_can_view(p_owner) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true, 'as_of', now(), 'walkthroughs', coalesce((
    select jsonb_agg(jsonb_build_object(
      'walkthrough', public.overseer__wt_json(w),
      'answers', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'code', i.code, 'label', i.label, 'status', a.status,
          'note', a.note, 'urgent', a.urgent, 'photo_paths', a.photo_paths, 'resident_label', a.resident_label) order by i.sort, i.code)
        from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id where a.walkthrough_id = w.id), '[]'::jsonb))
      order by w.walkthrough_date desc)
    from public.walkthrough w
    where w.overseer_id = p_owner and not w.is_practice and w.status <> 'cancelled'
      and w.week_start = public.overseer__week_start(public.overseer__today())), '[]'::jsonb));
end $$;

revoke all on function public.walkthrough_training_can_view(uuid) from public, anon;
revoke all on function public.walkthrough_training_can_read_photo(text) from public, anon;
revoke all on function public.walkthrough_training_view(uuid) from public, anon;
grant execute on function public.walkthrough_training_can_view(uuid) to authenticated, service_role;
grant execute on function public.walkthrough_training_can_read_photo(text) to authenticated, service_role;
grant execute on function public.walkthrough_training_view(uuid) to authenticated, service_role;

-- A second, permissive SELECT policy next to walkthrough_photos_select (permissive policies OR together; nothing existing is edited).
drop policy if exists "walkthrough_photos_training_select" on storage.objects;
create policy "walkthrough_photos_training_select" on storage.objects
  for select to authenticated
  using (bucket_id = 'walkthrough-photos' and public.walkthrough_training_can_read_photo(name));
