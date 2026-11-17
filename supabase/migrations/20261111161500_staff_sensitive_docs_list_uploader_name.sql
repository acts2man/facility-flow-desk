-- Staff W-9 / ACH Info locked files: show who added a file by NAME, not login email.
-- The list now also returns 'uploaded_by_name' (profile display name, else first +
-- last name, else NULL). The email stays in the result as the page's fallback.
-- Same signature, so existing grants stay; no table or data changes.
create or replace function public.staff_sensitive_docs_list(p_staff_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not _can_access_sensitive_docs() then
    return jsonb_build_object('error', 'not_authorized');
  end if;
  return jsonb_build_object(
    'success', true,
    'docs', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', d.id,
               'doc_type', d.doc_type,
               'created_at', d.created_at,
               'uploaded_by_email', d.uploaded_by_email,
               'uploaded_by_name', coalesce(
                  nullif(btrim(p.display_name), ''),
                  nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), '')))
             order by d.created_at desc)
        from staff_sensitive_document d
        left join user_profile p on p.id = d.uploaded_by
       where d.staff_id = p_staff_id), '[]'::jsonb));
end;
$$;

revoke all on function public.staff_sensitive_docs_list(uuid) from public, anon;
grant execute on function public.staff_sensitive_docs_list(uuid) to authenticated;

notify pgrst, 'reload schema';
