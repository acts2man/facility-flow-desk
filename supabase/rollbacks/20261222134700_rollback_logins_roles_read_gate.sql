alter policy authenticated_all on public.user_profile using (true) with check (true);
alter policy authenticated_all on public.functional_assignment using (true) with check (true);
