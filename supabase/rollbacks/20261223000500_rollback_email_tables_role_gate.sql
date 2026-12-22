alter policy authenticated_all on public.communication_thread using (true) with check (true);
alter policy authenticated_all on public.communication_message using (true) with check (true);
alter policy authenticated_all on public.communication_attachment using (true) with check (true);
alter policy authenticated_all on public.communication_contact using (true) with check (true);
