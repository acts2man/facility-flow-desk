drop policy if exists timecard_select_readers on public.timecard;
alter policy authenticated_all on public.timecard using (true) with check (true);
drop function if exists public.can_read_timecards();
