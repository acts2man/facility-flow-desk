-- Tables keyed by resident_id (uuid): the row is visible only if the caller is not an overseer, or the resident is in her homes.
do $lock$
declare t text;
begin
  foreach t in array array['medication', 'medication_log'] loop
    execute format('drop policy if exists %I on public.%I', t || '_overseer_home_lock', t);
    execute format('create policy %I on public.%I as restrictive for all to authenticated '
      'using (not (select public.overseer_lock_applies()) or public.overseer_can_access_resident(resident_id::text)) '
      'with check (not (select public.overseer_lock_applies()) or public.overseer_can_access_resident(resident_id::text))',
      t || '_overseer_home_lock', t);
  end loop;
end $lock$;
