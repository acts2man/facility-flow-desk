-- Rollback for the people-lane batch 1 migration (six resident-profile tables). NOT in supabase/migrations on purpose.
-- Reopens the six tables to every signed-in login (state measured on live 2026-11-26). `anon` held nothing on them then, so it is not regranted.
-- Also gives the three compliance-alert functions back the execute right they had (PUBLIC, anon, authenticated; live ACL 2026-11-27).
do $rb$
declare t text; p record;
begin
  foreach t in array array['resident_stay','resident_income_pathway','resident_income_step','lic602_record','lic603_record','lic625_record'] loop
    for p in select policyname from pg_policies where schemaname='public' and tablename=t loop
      execute format('drop policy if exists %I on public.%I', p.policyname, t);
    end loop;
    execute format('create policy %I on public.%I for all to authenticated using (true) with check (true)',
                   case when t like 'lic%' then t || '_authenticated_all' else 'authenticated_all' end, t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end
$rb$;

grant execute on function public.sync_compliance_system_alerts(), public.generate_compliance_alerts(), public.refresh_compliance_alerts()
  to public, anon, authenticated;
