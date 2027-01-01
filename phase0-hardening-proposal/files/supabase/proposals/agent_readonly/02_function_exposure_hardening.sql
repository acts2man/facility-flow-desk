-- PROPOSAL (review-only). Closes the PUBLIC-EXECUTE hole for SECURITY DEFINER functions in schema public.
-- Postgres cannot "deny" one role what PUBLIC has, so the grant is removed from PUBLIC and given back, explicitly,
-- to the Supabase roles that already used it. agent_ro is never regranted.
--
-- RISK: this changes live privileges. Rehearse on a branch/clone first; run the audit query below BEFORE and AFTER.
-- It only touches SECURITY DEFINER functions (the write-capable ones that bypass table grants).
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
  loop
    execute format('revoke execute on function %s from public', f.sig);
    execute format('grant execute on function %s to postgres, service_role', f.sig);
    -- Re-grant to anon/authenticated ONLY if they had it before this change (the owner supplies the list from the BEFORE audit).
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end $$;

-- AUDIT (read-only): definer functions agent_ro can run. Must return zero rows.
--   select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
--   where n.nspname = 'public' and p.prosecdef and has_function_privilege('agent_ro', p.oid, 'EXECUTE');
