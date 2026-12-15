-- Rollback for the S2 force_urgent migration. Not a migration (kept outside supabase/migrations on purpose).
drop trigger if exists trg_walkthrough_answer_force_urgent on public.walkthrough_answer;
drop function if exists public.walkthrough_answer_force_urgent();
alter table public.walkthrough_item drop column if exists force_urgent;
alter table public.walkthrough_item drop column if exists bucket;
