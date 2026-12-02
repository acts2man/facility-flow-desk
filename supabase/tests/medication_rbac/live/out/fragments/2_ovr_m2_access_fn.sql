-- ── 1. one home-scoped question, asked by every new policy ───────────────────
create or replace function public.overseer_can_access_resident(p_resident text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.overseer__is_overseer() and exists (
    select 1
    from public.resident r
    join public.assignment a on a.resident_id = r.id and a.status = 'active'
    join public.bed b on b.id = a.bed_id
    join public.room rm on rm.id = b.room_id
    where r.id::text = p_resident
      and r.status = 'active'
      and coalesce(r.is_soft_deleted, false) = false
      and rm.facility_id in (select public.overseer__my_homes()))
$$;
revoke all on function public.overseer_can_access_resident(text) from public;
revoke all on function public.overseer_can_access_resident(text) from anon;
grant execute on function public.overseer_can_access_resident(text) to authenticated, service_role;

