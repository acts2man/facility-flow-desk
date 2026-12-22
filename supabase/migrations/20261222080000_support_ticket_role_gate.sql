-- Support tickets, their messages and attachments: a person sees tickets they filed or were assigned;
-- executives, Operations Manager, IT and the existing support admins see all.
-- Policies altered in place; nothing dropped. Ticket writes by edge functions use the service role and are unaffected.
create or replace function public.can_manage_support_tickets()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.support_can_access_internal_notes()
    or exists (
      select 1 from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where up.id = auth.uid() and up.is_active
        and fa.assigned_role in ('executive_director','app_manager','office_manager','it_department')
    );
$$;

create or replace function public.can_see_support_ticket(p_ticket_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.can_manage_support_tickets()
    or exists (
      select 1 from public.support_ticket t
      where t.id = p_ticket_id and (t.reporter_id = auth.uid() or t.assigned_to = auth.uid())
    );
$$;

revoke all on function public.can_manage_support_tickets() from public, anon;
revoke all on function public.can_see_support_ticket(uuid) from public, anon;
grant execute on function public.can_manage_support_tickets() to authenticated, service_role;
grant execute on function public.can_see_support_ticket(uuid) to authenticated, service_role;

alter policy authenticated_all on public.support_ticket
  using ((reporter_id = (select auth.uid())) or (assigned_to = (select auth.uid())) or (select public.can_manage_support_tickets()))
  with check ((reporter_id = (select auth.uid())) or (select public.can_manage_support_tickets()));
alter policy authenticated_all on public.ticket_message
  using ((select public.can_see_support_ticket(ticket_id))) with check ((select public.can_see_support_ticket(ticket_id)));
alter policy authenticated_all on public.ticket_attachment
  using ((select public.can_see_support_ticket(ticket_id))) with check ((select public.can_see_support_ticket(ticket_id)));
