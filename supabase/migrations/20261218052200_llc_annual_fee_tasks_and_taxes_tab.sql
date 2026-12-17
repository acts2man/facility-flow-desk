-- Annual $800 California LLC fee reminder (one task per active LLC) and the care-home "Taxes" tab (owner request 2026-12-17).
--
-- 1. Yearly task. On the first Monday of January that is a work day and not Jan 1, the accountant (the active
--    accounting_manager) gets ONE task per active LLC: "Pay the annual $800 California LLC fee", due April 1.
--    Every LLC with status 'active' on the run day is included (a sole proprietorship is not an LLC and is left out),
--    so a new LLC is picked up with no edit. If any of that year's fee tasks is still open on April 1 (two weeks before
--    the April 15 state deadline) each active executive_director gets ONE escalation task listing the unpaid LLCs.
--    That escalation task closes by itself once every fee task for the year is closed.
--    Writes task rows (and task_event rows) only. No system_alert, no email of its own (the normal task reminder
--    sweep reminds on the accountant's tasks like any other task). Idempotent: a unique key per LLC per year.
-- 2. Taxes tab. facility_document gains entity_type 'tax' (no owning record needed, like 'general') and three
--    document types (tax_return, tax_payment, tax_notice). Rows and objects of that entity type are readable and
--    writable only by public.can_use_facility_ops_records() (accounting_manager, executive_director, app_manager,
--    office_manager, home_director, compliance_manager); an Administrator Overseer has no access (her existing
--    restrictive policies already refuse the table's non-home rows and her inserts, and this one adds nothing she
--    passes). Restrictive policies, nothing existing is altered. Payment confirmations carry the paying bank's
--    account number, so the storage folder <facility_id>/tax/ gets the same gate.

-- ── 1. facility_document: entity type and document types ─────────────────────────────────────────────────────────
alter table public.facility_document drop constraint if exists facility_document_entity_type_check;
alter table public.facility_document add constraint facility_document_entity_type_check
  check (entity_type = any (array['general', 'insurance_policy', 'lease', 'license', 'utility_account', 'association',
                                  'service_contract', 'maintenance', 'licensing_visit', 'fire_extinguisher', 'tax']));

alter table public.facility_document drop constraint if exists chk_facdoc_entity;
alter table public.facility_document add constraint chk_facdoc_entity
  check (entity_type in ('general', 'tax') or entity_id is not null);

alter table public.facility_document drop constraint if exists facility_document_document_type_check;
alter table public.facility_document add constraint facility_document_document_type_check
  check (document_type = any (array[
    'lease_agreement', 'lease_amendment', 'insurance_policy', 'certificate_of_insurance',
    'admin_certificate', 'background_clearance', 'lic500', 'business_license',
    'ccld_license', 'fire_clearance', 'inspection_report', 'deficiency_notice',
    'plan_of_correction', 'civil_penalty', 'invoice', 'receipt', 'warranty',
    'service_agreement', 'utility_bill', 'photo', 'correspondence', 'other',
    'meal_plan', 'diet_order', 'staff_association',
    'tax_return', 'tax_payment', 'tax_notice'
  ]::text[]));

-- ── 2. who can reach tax documents ───────────────────────────────────────────────────────────────────────────────
drop policy if exists facility_document_tax_access on public.facility_document;
create policy facility_document_tax_access on public.facility_document
  as restrictive
  for all to authenticated
  using (entity_type is distinct from 'tax' or (select public.can_use_facility_ops_records()))
  with check (entity_type is distinct from 'tax' or (select public.can_use_facility_ops_records()));

drop policy if exists facility_documents_tax_access on storage.objects;
create policy facility_documents_tax_access on storage.objects
  as restrictive
  for all to authenticated
  using (
    bucket_id is distinct from 'facility-documents'
    or (storage.foldername(name))[2] is distinct from 'tax'
    or (select public.can_use_facility_ops_records())
  )
  with check (
    bucket_id is distinct from 'facility-documents'
    or (storage.foldername(name))[2] is distinct from 'tax'
    or (select public.can_use_facility_ops_records())
  );

-- ── 3. the yearly task ───────────────────────────────────────────────────────────────────────────────────────────
-- One fee task per LLC per year, one escalation task per executive per year.
create unique index if not exists uq_task_llc_annual_fee_once
  on public.task (source_entity_id)
  where task_type in ('llc_annual_fee', 'llc_annual_fee_escalation');

-- First Monday of January that is a work day and not January 1.
create or replace function public.llc_fee_launch_date(p_year int)
returns date
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  d date := make_date(p_year, 1, 1);
begin
  while extract(isodow from d) <> 1 loop
    d := d + 1;
  end loop;
  while d = make_date(p_year, 1, 1) or not public.is_work_day(d) loop
    d := d + 7;
  end loop;
  return d;
end;
$$;

-- The accountant: oldest active accounting_manager not kept out of task assignment; an executive_director if none.
create or replace function public.llc_fee_accountant()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select up.id
       from public.user_profile up
       join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where fa.assigned_role = 'accounting_manager' and up.is_active
        and not coalesce(up.exclude_from_task_assignment, false)
      order by up.created_at, up.id limit 1),
    (select up.id
       from public.user_profile up
       join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
      where fa.assigned_role = 'executive_director' and up.is_active
        and not coalesce(up.exclude_from_task_assignment, false)
      order by up.created_at, up.id limit 1));
