-- Troy Johnson is not staff at Sacramento Senior Care and his name must not
-- appear anywhere in the CRM. He keeps his own admin login, so any write he
-- makes is attributed to the Executive Director seat (Nina Johnson) instead.
--
-- One chokepoint so there is a single place to change if the mapping ever moves.
create or replace function public.effective_actor_uuid(p_uid uuid default null)
returns uuid language sql stable set search_path = public
as $fn$
  select case coalesce(p_uid, auth.uid())
           when '41e48971-5109-4b7f-b81c-02177f6cf06a'::uuid
             then '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'::uuid   -- -> Executive Director seat
           else coalesce(p_uid, auth.uid())
         end;
$fn$;

revoke all on function public.effective_actor_uuid(uuid) from public, anon;
grant execute on function public.effective_actor_uuid(uuid) to authenticated;

-- Bed-lease stamping now goes through the mapping.
create or replace function public.set_bed_lease_updated_by()
returns trigger language plpgsql security definer set search_path = public
as $fn$
begin
  -- COALESCE, not a bare assignment: the nightly sweeps run without a JWT, and
  -- they must not erase the person who actually made the change.
  new.updated_by := coalesce(public.effective_actor_uuid(), old.updated_by);
  return new;
end $fn$;

notify pgrst, 'reload schema';