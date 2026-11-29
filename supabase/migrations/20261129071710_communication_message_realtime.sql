-- Realtime for inbound CRM email: add public.communication_message to the
-- supabase_realtime publication.
--
-- WHY. Inbound email arrives as a communication_message row (direction =
-- 'inbound') written by the Resend webhook. Until now the Emails page learned
-- about it only by polling (the react-query refetchInterval of 20s on
-- Communications.jsx), and nothing told a user parked on another page at all.
-- Putting the table in the publication lets the browser subscribe to INSERTs
-- and alert the moment a message lands.
--
-- Before this, `ticket_message` was the ONLY table in the publication (added by
-- 20260714213750_support_realtime_unread_tracking.sql, which this follows byte
-- for byte in shape). This migration adds the second.
--
-- SCOPE. Publication membership only:
--   • No RLS change. communication_message and communication_thread each carry a
--     single `authenticated_all` policy whose USING expression is literally
--     `true`, and this migration leaves both exactly as they are — a separate
--     security review owns them.
--   • No table, column, index, trigger, function or grant is touched.
--   • REPLICA IDENTITY is left at the default. Realtime needs more than the
--     default only for UPDATE/DELETE payloads (to populate `old_record`); this
--     feature subscribes to INSERT, where the default carries the full new row.
--
-- CONSEQUENCE WORTH STATING PLAINLY. Supabase Realtime authorizes
-- postgres_changes per subscriber against that table's RLS. Because the policy
-- is `true` for `authenticated`, every signed-in browser is authorized for every
-- inbound row, so each INSERT payload (sender, subject, body) is delivered to
-- every open CRM session and discarded in the client. The ALERT is scoped
-- correctly — src/lib/threadAccess.js decides it, the same rule the Emails page
-- uses — but the PAYLOAD is only as scoped as the RLS above. Narrowing it is the
-- RLS cleanup's job, not this migration's.
--
-- Safe to re-run: the guard checks publication membership first, so a second
-- apply is a no-op rather than a `relation is already member of publication`
-- error (42710).

do $$ begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'communication_message'
  ) then
    alter publication supabase_realtime add table public.communication_message;
  end if;
end $$;

-- Let PostgREST pick the change up without waiting for its own cache cycle.
notify pgrst, 'reload schema';
