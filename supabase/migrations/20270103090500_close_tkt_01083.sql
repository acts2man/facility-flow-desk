-- TKT-01083: close the ticket and tell the reporter, now that PR #2124 (migration 20270103060500,
-- overseer_add_resident_ssn) is merged and live (ledger row created_by null; function present; anon cannot run it).
--
-- Data only. It touches one support_ticket row (by ticket number, only while still open / in progress and not
-- archived) and adds one reporter-visible ticket_message, only if that ticket has no outcome message yet. A second
-- run does nothing. Same shape as ai_dev_close_merged_ticket() (20261214194500). No billing object is touched.

do $$
declare
  v_ticket uuid;
begin
  update public.support_ticket
     set status = 'resolved',
         resolved_at = coalesce(resolved_at, now()),
         archived_at = coalesce(archived_at, now()),
         resolution_summary = coalesce(nullif(resolution_summary, ''),
           'Built in PR #2124 (migration 20270103060500), live: an overseer sees the last four of a saved SSN on the Insurance tab and can add one only when none is saved.')
   where ticket_number = 'TKT-01083'
     and status in ('open', 'in_progress')
     and archived_at is null
  returning id into v_ticket;

  if v_ticket is null then
    raise notice 'TKT-01083 not open, nothing changed';
    return;
  end if;

  if not exists (
    select 1 from public.ticket_message m
     where m.ticket_id = v_ticket and not m.is_internal and m.metadata ? 'ai_developer_outcome'
  ) then
    insert into public.ticket_message (ticket_id, author_kind, author_name, kind, body, is_internal, metadata)
    values (v_ticket, 'ai', 'AI Developer', 'message',
      'This is now live. On an Administrator Overseer''s Insurance tab she sees only the last four digits of a saved SSN. '
      || 'If no SSN is saved on a policy, she can type one in with the Add SSN button; after saving, only the last four show '
      || 'and she cannot view, change or remove it. She can do this only for residents in her own homes. The full number still '
      || 'needs the PIN and is only for the roles that had it before. If you still see a problem, please reply here.',
      false, jsonb_build_object('ai_developer_outcome', true, 'pr_number', 2124));
  end if;
end $$;
