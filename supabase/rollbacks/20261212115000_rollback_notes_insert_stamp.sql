-- Rollback of 20261212115000_notes_insert_stamp.sql: removes the two BEFORE INSERT triggers and their three functions.
-- After this, INSERT on resident_note and note_follow_up is open again exactly as it was (policy WITH CHECK true). Existing rows are untouched.
drop trigger if exists trg_resident_note_stamp_insert on public.resident_note;
drop trigger if exists trg_note_follow_up_stamp_insert on public.note_follow_up;
drop function if exists public.resident_note_stamp_insert();
drop function if exists public.note_follow_up_stamp_insert();
drop function if exists public.note_insert_author_role(text);
notify pgrst, 'reload schema';
