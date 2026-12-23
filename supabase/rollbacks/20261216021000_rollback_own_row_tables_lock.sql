-- Rollback for 20261216021000: puts the six policies back to true / true.
alter policy authenticated_all on public.communication_draft using (true) with check (true);
alter policy authenticated_all on public.communication_thread_read_state using (true) with check (true);
alter policy authenticated_all on public.communication_folder using (true) with check (true);
alter policy authenticated_all on public.communication_thread_folder using (true) with check (true);
alter policy authenticated_all on public.ticket_seen using (true) with check (true);
alter policy authenticated_all on public.kb_acknowledgment using (true) with check (true);
