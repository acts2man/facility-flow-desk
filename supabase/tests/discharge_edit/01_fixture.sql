-- Fixture for scripts/verify-discharge-edit-sql.sh — a throwaway cluster only.
-- Table shapes are the columns production has that these functions read or
-- write (checked 2026-10-29). The live functions this PR leaves alone
-- (stop_bed_lease_payouts, trg_resident_discharge_stop_bed_lease_payouts and
-- the CURRENT create_discharge_billing_review_task / discharge_resident) are
-- pasted below from their committed copies, which match production's md5.
-- generate_discharge_final_invoice is a stub that logs each call, so the proof
-- can show the edit path never invoices.
\set ON_ERROR_STOP on

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;

create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create or replace function auth.jwt() returns jsonb language sql stable as
  $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
grant usage on schema auth to anon, authenticated;
grant execute on all functions in schema auth to anon, authenticated;

create table public.user_profile (
  id uuid primary key, email text, first_name text, last_name text, display_name text,
  is_active boolean default true, created_at timestamptz default now());
create table public.functional_assignment (user_email text, assigned_role text);
create table public.app_config (key text primary key, value text);
create table public.facility (id uuid primary key, name text, llc_id text);
create table public.bed (id uuid primary key, status text, updated_at timestamptz);

-- resident WITHOUT the discharge / do-not-readmit columns: the migration's
-- ADD COLUMN IF NOT EXISTS has to supply them (the preview-branch case).
create table public.resident (
  id uuid primary key, first_name text, last_name text, status text,
  llc_id text, assigned_facility_id uuid, assigned_bed_id uuid, assigned_room_id uuid,
  placement_type text, move_in_date date, is_soft_deleted boolean default false,
  updated_at timestamptz default now());

create table public.resident_stay (
  id uuid primary key default gen_random_uuid(), resident_id uuid not null references public.resident(id),
  stay_number int not null default 1, move_in_date date, move_in_time time, discharge_date date,
  discharge_reason text, facility_id uuid, llc_id text, placement_type text,
  is_current boolean not null default true, created_by uuid,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), notes text,
  constraint chk_current_not_discharged check (not (is_current and discharge_date is not null)));
create unique index uq_resident_stay_current on public.resident_stay (resident_id) where is_current;

create table public.assignment (
  id uuid primary key default gen_random_uuid(), resident_id uuid, bed_id uuid,
  start_date date, end_date date, status text, updated_at timestamptz);
create table public.payer_alias (
  id uuid primary key, canonical text, billing_period_direction text, prepaid boolean,
  billing_type text, manual_only boolean);
create table public.billing_profile (
  id uuid primary key, resident_id uuid, payer_alias_id uuid, payer_name text,
  rate_amount numeric, rate_type text, status text, billing_active boolean,
  start_date date, end_date date);
create table public.accounting_invoice (
  id uuid primary key default gen_random_uuid(), resident_id uuid, billing_profile_id uuid,
  payer_alias_id uuid, number text, period_start date, period_end date, total numeric,
  balance numeric, status text, is_soft_deleted boolean default false, notes text,
  created_at timestamptz default now());
create table public.pni_transaction (resident_id uuid, txn_type text, amount numeric,
  deleted_at timestamptz, voided_at timestamptz);
create table public.resident_hold_event (
  id uuid primary key default gen_random_uuid(), resident_id uuid, status text,
  hold_start timestamptz, hold_end timestamptz, return_notes text, updated_at timestamptz);
create table public.system_alert (
  id uuid primary key default gen_random_uuid(), alert_type text, alert_domain text, severity text,
  assigned_role text, notify_roles text[], assigned_to_user_id text, resident_id uuid, facility_id uuid,
  llc_id text, triggered_at timestamptz, triggered_by_action text, escalation_status text,
  context_key text, title text, description text, action_url text, source_entity_type text,
  source_entity_id text, resolved_at timestamptz, resolved_by text, resolved_notes text,
  created_at timestamptz default now(), updated_at timestamptz, task_id uuid, promotable boolean);
create table public.task (
  id uuid primary key default gen_random_uuid(), task_type text, source text,
  source_entity_type text, source_entity_id uuid, resident_id uuid, facility_id uuid,
  client_name text, department text, title text, description text, acceptance_criteria text,
  due_date date, status text, priority text, assigned_to uuid, assigned_by uuid,
  closed_at timestamptz, created_at timestamptz default now(), updated_at timestamptz,
  last_activity_at timestamptz);
