-- Maintenance log: payment-proof documents and "Send to accounting to pay".
--
-- 1. facility_document gains the document type 'payment_proof' (Zelle confirmation, check image). Same list as before plus that value.
-- 2. facility_maintenance gains pay_task_id (the one "Pay vendor" task made for that log row; nullable, set only by the function below).
-- 3. maintenance_log_request_payment(log_id): from a log row with an unpaid invoice amount, makes ONE "Pay vendor" task for the accounting
--    task assignee (coverage_lapse_accounting_assignee(), the same person the work-order "Pay vendor" task goes to). Idempotent: a second
--    call returns the same task. Writes no payment, check or billing table. Gate: can_use_facility_ops_records() (the log's own gate).

alter table public.facility_document drop constraint if exists facility_document_document_type_check;
alter table public.facility_document add constraint facility_document_document_type_check
  check (document_type = any (array[
    'lease_agreement', 'lease_amendment', 'insurance_policy', 'certificate_of_insurance',
    'admin_certificate', 'background_clearance', 'lic500', 'business_license',
    'ccld_license', 'fire_clearance', 'inspection_report', 'deficiency_notice',
    'plan_of_correction', 'civil_penalty', 'invoice', 'receipt', 'warranty',
    'service_agreement', 'utility_bill', 'photo', 'correspondence', 'other',
    'meal_plan', 'diet_order', 'staff_association',
    'tax_return', 'tax_payment', 'tax_notice',
    'articles_of_organization', 'statement_of_information', 'ein_letter', 'operating_agreement', 'cdss_application',
    'payment_proof'
  ]::text[]));

alter table public.facility_maintenance add column if not exists pay_task_id uuid;
comment on column public.facility_maintenance.pay_task_id is
  'The "Pay vendor" task made by maintenance_log_request_payment for this row. Only that function sets it.';

create or replace function public.maintenance_log_request_payment(p_log_id uuid)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  m public.facility_maintenance; v_home text; v_who text; v_acct uuid; v_fallback boolean; v_task uuid; v_desc text;
begin
  if not coalesce(public.can_use_facility_ops_records(), false) then
    raise exception 'You do not have access to this.' using errcode = '42501';
  end if;
  select * into m from public.facility_maintenance where id = p_log_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'That maintenance record was not found.'); end if;
  if m.pay_task_id is not null and exists (select 1 from public.task where id = m.pay_task_id) then
    return jsonb_build_object('ok', true, 'task_id', m.pay_task_id, 'already', true);
  end if;
  if coalesce(m.paid, false) then
    return jsonb_build_object('ok', false, 'error', 'This invoice is already marked paid.');
  end if;
  if m.invoice_amount is null or m.invoice_amount <= 0 or m.invoice_amount > 100000 then
    return jsonb_build_object('ok', false, 'error', 'Type the invoice amount first (more than $0, at most $100,000).');
  end if;

  select 'Home ' || coalesce(f.home_number, '?') || ' ' || regexp_replace(coalesce(f.name, ''), '^#\d+\s*', '')
    into v_home from public.facility f where f.id = m.facility_id;
  v_who := coalesce(nullif(btrim(m.vendor_name), ''), (select name from public.vendor where id = m.vendor_id), 'the vendor');
  select a.user_id, a.is_fallback into v_acct, v_fallback from public.coverage_lapse_accounting_assignee() a(user_id, is_fallback) limit 1;

  v_desc := 'Maintenance says ' || v_who || ' is owed $' || to_char(m.invoice_amount, 'FM999,990.00') || ' for ' || coalesce(v_home, 'a home')
    || coalesce(' (' || nullif(btrim(m.item_equipment), '') || ')', '')
    || coalesce(E'\nInvoice number: ' || nullif(btrim(m.invoice_number), ''), '')
    || coalesce(E'\nHow to pay: ' || nullif(btrim(m.payment_method), ''), '')
    || coalesce(E'\nFunding source: ' || nullif(btrim(m.funding_source), ''), '')
    || E'\n\nThe vendor invoice is attached to the maintenance record (Home > Operations > Maintenance, open the row). '
    || 'After paying, tick "Invoice paid" on that row and attach the payment screenshot (Zelle confirmation or check image).';

  insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status,
                           facility_id, source_entity_type, source_entity_id)
  values ('task', 'Pay vendor: ' || v_who || ' $' || to_char(m.invoice_amount, 'FM999,990.00') || ' (' || coalesce(v_home, 'maintenance log') || ')',
          v_desc,
          'The vendor is paid, the maintenance row is marked paid, and the payment proof is attached to it.',
          (now() at time zone 'America/Los_Angeles')::date + 3, v_acct, public.effective_actor_uuid(auth.uid()), 'normal', 'auto', 'pending',
          m.facility_id, 'facility_maintenance', m.id)
  returning id into v_task;
  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_task, 'created', 'pending', public.effective_actor_uuid(auth.uid()),
          'Pay the vendor, from the maintenance log' || case when coalesce(v_fallback, false) then ' (no accounting login found; sent to the owner seat)' else '' end);
  update public.facility_maintenance set pay_task_id = v_task where id = m.id;
  return jsonb_build_object('ok', true, 'task_id', v_task, 'already', false);
end $fn$;
revoke all on function public.maintenance_log_request_payment(uuid) from public, anon;
grant execute on function public.maintenance_log_request_payment(uuid) to authenticated, service_role;
