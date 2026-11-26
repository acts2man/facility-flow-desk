-- Batch D: close row security on public.llc_sender (13 rows live 2026-11-25).
-- Proof (rolled back): supabase/tests/rls_batch_d/01_rollback_test.sql
-- One-step undo (outside this folder so a merge never applies it): supabase/rollbacks/20261125225600_rollback_rls_close_batch_d_llc_sender.sql
--
-- llc_sender holds each company's email sender identity and portal look (from_address, display_name, reply_to, brand colours,
-- doc_noun, email_copy). It had row security OFF, so any signed-in login could change a company's sender address or email wording
-- or delete the rows. Nothing in src/ ever writes it (checked: no create/update/delete call site); it is changed by migration or SQL.
-- Edge functions (timesheet portal, reminders, recaps, PDF render, inbound mail) use the service role and are unaffected.
--
-- WHO CAN DO WHAT AFTER
--   read   any signed-in login (OPEN ON PURPOSE: scheduling, timesheets and the inbox composer read the sender identity for every
--          staff seat; the table holds no secret, only public-facing sender names, addresses and branding)
--   write  nobody through the app (no insert/update/delete policy). postgres / service_role / migrations still can.
--   signed-out (anon) and TRUNCATE / REFERENCES / TRIGGER: removed.
alter table public.llc_sender enable row level security;
create policy llc_sender_select_signed_in on public.llc_sender for select to authenticated using (true);
revoke all on public.llc_sender from public, anon;
revoke insert, update, delete, truncate, references, trigger on public.llc_sender from authenticated;
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.llc_sender'::regclass) then raise exception 'RLS not on'; end if;
  if (select count(*) from pg_policy where polrelid = 'public.llc_sender'::regclass) <> 1 then raise exception 'expected 1 policy'; end if;
  if exists (select 1 from information_schema.role_table_grants where table_schema='public' and table_name='llc_sender'
              and ((grantee in ('anon','PUBLIC')) or (grantee='authenticated' and privilege_type <> 'SELECT'))) then
    raise exception 'unexpected grant left on llc_sender';
  end if;
end $$;
