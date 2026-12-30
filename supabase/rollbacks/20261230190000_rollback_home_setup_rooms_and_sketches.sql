-- Rollback for 20261230190000_home_setup_rooms_and_sketches.sql. Drops the room-move and sketch objects.
-- The private bucket home-sketches is left in place (it may hold pictures; remove it by hand only after copying them out).
begin;
drop policy if exists "home_sketches_select" on storage.objects;
drop policy if exists "home_sketches_insert" on storage.objects;
drop function if exists public.home_sketch_remove(uuid, uuid);
drop function if exists public.home_sketch_add(uuid, text, text, text);
drop function if exists public.home_sketch_list(uuid);
drop function if exists public.home_sketch_photo_ok(text);
drop table if exists public.home_sketch;
drop function if exists public.home_room_move(uuid, uuid, uuid, boolean, text, uuid, uuid);
drop function if exists public.home_room_log(uuid, int);
drop function if exists public.home_room_occupants(uuid);
drop function if exists public.home_room_can_edit(uuid);
drop table if exists public.home_room_move_log;
commit;
