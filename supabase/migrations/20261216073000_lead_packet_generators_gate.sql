-- Lead admission packet from Document Generators (owner, 2026-12-15): the Accounting Manager and the Home Director
-- may generate a lead's admission packet too, by ROLE, not only the pipeline seats. (Today's two logins in those roles
-- already pass can_access_pipeline() through an additional role / a Placement tab grant; this makes it hold for a new
-- hire in either role.)
--
--   1. public.can_generate_lead_packet(): can_access_pipeline() OR an active login whose PRIMARY functional role is
--      accounting_manager or home_director. Read by generate-admission-document (lead mode) with the caller's own token.
--   2. lead_document: one more SELECT policy so those seats see the generated packet forms ONLY (the five packet
--      document types). Every other lead document (referral, Wrap, assessments) stays pipeline-only.
--
-- No table, column or existing policy is changed. Administrator Overseers are not added (their portal is out of scope).

create or replace function public.can_generate_lead_packet()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select public.can_access_pipeline()
      or exists (
           select 1
             from public.user_profile up
             join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
            where up.id = auth.uid()
              and up.is_active
              and public.normalize_role(fa.assigned_role) in ('accounting_manager', 'home_director')
         );
$fn$;

revoke all on function public.can_generate_lead_packet() from public, anon;
grant execute on function public.can_generate_lead_packet() to authenticated, service_role;

create policy lead_document_select_packet_generators
  on public.lead_document
  for select
  to authenticated
  using (
    document_type in ('lic_604a', 'admission_agreement_addendum', 'optional_fees_and_services',
                      'rate_change_addendum', 'house_rules')
    and (select public.can_generate_lead_packet())
  );

notify pgrst, 'reload schema';