create unique index uq_task_discharge_billing_review on public.task (source_entity_id)
  where task_type = 'discharge_billing_review';
create table public.task_event (
  id uuid primary key default gen_random_uuid(), task_id uuid not null references public.task(id),
  event text not null, from_status text, to_status text, actor_id uuid, detail text,
  created_at timestamptz default now());
create table public.resident_note (
  id uuid primary key default gen_random_uuid(), resident_id uuid references public.resident(id),
  llc_id text, note_type text not null, body text, author_user_id uuid references public.user_profile(id),
  author_role text, pinned boolean default false, created_at timestamptz default now());
create table public.bed_lease_payout_rate (
  id uuid primary key default gen_random_uuid(), resident_id uuid, facility_id uuid,
  monthly_payout numeric, effective_start date, effective_end date, status text,
  updated_at timestamptz, updated_by uuid);
create table public.bed_lease_payout_obligation (
  id uuid primary key default gen_random_uuid(), resident_id uuid, service_month date,
  amount_owed numeric, status text, notes text, updated_at timestamptz, updated_by uuid);

-- Logs every final-invoice call; the edit path must add none.
create table public.final_invoice_call (id serial, profile_id uuid, period_start date, period_end date);
create or replace function public.generate_discharge_final_invoice(
  p_profile_id uuid, p_period_start date, p_period_end date,
  p_discharge_status text default 'discharged', p_run_date date default null, p_discharge_date date default null)
returns jsonb language plpgsql as $$
begin
  insert into public.final_invoice_call (profile_id, period_start, period_end)
  values (p_profile_id, p_period_start, p_period_end);
  insert into public.accounting_invoice (resident_id, billing_profile_id, payer_alias_id, number, period_start, period_end,
                                         total, balance, status, notes)
  select bp.resident_id, bp.id, bp.payer_alias_id, 'FINAL-' || p_period_end, p_period_start, p_period_end, 100, 100, 'open',
         'Final invoice — test'
    from public.billing_profile bp where bp.id = p_profile_id;
  return jsonb_build_object('created', true);
end $$;

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage on all sequences in schema public to authenticated;

