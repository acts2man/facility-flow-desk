-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function _has_functional_role(p_roles text[])
returns boolean language sql stable security definer as $$
  select exists (
    select 1
      from user_profile up
      join functional_assignment fa on fa.user_email = up.email
     where up.id = auth.uid()
       and (
         normalize_role(fa.assigned_role) = any(p_roles)
         or exists (
           select 1
             from jsonb_array_elements_text(coalesce(fa.additional_roles,'[]'::jsonb)) ar
            where normalize_role(ar) = any(p_roles)
         )
       )
  );
$$;

drop policy if exists collections_cadence_read on collections_cadence;
create policy collections_cadence_read on collections_cadence for select to authenticated
  using (has_finance_access() or _has_functional_role(
         array['executive_director','app_manager','accounting_manager']));

drop policy if exists collections_cadence_write on collections_cadence;
create policy collections_cadence_write on collections_cadence for update to authenticated
  using      (_has_functional_role(array['executive_director','app_manager']))
  with check (_has_functional_role(array['executive_director','app_manager']));

drop policy if exists collections_cadence_history_read on collections_cadence_history;
create policy collections_cadence_history_read on collections_cadence_history for select to authenticated
  using (has_finance_access() or _has_functional_role(
         array['executive_director','app_manager','accounting_manager']));

drop policy if exists cwi_read on collections_worklist_item;
create policy cwi_read on collections_worklist_item for select to authenticated
  using (has_finance_access() or _has_functional_role(
         array['executive_director','app_manager','accounting_manager']));

drop policy if exists cwi_write on collections_worklist_item;
create policy cwi_write on collections_worklist_item for update to authenticated
  using (has_finance_access() or _has_functional_role(
         array['executive_director','app_manager','accounting_manager']))
  with check (true);
