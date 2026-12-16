-- Resident notes: who may delete / restore OTHER people's notes, and no direct DELETE.
--
-- Owner decision (2026-12-11, restating 2026-10-20):
--   * Only App Manager and Executive Director (and the platform `admin` role, which on live is
--     the same four logins) may delete or restore someone else's note.
--   * Accounting Manager may NOT.
--   * Anyone may delete their OWN note within 1 hour of writing it (unchanged).
--   * Nobody gets a permanent delete. Soft delete (deleted_at) and note_restore stay.
--
-- 1) note_soft_delete / note_restore: 'accounting_manager' leaves the override list.
--    The bodies are live's, byte for byte, with that one word removed. Both stay SECURITY INVOKER
--    (as live), so they write as the caller; the UPDATEs below still pass the UPDATE policies kept in (2).
--    note_edit is NOT touched: the owner decision covers delete and restore only.
--
-- 2) resident_note, care_note, note_follow_up each carried ONE policy, authenticated_all (FOR ALL,
--    USING true / WITH CHECK true), so any signed-in login could DELETE rows directly and skip every
--    rule above. It is replaced by separate SELECT / INSERT / UPDATE policies with the SAME
--    predicates (true for authenticated) and NO DELETE policy: a direct DELETE by a signed-in login
--    now matches zero rows. The two restrictive overseer policies on resident_note are not touched.
--    No code path deletes from these tables as a signed-in login except PurgeTestResident.jsx, which
--    no longer needs to (deleting the resident cascades to the notes, follow-ups and care notes via
--    ON DELETE CASCADE, which runs as the table owner and is not subject to these policies).
--    service_role keeps BYPASSRLS; no function in the database deletes from these tables.

create or replace function public.note_soft_delete(p_note_id uuid)
returns jsonb language plpgsql as $function$
declare n resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_ok boolean := false;
begin
  select * into n from resident_note where id = p_note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  select role into v_role from user_profile where id = v_uid;
  if n.author_user_id = v_uid and now() - n.created_at <= interval '1 hour' then v_ok := true; end if;
  if v_role in ('app_manager','executive_director','admin') then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;
  update resident_note set deleted_at = now(), updated_at = now() where id = p_note_id;
  update note_follow_up set status = 'cancelled', cancelled_reason = 'note_deleted', updated_at = now()
    where note_id = p_note_id and status = 'open';
  return jsonb_build_object('success', true);
end; $function$;

create or replace function public.note_restore(p_note_id uuid)
returns jsonb language plpgsql as $function$
declare n resident_note%rowtype; v_uid uuid := auth.uid(); v_role text; v_ok boolean := false;
begin
  select * into n from resident_note where id = p_note_id;
  if n.id is null then return jsonb_build_object('error','note_not_found'); end if;
  if n.deleted_at is null then return jsonb_build_object('success', true, 'already_active', true); end if;
  select role into v_role from user_profile where id = v_uid;
  if n.author_user_id = v_uid then v_ok := true; end if;
  if v_role in ('app_manager','executive_director','admin') then v_ok := true; end if;
  if not v_ok then return jsonb_build_object('error','not_authorized'); end if;
  update resident_note set deleted_at = null, updated_at = now() where id = p_note_id;
  update note_follow_up set status = 'open', cancelled_reason = null, updated_at = now()
    where note_id = p_note_id and status = 'cancelled' and cancelled_reason = 'note_deleted';
  return jsonb_build_object('success', true);
end; $function$;

-- resident_note
drop policy if exists authenticated_all on public.resident_note;
drop policy if exists resident_note_select_authenticated on public.resident_note;
drop policy if exists resident_note_insert_authenticated on public.resident_note;
drop policy if exists resident_note_update_authenticated on public.resident_note;
create policy resident_note_select_authenticated on public.resident_note
  for select to authenticated using (true);
create policy resident_note_insert_authenticated on public.resident_note
  for insert to authenticated with check (true);
create policy resident_note_update_authenticated on public.resident_note
  for update to authenticated using (true) with check (true);

-- care_note
drop policy if exists authenticated_all on public.care_note;
drop policy if exists care_note_select_authenticated on public.care_note;
drop policy if exists care_note_insert_authenticated on public.care_note;
drop policy if exists care_note_update_authenticated on public.care_note;
create policy care_note_select_authenticated on public.care_note
  for select to authenticated using (true);
create policy care_note_insert_authenticated on public.care_note
  for insert to authenticated with check (true);
create policy care_note_update_authenticated on public.care_note
  for update to authenticated using (true) with check (true);

-- note_follow_up
drop policy if exists authenticated_all on public.note_follow_up;
drop policy if exists note_follow_up_select_authenticated on public.note_follow_up;
drop policy if exists note_follow_up_insert_authenticated on public.note_follow_up;
drop policy if exists note_follow_up_update_authenticated on public.note_follow_up;
create policy note_follow_up_select_authenticated on public.note_follow_up
  for select to authenticated using (true);
create policy note_follow_up_insert_authenticated on public.note_follow_up
  for insert to authenticated with check (true);
create policy note_follow_up_update_authenticated on public.note_follow_up
  for update to authenticated using (true) with check (true);

notify pgrst, 'reload schema';
