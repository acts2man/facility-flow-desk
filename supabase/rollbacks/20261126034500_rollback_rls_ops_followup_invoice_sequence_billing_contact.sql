-- ONE-STEP UNDO for supabase/migrations/20261126034500_rls_ops_followup_invoice_sequence_billing_contact.sql.
-- NOT in supabase/migrations on purpose, so a merge can never apply it. Run by hand only, in one transaction, and only on the
-- owner's say-so. It puts the four finance-seat policies and the table privileges back on invoice_sequence (as after #1199 and the
-- people-lane PR), restores billing_contact's open policy, and drops the new gate function. No row is touched.

begin;

drop policy if exists billing_contact_select_reader on public.billing_contact;
drop policy if exists billing_contact_insert_finance_seat on public.billing_contact;
drop policy if exists billing_contact_update_finance_seat on public.billing_contact;
drop policy if exists billing_contact_delete_finance_seat on public.billing_contact;
create policy authenticated_all on public.billing_contact for all to authenticated using (true) with check (true);

grant select, insert, update, delete on table public.invoice_sequence to authenticated;
create policy invoice_sequence_select_finance_seat on public.invoice_sequence for select to authenticated using ((select public.can_use_billing_money_tables()));
create policy invoice_sequence_insert_finance_seat on public.invoice_sequence for insert to authenticated with check ((select public.can_use_billing_money_tables()));
create policy invoice_sequence_update_finance_seat on public.invoice_sequence for update to authenticated using ((select public.can_use_billing_money_tables())) with check ((select public.can_use_billing_money_tables()));
create policy invoice_sequence_delete_finance_seat on public.invoice_sequence for delete to authenticated using ((select public.can_use_billing_money_tables()));

drop function if exists public.can_read_billing_contacts();

do $check$
begin
  if not exists (select 1 from pg_policy where polrelid = 'public.billing_contact'::regclass and polname = 'authenticated_all') then
    raise exception 'rollback self-check: authenticated_all is not back on billing_contact';
  end if;
  if (select count(*) from pg_policy where polrelid = 'public.invoice_sequence'::regclass) <> 4 then
    raise exception 'rollback self-check: the four invoice_sequence policies are not back';
  end if;
end
$check$;

commit;
