alter policy authenticated_all on public.support_ticket using (true) with check (true);
alter policy authenticated_all on public.ticket_message using (true) with check (true);
alter policy authenticated_all on public.ticket_attachment using (true) with check (true);
drop function if exists public.can_see_support_ticket(uuid);
drop function if exists public.can_manage_support_tickets();
