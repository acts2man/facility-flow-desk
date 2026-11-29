-- Keep private ticket messages inaccessible even while the legacy broad policy exists.
-- Only the database owner manages this small staff allowlist. Seed the existing
-- active platform admins; user-editable profile roles cannot grant access.
create table public.support_internal_note_staff (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table public.support_internal_note_staff enable row level security;
revoke all on table public.support_internal_note_staff from public, anon, authenticated;

insert into public.support_internal_note_staff (user_id)
select u.id
from auth.users u
join public.user_profile p on p.id = u.id
where p.is_active and (p.role = 'admin' or p.is_admin is true);

create function public.support_can_access_internal_notes()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.support_internal_note_staff staff
    join public.user_profile profile on profile.id = staff.user_id
    where staff.user_id = (select auth.uid()) and profile.is_active
      and (profile.role = 'admin' or profile.is_admin is true)
  );
$$;
revoke all on function public.support_can_access_internal_notes() from public, anon, authenticated;
grant execute on function public.support_can_access_internal_notes() to authenticated;

create policy help_desk_internal_notes_staff_only on public.ticket_message
as restrictive for all to authenticated
using (is_internal is false or (select public.support_can_access_internal_notes()))
with check (is_internal is false or (select public.support_can_access_internal_notes()));

comment on table public.support_internal_note_staff is
  'Internal help desk note access. A reviewed privileged administration operation must enroll any additional platform administrator.';
