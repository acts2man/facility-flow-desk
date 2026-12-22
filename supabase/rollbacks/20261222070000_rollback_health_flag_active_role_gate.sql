alter policy authenticated_all on public.health_flag using (true) with check (true);
alter policy authenticated_all on public.resident_health_flag using (true) with check (true);
