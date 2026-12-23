-- Help & Support admin badge: stop counting finished tickets.
--
-- get_admin_unread_support_count() counted every non-archived ticket with a
-- reporter message the admin had never opened, whatever its status. Resolving a
-- ticket (by hand or by the merge trigger) does not mark it seen, so resolved
-- tickets stayed in the number forever. On 2026-12-15 the owner's badge read 12:
-- 3 open / in-progress tickets and 9 resolved ones.
--
-- New rule: a ticket counts when it has a reporter message newer than the
-- admin's last look AND either it is still open (not resolved / closed), or that
-- message arrived AFTER it was resolved / closed (a reporter writing back on a
-- finished ticket still needs a look; such a reply does not reopen the ticket).
-- Who is counted (assignee, or the default admin when unassigned), the
-- signature, SECURITY DEFINER and grants are unchanged. Read-only; no data
-- is written.
create or replace function public.get_admin_unread_support_count()
 returns integer
 language sql
 security definer
 set search_path to 'public'
as $function$
  select count(distinct t.id)::int
    from public.support_ticket t
    join public.ticket_message m on m.ticket_id = t.id
    left join public.ticket_seen s on s.ticket_id = t.id and s.user_id = auth.uid()
   where m.author_kind = 'user' and m.is_internal = false
     and t.archived_at is null
     and m.created_at > coalesce(s.last_seen_at, 'epoch'::timestamptz)
     and ( t.status not in ('resolved', 'closed')
        or m.created_at > coalesce(greatest(t.resolved_at, t.closed_at), 'infinity'::timestamptz) )
     and ( t.assigned_to = auth.uid()
        or (t.assigned_to is null and auth.uid() = (select value::uuid from public.app_config where key='support_default_admin_id')) );
$function$;

revoke all on function public.get_admin_unread_support_count() from public, anon;
grant execute on function public.get_admin_unread_support_count() to authenticated, service_role;