-- ── stop_bed_lease_payouts (20261001190716) ──
CREATE OR REPLACE FUNCTION public.stop_bed_lease_payouts(p_resident_id uuid, p_move_out_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_rate record; v_month date; v_dim int; v_days int; v_amt numeric; v_deleted int := 0; v_prorated int := 0;
  v_actor uuid := auth.uid();
BEGIN
  IF p_move_out_date IS NULL THEN RAISE EXCEPTION 'Move-out date is required'; END IF;

  SELECT * INTO v_rate FROM bed_lease_payout_rate
  WHERE resident_id=p_resident_id AND effective_end IS NULL AND status='active' LIMIT 1;
  IF v_rate.id IS NULL THEN RAISE EXCEPTION 'No active payout rate to stop for this resident'; END IF;
  IF p_move_out_date < v_rate.effective_start THEN
    RAISE EXCEPTION 'Move-out date % is before the rate start %', p_move_out_date, v_rate.effective_start; END IF;

  -- cap the active rate (move-out day inclusive → exclusive end = move_out + 1)
  UPDATE bed_lease_payout_rate SET effective_end = p_move_out_date + 1, status='ended', updated_at=now(), updated_by=v_actor
  WHERE id = v_rate.id;

  -- delete unpaid obligations for months entirely after the move-out month
  DELETE FROM bed_lease_payout_obligation
  WHERE resident_id=p_resident_id AND status<>'paid' AND service_month > date_trunc('month', p_move_out_date)::date;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  -- prorate the move-out month obligation (if unpaid) to days occupied
  v_month := date_trunc('month', p_move_out_date)::date;
  v_dim := EXTRACT(day FROM (v_month + interval '1 month - 1 day'))::int;
  v_days := (p_move_out_date + 1) - GREATEST(v_rate.effective_start, v_month);
  IF v_days > v_dim THEN v_days := v_dim; END IF;
  IF v_days < 0 THEN v_days := 0; END IF;
  v_amt := round(v_rate.monthly_payout * v_days / v_dim, 2);
  UPDATE bed_lease_payout_obligation
  SET amount_owed = v_amt, notes = COALESCE(notes,'')||' [prorated to move-out '||p_move_out_date||']', updated_at=now(), updated_by=v_actor
  WHERE resident_id=p_resident_id AND service_month=v_month AND status<>'paid';
  GET DIAGNOSTICS v_prorated = ROW_COUNT;

  RETURN jsonb_build_object('rate_ended_after', p_move_out_date, 'future_obligations_deleted', v_deleted,
    'move_out_month_prorated_rows', v_prorated, 'move_out_month_amount', v_amt,
    'note', 'Payout side only — resident status unchanged (MC discharge invoice is Alerts lane)');
END; $function$;
-- ── trg_resident_discharge_stop_bed_lease_payouts (20261006165830) ──
create or replace function public.trg_resident_discharge_stop_bed_lease_payouts()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_rate   record;
  v_res    text;
  v_home   text;
  v_result jsonb;
  v_paid   int;
  v_month  date;
  v_today  date := (now() at time zone 'America/Los_Angeles')::date;
  v_exec   uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';
begin
  select * into v_rate from bed_lease_payout_rate
  where resident_id = NEW.id and effective_end is null and status = 'active'
  order by effective_start desc limit 1;
  if v_rate.id is null then return NEW; end if;

  v_res := coalesce(nullif(trim(coalesce(NEW.first_name,'')||' '||coalesce(NEW.last_name,'')),''), 'resident');
  select name into v_home from facility where id = v_rate.facility_id;

  if NEW.discharge_date is null then
    insert into task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
      resident_id, facility_id, source, source_entity_type, source_entity_id, created_at, updated_at, last_activity_at)
    values ('ACTION NEEDED: stop bed-lease payouts — '||v_res||' '||NEW.status||', no discharge date',
      v_res||' was set to '||NEW.status||' but has no discharge date, so bed-lease payouts to '||coalesce(v_home,'the home')
        ||' were NOT stopped automatically. Enter the real discharge date on the resident, then Bed Lease → '
        ||coalesce(v_home,'home')||' → Stop Payouts with that date.',
      'Payouts stopped at the real discharge date; nothing queued after it.',
      v_today, 'pending', 'high', v_exec, NEW.id, v_rate.facility_id, 'auto', 'resident', NEW.id, now(), now(), now());
    return NEW;
  end if;

  begin
    v_result := stop_bed_lease_payouts(NEW.id, NEW.discharge_date);
  exception when others then
    insert into task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
      resident_id, facility_id, source, source_entity_type, source_entity_id, created_at, updated_at, last_activity_at)
    values ('ACTION NEEDED: stop bed-lease payouts — '||v_res||' '||NEW.status,
      v_res||' was set to '||NEW.status||' effective '||to_char(NEW.discharge_date,'MM/DD/YYYY')
        ||'. Automatic Stop Payouts failed ('||SQLERRM||'). Open Bed Lease → '||coalesce(v_home,'home')
        ||' → Stop Payouts, move-out '||to_char(NEW.discharge_date,'MM/DD/YYYY')||'.',
      'Payouts stopped at the discharge date; nothing queued after it.',
      v_today, 'pending', 'high', v_exec, NEW.id, v_rate.facility_id, 'auto', 'resident', NEW.id, now(), now(), now());
    return NEW;
  end;

  v_month := date_trunc('month', NEW.discharge_date)::date;
  select count(*) into v_paid from bed_lease_payout_obligation
  where resident_id = NEW.id and status = 'paid'
    and ( service_month > v_month
       or (service_month = v_month
           and NEW.discharge_date < (v_month + interval '1 month - 1 day')::date) );

  insert into task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
    resident_id, facility_id, source, source_entity_type, source_entity_id, created_at, updated_at, last_activity_at)
  values ('Bed-lease payouts stopped: '||v_res||' '||NEW.status,
    v_res||' was set to '||NEW.status||' effective '||to_char(NEW.discharge_date,'MM/DD/YYYY')
      ||'. Payouts to '||coalesce(v_home,'the home')||' stopped automatically after '||to_char(NEW.discharge_date,'MM/DD/YYYY')
      ||' ('||coalesce(v_result->>'future_obligations_deleted','0')||' future month(s) removed'
      ||case when coalesce((v_result->>'move_out_month_prorated_rows')::int,0) > 0
             then '; '||to_char(NEW.discharge_date,'Mon YYYY')||' prorated to $'||(v_result->>'move_out_month_amount')
             else '' end
      ||').'
      ||case when v_paid > 0 then ' WARNING: '||v_paid||' month(s) from '||to_char(NEW.discharge_date,'Mon YYYY')
           ||' on are already recorded as paid — the discharge month should be prorated. Check for overpayment.' else '' end,
    'Confirm the discharge date and that no overpayment went to the home.',
    v_today, 'pending', case when v_paid > 0 then 'high' else 'normal' end, v_exec,
    NEW.id, v_rate.facility_id, 'auto', 'resident', NEW.id, now(), now(), now());
  return NEW;