$$;

create or replace function public.generate_llc_annual_fee_tasks(
  p_dry_run boolean default true,
  p_date    date    default null)
returns table (action text, detail text, task_id uuid)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today   date := coalesce(p_date, (now() at time zone 'America/Los_Angeles')::date);
  v_year    int  := extract(year from coalesce(p_date, (now() at time zone 'America/Los_Angeles')::date))::int;
  v_launch  date;
  v_due     date;
  v_by      uuid := public.recurring_task_platform_owner();
  v_acct    uuid := public.llc_fee_accountant();
  l         record;
  x         record;
  v_key     uuid;
  v_task    uuid;
  v_open_n  int;
  v_list    text;
begin
  v_launch := public.llc_fee_launch_date(v_year);
  v_due    := make_date(v_year, 4, 1);

  -- A. Create the year's fee tasks, from the launch Monday until the due date (a missed day is caught up; an LLC
  --    added mid-season gets its task; nothing is made twice).
  if v_today >= v_launch and v_today <= v_due then
    if v_acct is null then
      return query select 'no accountant found: nothing created'::text, null::text, null::uuid;
    else
      for l in
        select c.id, c.llc_id, c.name
          from public.llc c
         where c.status = 'active' and c.name !~* 'sole proprietor'
         order by c.llc_id
      loop
        v_key := md5('llc_annual_fee:' || v_year || ':' || l.id)::uuid;
        if exists (select 1 from public.task t where t.task_type = 'llc_annual_fee' and t.source_entity_id = v_key) then
          return query select 'skipped: already created'::text, l.name, null::uuid;
          continue;
        end if;
        if p_dry_run then
          return query select 'would create'::text, l.name, null::uuid;
          continue;
        end if;
        insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                                 assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                                 last_activity_at)
        values ('Pay the annual $800 California LLC fee - ' || l.name || ' (' || v_year || ')',
                'The State of California charges every LLC an $800 annual fee for tax year ' || v_year
                  || '. It is separate from the income tax and is due April 15, ' || v_year || '. Pay it by April 1 for '
                  || l.name || ' (' || l.llc_id || ') through the Franchise Tax Board Web Pay, then save the payment '
                  || 'confirmation on the Taxes tab of one of this company''s homes (Care Homes > the home > Taxes).',
                'The fee is paid for ' || v_year || ' and the confirmation is saved on the Taxes tab.',
                v_due, 'normal', 'auto', 'llc_annual_fee', v_acct, v_by, null, 'pending',
                'llc_annual_fee', v_key, now())
        on conflict do nothing
        returning id into v_task;
        if v_task is not null then
          insert into public.task_event (task_id, event, to_status, actor_id, detail)
          values (v_task, 'created', 'pending', null, 'Created automatically: yearly LLC fee reminder.');
          return query select 'created'::text, l.name, v_task;
        end if;
      end loop;
    end if;
  end if;

  -- B. Escalate: on and after the due date, one task per executive listing the LLCs still unpaid.
  select count(*)::int,
         string_agg(replace(replace(t.title, 'Pay the annual $800 California LLC fee - ', ''), ' (' || v_year || ')', ''),
                    E'\n' order by t.title)
    into v_open_n, v_list
    from public.task t
   where t.task_type = 'llc_annual_fee' and t.status not in ('approved', 'cancelled')
     and t.due_date = v_due;

  if v_today >= v_due and v_open_n > 0 then
    for x in
      select up.id
        from public.user_profile up
        join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where fa.assigned_role = 'executive_director' and up.is_active
         and not coalesce(up.exclude_from_task_assignment, false)
       group by up.id
    loop
      v_key := md5('llc_annual_fee_escalation:' || v_year || ':' || x.id)::uuid;
      if exists (select 1 from public.task t where t.task_type = 'llc_annual_fee_escalation' and t.source_entity_id = v_key) then
        return query select 'skipped: escalation already created'::text, null::text, null::uuid;
        continue;
      end if;
      if p_dry_run then
        return query select 'would escalate'::text, v_open_n || ' unpaid', null::uuid;
        continue;
      end if;
      insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                               assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                               last_activity_at)
      values ('LLC fee not paid yet: ' || v_open_n || ' ' || case when v_open_n = 1 then 'company' else 'companies' end
                || ' (' || v_year || ')',
              'The annual $800 LLC fee for ' || v_year || ' was due to be paid by April 1 and is still open for:' || E'\n'
                || v_list || E'\n\n' || 'The state deadline is April 15. Please make sure the accountant pays them.',
              'Every company listed has paid its ' || v_year || ' LLC fee.',
              v_today, 'high', 'auto', 'llc_annual_fee_escalation', x.id, v_by, null, 'pending',
              'llc_annual_fee_escalation', v_key, now())
      on conflict do nothing
      returning id into v_task;
      if v_task is not null then
        insert into public.task_event (task_id, event, to_status, actor_id, detail)
        values (v_task, 'created', 'pending', null, 'Created automatically: LLC fee unpaid on the due date.');
        return query select 'escalated'::text, v_open_n || ' unpaid', v_task;
      end if;
    end loop;
    if not p_dry_run then
      begin
        update public.task t set escalated_at = now()
         where t.task_type = 'llc_annual_fee' and t.status not in ('approved', 'cancelled')
           and t.due_date = v_due and t.escalated_at is null;
      exception when others then
        raise warning 'llc fee escalated_at stamp skipped: %', sqlerrm;
      end;
    end if;
  end if;

  -- C. Close an escalation task by itself once nothing is unpaid for that year.
  if not p_dry_run and v_open_n = 0 then
    update public.task t
       set status = 'cancelled', review_note = 'Closed automatically: every LLC fee for ' || v_year || ' is paid.',
           closed_at = now()
     where t.task_type = 'llc_annual_fee_escalation' and t.status not in ('approved', 'cancelled')
       and t.due_date >= v_due and t.due_date < make_date(v_year + 1, 1, 1);
  end if;
end;
$$;

revoke all on function public.llc_fee_launch_date(int) from public, anon, authenticated;
revoke all on function public.llc_fee_accountant() from public, anon, authenticated;
revoke all on function public.generate_llc_annual_fee_tasks(boolean, date) from public, anon, authenticated;

-- Daily at 14:12 UTC Mon-Fri (6:12 AM PST / 7:12 AM PDT). Active: it creates nothing outside Jan to Apr 1 and the
-- escalation step only acts on or after April 1. Left alone when the job already exists.
do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed here - llc-annual-fee-tasks-daily not scheduled';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'llc-annual-fee-tasks-daily') then
    return;
  end if;
  perform cron.schedule('llc-annual-fee-tasks-daily', '12 14 * * 1-5',
                        'select count(*) from public.generate_llc_annual_fee_tasks(false);');
end $$;
