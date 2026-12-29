drop policy if exists "walkthrough_photos_training_select" on storage.objects;
drop function if exists public.walkthrough_training_view(uuid);
drop function if exists public.walkthrough_training_can_read_photo(text);
drop function if exists public.walkthrough_training_can_view(uuid);
alter table public.overseer_cover drop column if exists training;