end;
$function$;
create trigger trg_resident_discharge_stop_bed_lease_payouts after update on public.resident for each row
  when (old.status is distinct from new.status and new.status = any (array['discharged','deceased'])
        and coalesce(old.status,'') <> all (array['discharged','deceased']))
  execute function public.trg_resident_discharge_stop_bed_lease_payouts();

-- ── create_discharge_billing_review_task (20260910150000, pre-refactor) ──
create or replace function public.create_discharge_billing_review_task()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_today          date := (now() at time zone 'America/Los_Angeles')::date;
  v_discharge_date date;
  v_period         text;
  v_resident_name  text;
  v_facility_name  text;
  v_cfg_email      text;
  v_assignee       uuid;
  v_email          text;
  v_fallback       boolean := false;
  v_priority       text := 'normal';
  v_due            date;
  v_task           uuid;
  v_title          text;
  v_desc           text;
  v_ac             text;
  v_lines          text := '';
  v_final_line     text := '';
  v_pni            numeric := 0;
  v_active_prof    integer := 0;
  v_open_count     integer := 0;
  r                record;
  v_period_days    integer;
  v_billable_days  integer;
  v_corrected      numeric;
begin
  -- Escape hatch for bulk imports / migrations.
  if lower(coalesce(current_setting('app.suppress_discharge_task', true), '')) in ('on','1','true','yes') then
    return null;
  end if;

  -- Prefer the trustworthy field (resident.discharge_date); today only as a last resort.
  v_discharge_date := coalesce(new.discharge_date, v_today);
  v_period         := to_char(v_discharge_date, 'YYYY-MM-DD');
  v_resident_name  := trim(coalesce(new.first_name,'') || ' ' || coalesce(new.last_name,''));

  select f.name into v_facility_name from public.facility f where f.id = new.assigned_facility_id;

  -- ── Assignee: configured accounting seat, else the platform owner + warning ──
  select c.value into v_cfg_email from public.app_config c
   where c.key = 'task_department_default_accounting';
  if nullif(trim(coalesce(v_cfg_email,'')),'') is not null then
    select up.id, up.email into v_assignee, v_email
      from public.user_profile up
     where lower(up.email) = lower(trim(v_cfg_email))
       and coalesce(up.is_active, false)
     limit 1;
  end if;
  if v_assignee is null then
    v_fallback := true;
    select up.id, up.email into v_assignee, v_email
      from public.functional_assignment fa
      join public.user_profile up on lower(up.email) = lower(fa.user_email)
     where lower(fa.assigned_role) = 'app_manager'
       and coalesce(up.is_active, false)
     order by up.created_at, lower(up.email)
     limit 1;
  end if;

  -- ── Open / overdue invoices, with the rule that applies to each ─────────────
  for r in
    select i.number, i.period_start, i.period_end, i.total, i.balance,
           coalesce(pa.canonical, '(unknown alias)') as alias,
           pa.billing_period_direction as direction,
           coalesce(pa.prepaid,false) as prepaid, pa.billing_type
      from public.accounting_invoice i
      left join public.payer_alias pa on pa.id = i.payer_alias_id
     where i.resident_id = new.id
       and i.status in ('open','overdue')
       and coalesce(i.is_soft_deleted,false) = false
       and coalesce(i.balance,0) > 0
     order by i.period_start
  loop
    v_open_count := v_open_count + 1;
    if r.direction = 'reverse' then
      if r.period_start > v_discharge_date then
        -- Whole period is beyond discharge — arrears should not have billed it.
        v_priority := 'high';
        v_lines := v_lines
          || format(E'  • %s — %s to %s — $%s (bal $%s) — %s [REVERSE/arrears]\n',
                    r.number, r.period_start, r.period_end,
                    to_char(r.total,'FM999999990.00'), to_char(r.balance,'FM999999990.00'), r.alias)
          || format(E'      → WRONG: entire period is after the discharge date (%s). Corrected amount should be $0.00 — confirm and prorate/credit.\n',
                    v_discharge_date);
      elsif r.period_end > v_discharge_date then
        -- Period spans discharge — should be clipped to the discharge date.
        v_priority := 'high';
        v_period_days   := (r.period_end - r.period_start) + 1;
        v_billable_days := (v_discharge_date - r.period_start) + 1;
        v_corrected     := round(r.total * v_billable_days::numeric / nullif(v_period_days,0), 2);
        v_lines := v_lines
          || format(E'  • %s — %s to %s — $%s (bal $%s) — %s [REVERSE/arrears]\n',
                    r.number, r.period_start, r.period_end,
                    to_char(r.total,'FM999999990.00'), to_char(r.balance,'FM999999990.00'), r.alias)
          || format(E'      → SHOULD BE PRORATED to the discharge date (%s): %s of %s days billable. Corrected amount ≈ $%s (was $%s).\n',
                    v_discharge_date, v_billable_days, v_period_days,
                    to_char(v_corrected,'FM999999990.00'), to_char(r.total,'FM999999990.00'));
      else
        -- Arrears within the stay — correct.
        v_lines := v_lines
          || format(E'  • %s — %s to %s — $%s (bal $%s) — %s [REVERSE/arrears, within stay — OK]\n',
                    r.number, r.period_start, r.period_end,
                    to_char(r.total,'FM999999990.00'), to_char(r.balance,'FM999999990.00'), r.alias);
      end if;
    elsif r.direction = 'forward' then
      v_lines := v_lines
        || format(E'  • %s — %s to %s — $%s (bal $%s) — %s [FORWARD/prepaid — STANDS under no-refund policy unless a refund is requested]\n',
                  r.number, r.period_start, r.period_end,
                  to_char(r.total,'FM999999990.00'), to_char(r.balance,'FM999999990.00'), r.alias);
    else
      v_lines := v_lines
        || format(E'  • %s — %s to %s — $%s (bal $%s) — %s [alias/direction unknown — review manually]\n',
                  r.number, r.period_start, r.period_end,
                  to_char(r.total,'FM999999990.00'), to_char(r.balance,'FM999999990.00'), r.alias);
    end if;
  end loop;

  if v_open_count = 0 then
    v_lines := E'  • (none)\n';
  end if;

  -- ── The final invoice discharge generated, if any ───────────────────────────
  select format(E'  %s — %s to %s — $%s (status %s)\n',
                i.number, i.period_start, i.period_end, to_char(i.total,'FM999999990.00'), i.status)
    into v_final_line
    from public.accounting_invoice i
   where i.resident_id = new.id
     and coalesce(i.is_soft_deleted,false) = false
     and (i.notes ilike 'Final invoice%' or i.period_end = v_discharge_date)
   order by i.created_at desc
   limit 1;
  if v_final_line is null then v_final_line := E'  (none found)\n'; end if;

  -- ── Open PNI balance (deposits − purchases; excludes voided/deleted) ─────────
  select coalesce(sum(case when txn_type = 'deposit' then amount
                           when txn_type = 'purchase' then -amount
                           else 0 end), 0)
    into v_pni
    from public.pni_transaction
   where resident_id = new.id and deleted_at is null and voided_at is null;

  -- ── Is recurring billing actually off? ──────────────────────────────────────
  select count(*) into v_active_prof
    from public.billing_profile
   where resident_id = new.id and coalesce(billing_active, false) = true;
  if v_active_prof > 0 then
    v_priority := 'high';
  end if;

  -- ── Compose ────────────────────────────────────────────────────────────────
  v_title := format('Verify final billing — %s — %s — %s %s',
                    v_resident_name, coalesce(v_facility_name,'(facility?)'),
                    new.status, v_discharge_date);

  v_desc :=
       format(E'Resident %s (%s) was set to "%s" effective %s.\n', v_resident_name, coalesce(v_facility_name,'?'), new.status, v_discharge_date)
    || E'Discharge billing was left for a human to confirm. Nothing below has been changed automatically.\n\n'
    || E'RULE (source: payer_alias.billing_period_direction):\n'
    || E'  • FORWARD/prepaid → an invoice already issued for a period after discharge STANDS (billed in advance; no refund unless requested).\n'
    || E'  • REVERSE/arrears → billing must run only THROUGH the discharge date; anything past it should be prorated.\n'
    || E'  NOTE: move_out_proration_allowed is NOT read by any billing code today — do not rely on the payer-alias checkbox.\n\n'
    || format(E'OPEN / OVERDUE INVOICES (%s):\n', v_open_count) || v_lines || E'\n'
    || E'FINAL INVOICE GENERATED AT DISCHARGE:\n' || v_final_line || E'\n'
    || format(E'OPEN PNI BALANCE: $%s%s\n\n', to_char(v_pni,'FM999999990.00'),
              case when v_pni <> 0 then ' — settle / refund per policy.' else ' — nothing to settle.' end)
    || case when v_active_prof > 0
            then format(E'RECURRING BILLING: ⚠ %s billing profile(s) still marked active — verify recurring billing is stopped.\n', v_active_prof)
            else E'RECURRING BILLING: off (all billing profiles deactivated).\n'
       end;

  v_ac :=
       E'Each open invoice above reviewed; every FORWARD/prepaid invoice confirmed to stand under the no-refund policy '
    || E'(or a refund explicitly requested and actioned); every REVERSE/arrears invoice extending past the discharge date '
    || E'corrected to the prorated amount; PNI balance settled; recurring billing confirmed off. Outcome noted on this task.';

  v_due := greatest(v_discharge_date, v_today) + 3;

  -- ── Create the task (idempotent: one review per resident) ───────────────────
  -- verification_period is intentionally left NULL: a CHECK constraint reserves
  -- it for insurance_verification tasks. v_period is used only in the audit text.
  v_task := null;
  insert into public.task (
    task_type, source, source_entity_type, source_entity_id,
    resident_id, facility_id, client_name, department,
    title, description, acceptance_criteria,
    due_date, status, priority, assigned_to, assigned_by,
    last_activity_at)
  values (
    'discharge_billing_review', 'auto', 'resident', new.id,
    new.id, new.assigned_facility_id, v_resident_name, 'accounting',
    v_title, v_desc, v_ac,
    v_due, 'pending', v_priority, v_assignee, null,
    now())
  on conflict (source_entity_id)
    where task_type = 'discharge_billing_review'
  do nothing
  returning id into v_task;

  -- Already exists for this discharge (re-fire / race) — nothing more to do.
  if v_task is null then
    return null;
  end if;

  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_task, 'created', 'pending', null,
          format('discharge billing review · %s · priority %s · assigned to %s',
                 v_period, v_priority, coalesce(v_email,'(unassigned)')));

  if v_fallback then
    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_task, 'routing_warning', null,
            'task_department_default_accounting does not name an active user — assigned to the platform owner instead');
  end if;

  -- In-app alert for the assignee, same shape the Tasks page writes, so the
  -- send-alert-task-emails digest folds it in (no per-task email storm).
  if v_assignee is not null
     and not exists (select 1 from public.system_alert a
                      where a.context_key = 'task_assigned_' || v_task::text and a.resolved_at is null) then
    insert into public.system_alert (
      alert_type, alert_domain, severity, assigned_to_user_id,
      title, description, action_url, context_key,
      source_entity_type, source_entity_id, triggered_by_action, escalation_status,
      task_id, resident_id, facility_id, promotable)
    values (
      'task_assigned', 'task', case when v_priority = 'high' then 'warning' else 'info' end, v_assignee::text,
      'New task: ' || v_title || ' (due ' || v_due::text || ')',
      'Done when: ' || v_ac,
      '/tasks?task=' || v_task::text, 'task_assigned_' || v_task::text,
      'task', v_task, 'discharge_billing_review', 'none',
      v_task, new.id, new.assigned_facility_id, false);
  end if;

  return null;
end;
$fn$;
create trigger trg_discharge_billing_review after update on public.resident for each row
  when (old.status is distinct from new.status and new.status = any (array['discharged','deceased'])
        and coalesce(old.status,'') <> all (array['discharged','deceased']))
  execute function public.create_discharge_billing_review_task();
