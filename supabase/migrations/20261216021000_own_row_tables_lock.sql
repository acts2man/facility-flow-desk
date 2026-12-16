-- Open tables, batch 1: six per-person tables now show each login only its own rows.
--
-- Each of these tables had one policy, authenticated_all (FOR ALL, true / true), so any signed-in login could read,
-- change or delete every other login's rows: e-mail drafts (to, cc, subject and body of unsent mail), inbox read
-- marks, personal inbox folders and folder assignments, help-desk "last seen" marks, and Team Hub acknowledgments.
--
-- Every caller already asks for its own rows only (read 2026-12-16):
--   communication_draft             src/lib/communicationDrafts.js, keyed on actualUser.id (the real login)
--   communication_thread_read_state useThreadReadState (actualUser.id); writes via mark_thread_read (SECURITY DEFINER)
--   communication_folder            Communications.jsx filter created_by = actualUser.id; writes via create_folder / delete_folder (definer)
--   communication_thread_folder     Communications.jsx filter user_id = actualUser.id; writes via bulk_set_thread_folder / delete_folder (definer)
--   ticket_seen                     SupportNotificationsProvider filter user_id; writes via mark_ticket_seen (definer)
--   kb_acknowledgment               TeamHubArticle filter + create with user_id = the signed-in user
-- No SECURITY INVOKER function and no edge function reads them (definer functions run as the owner and are unaffected;
-- a cascade delete from a parent ignores row security). Every row on live names an existing login (1 read-state row
-- with no matching profile stays readable by nobody, which is correct).
--
-- The policy is ALTERed in place (same name, same FOR ALL, same role), only its predicate narrows. Nothing is dropped.
-- Known side effect: while "View as" is on, the inbox already shows the REAL login's drafts / folders / read marks
-- (those screens use actualUser); Team Hub's "acknowledged" badge during View as now reads the real login's row.

alter policy authenticated_all on public.communication_draft
  using (user_id = (select auth.uid())::text) with check (user_id = (select auth.uid())::text);

alter policy authenticated_all on public.communication_thread_read_state
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter policy authenticated_all on public.communication_folder
  using (created_by = (select auth.uid())) with check (created_by = (select auth.uid()));

alter policy authenticated_all on public.communication_thread_folder
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter policy authenticated_all on public.ticket_seen
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter policy authenticated_all on public.kb_acknowledgment
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
