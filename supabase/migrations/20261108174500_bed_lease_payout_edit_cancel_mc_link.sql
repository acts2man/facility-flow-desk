-- Bed-lease payouts: edit / cancel pending obligations, link obligations to
-- MasterCare invoices, and cascade an invoice void to the matching payout.
--
-- Schema + functions only. The one-time mc_invoice_id BACKFILL of existing rows
-- is deliberately NOT in this file: it is dry-run first and applied by a
-- separate migration once the matched rows have been reviewed.
--
-- Rules honoured here:
--   * 'cancelled' already exists as an obligation status; no enum/CHECK change.
--   * A cancelled row is never deleted; the reason is appended to notes.
--   * No user id and no person's name is written into any note, task or alert
--     by this file. (bed_lease_payout_obligation already has a generic
--     updated_by trigger; this file does not touch it.)
--   * Tasks created here go to the Executive Director seat (Nina Johnson), the
--     same user id sweep_bed_lease_payout_alerts already uses.
--   * Dates are Pacific (CLAUDE.md section 3 rule 10).
--
-- Access: same as the rest of bed lease. The RPCs are SECURITY DEFINER granted
-- to authenticated with no role test, by design (CLAUDE.md "Bed Lease access").

-- ── 1. Matching helpers ─────────────────────────────────────────────────────
-- MasterCare payer aliases: Recuperative and Long-Term.
create or replace function public.bed_lease_mc_payer_aliases()
returns uuid[] language sql immutable
as $$ select array['4ed10c09-bb96-4097-a3a7-c1602e15a875'::uuid,
                   '70391de7-21d5-4c81-b4b4-7f87b6a7b02b'::uuid] $$;

-- Number of LIVE (not void, not soft-deleted) MasterCare invoices whose period
-- overlaps the service month for this resident, optionally ignoring one invoice.
create or replace function public.bed_lease_live_mc_invoice_count(
  p_resident_id uuid, p_month date, p_exclude uuid default null)
returns int language sql stable security definer set search_path = public
as $$
  select count(*)::int
  from accounting_invoice i
  where i.resident_id = p_resident_id
    and i.payer_alias_id = any (public.bed_lease_mc_payer_aliases())
    and coalesce(i.status, '') <> 'void'
    and not coalesce(i.is_soft_deleted, false)
    and i.period_start <= (p_month + interval '1 month - 1 day')::date
    and i.period_end   >= p_month
    and (p_exclude is null or i.id <> p_exclude);
$$;

-- The invoice id when EXACTLY ONE live MasterCare invoice covers the month,
-- otherwise NULL. Never guesses between several (semi-monthly / partial-period
-- invoices are common), and never links a voided invoice.
create or replace function public.bed_lease_unique_live_mc_invoice(
  p_resident_id uuid, p_month date)
returns uuid language sql stable security definer set search_path = public
as $$
  select case when count(*) = 1 then (array_agg(i.id))[1] end
  from accounting_invoice i
  where i.resident_id = p_resident_id
    and i.payer_alias_id = any (public.bed_lease_mc_payer_aliases())
    and coalesce(i.status, '') <> 'void'
    and not coalesce(i.is_soft_deleted, false)
    and i.period_start <= (p_month + interval '1 month - 1 day')::date
    and i.period_end   >= p_month;
$$;

revoke all on function public.bed_lease_mc_payer_aliases() from public, anon;
revoke all on function public.bed_lease_live_mc_invoice_count(uuid, date, uuid) from public, anon;
revoke all on function public.bed_lease_unique_live_mc_invoice(uuid, date) from public, anon;
grant execute on function public.bed_lease_mc_payer_aliases() to authenticated;
grant execute on function public.bed_lease_live_mc_invoice_count(uuid, date, uuid) to authenticated;
grant execute on function public.bed_lease_unique_live_mc_invoice(uuid, date) to authenticated;

-- ── 2. Edit amount / Cancel (pending_mc only) ───────────────────────────────
create or replace function public.bed_lease_payout_edit_amount(
  p_obligation_id uuid, p_new_amount numeric, p_reason text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare
  o bed_lease_payout_obligation%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_new numeric;
begin
  if v_reason is null then raise exception 'A reason is required'; end if;
  if p_new_amount is null or p_new_amount <= 0 then
    raise exception 'Amount must be greater than zero (use Cancel to remove a payout)';
  end if;
  v_new := round(p_new_amount, 2);

  select * into o from bed_lease_payout_obligation where id = p_obligation_id for update;
  if not found then raise exception 'Payout not found'; end if;
  if o.status <> 'pending_mc' then
    raise exception 'Only pending payouts can be edited (this one is %)', o.status;
  end if;
  if v_new = o.amount_owed then raise exception 'The new amount is the same as the current amount'; end if;

  update bed_lease_payout_obligation
  set amount_owed = v_new,
      notes = concat_ws(' | ', nullif(notes, ''),
        format('Edited %s — amount $%s → $%s. Reason: %s',
               to_char(v_today, 'FMMM/FMDD/YY'),
               to_char(o.amount_owed, 'FM999999990.00'),
               to_char(v_new, 'FM999999990.00'), v_reason)),
      updated_at = now()
  where id = p_obligation_id;

  return jsonb_build_object('obligation_id', p_obligation_id, 'old_amount', o.amount_owed, 'new_amount', v_new);
end; $$;

create or replace function public.bed_lease_payout_cancel(
  p_obligation_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare
  o bed_lease_payout_obligation%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
begin
  if v_reason is null then raise exception 'A reason is required'; end if;

  select * into o from bed_lease_payout_obligation where id = p_obligation_id for update;
  if not found then raise exception 'Payout not found'; end if;
  if o.status <> 'pending_mc' then
    raise exception 'Only pending payouts can be cancelled (this one is %)', o.status;
  end if;

  update bed_lease_payout_obligation
  set status = 'cancelled',
      notes = concat_ws(' | ', nullif(notes, ''),
        format('Cancelled %s — %s', to_char(v_today, 'FMMM/FMDD/YY'), v_reason)),
      updated_at = now()
  where id = p_obligation_id;

  -- Close anything the sweep raised for it so it stops nagging.
  update system_alert set resolved_at = now(), resolved_notes = 'payout cancelled', updated_at = now()
  where alert_type in ('bed_lease_payout_due', 'bed_lease_payout_void_invoice')
    and resolved_at is null and source_entity_id = p_obligation_id::text;
  update task set status = 'cancelled', closed_at = now(), updated_at = now()
  where source_entity_type in ('bed_lease_payout_obligation', 'bed_lease_payout_void_invoice')
    and source_entity_id = p_obligation_id and status not in ('approved', 'cancelled');

  return jsonb_build_object('obligation_id', p_obligation_id, 'status', 'cancelled');
end; $$;

revoke all on function public.bed_lease_payout_edit_amount(uuid, numeric, text) from public, anon;
revoke all on function public.bed_lease_payout_cancel(uuid, text) from public, anon;
grant execute on function public.bed_lease_payout_edit_amount(uuid, numeric, text) to authenticated;
grant execute on function public.bed_lease_payout_cancel(uuid, text) to authenticated;

-- ── 3. record_bed_lease_payout must refuse cancelled rows ───────────────────
-- Identical to the live function except the guard now also rejects 'cancelled'.
create or replace function public.record_bed_lease_payout(
  p_facility_id uuid, p_resident_id uuid, p_amount numeric, p_send_date date,
  p_reference text, p_memo text, p_obligation_ids uuid[])
returns jsonb language plpgsql security definer
as $function$
DECLARE v_payment_id uuid; v_bad int; v_count int; v_memo text; v_blocked text;
  v_actor uuid := auth.uid();
BEGIN
  IF p_obligation_ids IS NULL OR array_length(p_obligation_ids,1) IS NULL THEN
    RAISE EXCEPTION 'At least one month must be selected'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Amount must be greater than zero'; END IF;

  SELECT count(*) INTO v_bad FROM bed_lease_payout_obligation
  WHERE id = ANY(p_obligation_ids)
    AND (resident_id <> p_resident_id OR facility_id <> p_facility_id OR status IN ('paid','cancelled'));
  IF v_bad > 0 THEN RAISE EXCEPTION 'Selected months are already paid, cancelled, or do not belong to this resident/home'; END IF;

  SELECT string_agg(to_char(o.service_month,'Mon YYYY'), ', ' ORDER BY o.service_month) INTO v_blocked
  FROM bed_lease_payout_obligation o
  WHERE o.id = ANY(p_obligation_ids) AND (
    EXISTS (SELECT 1 FROM move_history mh
            WHERE mh.resident_id = o.resident_id AND mh.from_facility_id = o.facility_id
              AND mh.move_in_date <= o.service_month
              AND NOT EXISTS (SELECT 1 FROM move_history mb
                              WHERE mb.resident_id = o.resident_id AND mb.to_facility_id = o.facility_id
                                AND mb.move_in_date > mh.move_in_date
                                AND mb.move_in_date < (o.service_month + interval '1 month')))
    OR EXISTS (SELECT 1 FROM resident r WHERE r.id = o.resident_id
               AND r.discharge_date IS NOT NULL AND r.discharge_date < o.service_month));
  IF v_blocked IS NOT NULL THEN
    RAISE EXCEPTION 'Blocked: this resident was no longer at this home for % (transferred or discharged). Nothing is owed to this home for that month — run Stop Payouts instead.', v_blocked;
  END IF;

  v_memo := NULLIF(p_memo,'');
  IF v_memo IS NULL THEN
    SELECT (SELECT first_name||' '||last_name FROM resident WHERE id=p_resident_id)||' — '||
      string_agg(to_char(service_month,'Mon YYYY'), ', ' ORDER BY service_month)
    INTO v_memo FROM bed_lease_payout_obligation WHERE id = ANY(p_obligation_ids);
  END IF;

  INSERT INTO bed_lease_payout_payment
    (facility_id, resident_id, home_name, memo, amount, send_date, status, counts, expense_category_id, notes, created_by, updated_by)
  VALUES (p_facility_id, p_resident_id, (SELECT name FROM facility WHERE id = p_facility_id),
    COALESCE(v_memo,'Bed-lease payout'), p_amount, p_send_date, 'paid', true,
    '2f698a59-9b2c-469e-b3a5-58a6da95437b', NULLIF(p_reference,''), v_actor, v_actor)
  RETURNING id INTO v_payment_id;

  UPDATE bed_lease_payout_obligation
  SET status='paid', paid_date=p_send_date, payout_payment_id=v_payment_id,
      paid_in_advance = (service_month > date_trunc('month', (now() at time zone 'America/Los_Angeles')::date)::date),
      updated_at=now(), updated_by=v_actor
  WHERE id = ANY(p_obligation_ids);
  GET DIAGNOSTICS v_count = ROW_COUNT;

  RETURN jsonb_build_object('payment_id', v_payment_id, 'obligations_marked', v_count, 'memo', COALESCE(v_memo,'Bed-lease payout'));
END; $function$;

-- ── 4. Populate mc_invoice_id where obligations are created ─────────────────
-- Same live bodies as before; the only change is mc_invoice_id on each INSERT
-- (NULL when no single live MasterCare invoice exists for that month yet).
create or replace function public.roll_forward_bed_lease_obligations()
returns jsonb language plpgsql security definer
as $function$
DECLARE v_created int:=0; v_n int; v_m date; v_cur date := date_trunc('month',(now() at time zone 'America/Los_Angeles')::date)::date; k int;
BEGIN
  FOR k IN 0..2 LOOP
    v_m := (v_cur + (k||' month')::interval)::date;
    INSERT INTO bed_lease_payout_obligation (resident_id, facility_id, service_month, amount_owed, status, notes, mc_invoice_id)
    SELECT r.resident_id, r.facility_id, v_m, r.monthly_payout, 'pending_mc', r.payout_model||' (auto roll-forward)',
           public.bed_lease_unique_live_mc_invoice(r.resident_id, v_m)
    FROM bed_lease_payout_rate r
    WHERE r.status='active'
      AND r.payout_model <> 'flat_recup'                    -- recup is bounded by its 90-day window; don't roll it forward
      AND r.effective_start <= v_m
      AND coalesce(r.effective_end, date '2999-12-31') >= (v_m + interval '1 month')::date
      AND NOT EXISTS (SELECT 1 FROM bed_lease_payout_obligation o WHERE o.resident_id=r.resident_id AND o.service_month=v_m)
      AND EXISTS (SELECT 1 FROM resident res WHERE res.id=r.resident_id AND coalesce(res.discharge_date, date '2999-12-31') > v_m);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_created := v_created + v_n;
  END LOOP;
  RETURN jsonb_build_object('obligations_created', v_created, 'through_month', (v_cur + interval '2 month')::date);
END; $function$;

create or replace function public.create_bed_lease_placement(
  p_resident_id uuid, p_facility_id uuid, p_arrangement text, p_monthly_rate numeric, p_start_date date)
returns jsonb language plpgsql security definer
as $function$
DECLARE
  v_model text; v_window_end date; v_horizon date; v_last_month date;
  v_m date; v_dim int; v_days int; v_amt numeric; v_created int := 0;
  v_actor uuid := auth.uid();
BEGIN
  IF p_monthly_rate IS NULL OR p_monthly_rate <= 0 THEN RAISE EXCEPTION 'Monthly rate must be greater than zero'; END IF;
  IF p_start_date IS NULL THEN RAISE EXCEPTION 'Start date is required'; END IF;
  IF p_arrangement NOT IN ('recup','room_and_board') THEN
    RAISE EXCEPTION 'Arrangement must be recup or room_and_board (wrapped uses the Mark as Wrapped action)'; END IF;
  IF EXISTS (SELECT 1 FROM bed_lease_payout_rate WHERE resident_id=p_resident_id AND effective_end IS NULL AND status='active') THEN
    RAISE EXCEPTION 'Resident already has an active payout rate — stop it before adding a new placement'; END IF;

  v_model := CASE WHEN p_arrangement='recup' THEN 'flat_recup' ELSE 'room_and_board' END;

  INSERT INTO bed_lease_payout_rate (resident_id, facility_id, effective_start, monthly_payout, combined_rate, payout_model, status, notes, created_by, updated_by)
  VALUES (p_resident_id, p_facility_id, p_start_date, p_monthly_rate, p_monthly_rate, v_model, 'active',
    format('%s placement $%s/mo from %s', p_arrangement, p_monthly_rate, p_start_date), v_actor, v_actor);

  SELECT max(service_month) INTO v_horizon FROM bed_lease_payout_obligation;
  v_horizon := greatest(coalesce(v_horizon, date_trunc('month',p_start_date)::date), date_trunc('month',p_start_date)::date);
  -- exclusive window end: recup = 90 days; R&B = end of horizon month
  v_window_end := CASE WHEN p_arrangement='recup' THEN p_start_date + 90 ELSE (v_horizon + interval '1 month')::date END;
  v_last_month := CASE WHEN p_arrangement='recup' THEN date_trunc('month', v_window_end - 1)::date ELSE v_horizon END;

  v_m := date_trunc('month', p_start_date)::date;
  WHILE v_m <= v_last_month LOOP
    v_dim := EXTRACT(day FROM (v_m + interval '1 month - 1 day'))::int;
    v_days := LEAST(v_window_end, (v_m + interval '1 month')::date) - GREATEST(p_start_date, v_m);
    IF v_days > v_dim THEN v_days := v_dim; END IF;
    IF v_days > 0 THEN
      v_amt := round(p_monthly_rate * v_days / v_dim, 2);
      INSERT INTO bed_lease_payout_obligation (resident_id, facility_id, service_month, amount_owed, status, notes, mc_invoice_id, created_by, updated_by)
      VALUES (p_resident_id, p_facility_id, v_m, v_amt, 'pending_mc', p_arrangement,
              public.bed_lease_unique_live_mc_invoice(p_resident_id, v_m), v_actor, v_actor);
      v_created := v_created + 1;
    END IF;
    v_m := (v_m + interval '1 month')::date;
  END LOOP;

  RETURN jsonb_build_object('payout_model', v_model, 'monthly', p_monthly_rate, 'obligations_created', v_created, 'window_end', v_window_end);
END; $function$;

create or replace function public.wrap_bed_lease_resident(
  p_resident_id uuid, p_facility_id uuid, p_mc_portion numeric, p_pp_portion numeric,
  p_is_charity boolean, p_wrap_date date)
returns jsonb language plpgsql security definer
as $function$
DECLARE
  v_combined numeric := COALESCE(p_mc_portion,0) + COALESCE(p_pp_portion,0);
  v_monthly numeric; v_model text; v_recup_expiry date; v_keep_through date;
  v_horizon date; v_m date; v_dim int; v_days int; v_amt numeric; v_created int := 0;
  v_actor uuid := auth.uid();
BEGIN
  IF v_combined <= 0 THEN RAISE EXCEPTION 'Combined SBA amount (MC portion + resident R&B) must be greater than zero'; END IF;
  IF p_wrap_date IS NULL THEN RAISE EXCEPTION 'Wrap date is required'; END IF;

  -- CHARITY: SSC keeps 40% of the full rate, pays facility the other 60% PLUS the resident portion (SSC advances it).
  -- NON-CHARITY: SSC keeps 30%, pays facility 70%; resident pays their own portion directly (no add).
  IF p_is_charity THEN v_monthly := round(v_combined*0.60 + COALESCE(p_pp_portion,0), 2); v_model := 'wrapped_loa';
  ELSE v_monthly := round(v_combined*0.70, 2); v_model := 'wrapped_no_loa'; END IF;

  IF v_monthly <= 0 THEN RAISE EXCEPTION 'Computed payout is $% — check the SBA figures', v_monthly; END IF;

  UPDATE bed_lease_payout_rate
  SET effective_end = effective_start + 90, status='ended', updated_at=now(), updated_by=v_actor
  WHERE resident_id=p_resident_id AND payout_model='flat_recup' AND effective_end IS NULL
  RETURNING effective_start + 90 INTO v_recup_expiry;

  IF v_recup_expiry IS NOT NULL AND date_trunc('month',p_wrap_date)::date <= date_trunc('month',v_recup_expiry)::date THEN
    RAISE EXCEPTION 'Wrap month is not after the recup-expiry month (%). Split-month wrap needs manual handling.', v_recup_expiry;
  END IF;

  INSERT INTO bed_lease_payout_rate
    (resident_id, facility_id, effective_start, monthly_payout, combined_rate, mc_portion, pp_portion, loa, payout_model, status, notes, created_by, updated_by)
  VALUES (p_resident_id, p_facility_id, p_wrap_date, v_monthly, v_combined, p_mc_portion, p_pp_portion, p_is_charity, v_model, 'active',
    format('Wrapped %s: full rate $%s -> $%s/mo', CASE WHEN p_is_charity THEN 'charity (60% + resident portion)' ELSE 'non-charity (70%)' END, v_combined, v_monthly),
    v_actor, v_actor);

  v_keep_through := COALESCE(date_trunc('month',v_recup_expiry)::date, (date_trunc('month',p_wrap_date) - interval '1 month')::date);
  DELETE FROM bed_lease_payout_obligation
  WHERE resident_id=p_resident_id AND status<>'paid' AND service_month > v_keep_through;

  SELECT greatest(max(service_month), date_trunc('month',p_wrap_date)::date) INTO v_horizon FROM bed_lease_payout_obligation;
  v_m := date_trunc('month',p_wrap_date)::date;
  WHILE v_m <= v_horizon LOOP
    v_dim := EXTRACT(day FROM (v_m + interval '1 month - 1 day'))::int;
    IF v_m = date_trunc('month',p_wrap_date)::date THEN
      v_days := v_dim - EXTRACT(day FROM p_wrap_date)::int + 1;
      v_amt := round(v_monthly * v_days / v_dim, 2);
    ELSE v_amt := v_monthly; END IF;
    INSERT INTO bed_lease_payout_obligation (resident_id, facility_id, service_month, amount_owed, status, notes, mc_invoice_id, created_by, updated_by)
    VALUES (p_resident_id, p_facility_id, v_m, v_amt, 'pending_mc', 'wrap',
            public.bed_lease_unique_live_mc_invoice(p_resident_id, v_m), v_actor, v_actor);
    v_created := v_created + 1;
    v_m := (v_m + interval '1 month')::date;
  END LOOP;

  RETURN jsonb_build_object('monthly_payout', v_monthly, 'combined', v_combined, 'model', v_model,
    'recup_expiry', v_recup_expiry, 'wrap_obligations_created', v_created);
END; $function$;

-- ── 5. Link at invoice time (pending obligations exist before their invoice) ─
-- Fires when a live MasterCare invoice is created or its period/payer/status
-- changes. Links only unlinked obligations, and only when exactly one live
-- invoice covers the month.
create or replace function public.bed_lease_link_mc_invoice()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  update bed_lease_payout_obligation o
  set mc_invoice_id = public.bed_lease_unique_live_mc_invoice(o.resident_id, o.service_month),
      updated_at = now()
  where o.resident_id = new.resident_id
    and o.mc_invoice_id is null
    and o.status in ('pending_mc', 'paid')
    and new.period_start <= (o.service_month + interval '1 month - 1 day')::date
    and new.period_end   >= o.service_month
    and public.bed_lease_unique_live_mc_invoice(o.resident_id, o.service_month) is not null;
  return null;
end; $$;
revoke all on function public.bed_lease_link_mc_invoice() from public, anon, authenticated;

drop trigger if exists trg_accounting_invoice_bed_lease_link on public.accounting_invoice;
create trigger trg_accounting_invoice_bed_lease_link
  after insert or update of period_start, period_end, payer_alias_id, status, is_soft_deleted, resident_id
  on public.accounting_invoice
  for each row
  when (new.payer_alias_id = any (public.bed_lease_mc_payer_aliases())
        and coalesce(new.status, '') <> 'void' and not coalesce(new.is_soft_deleted, false))
  execute function public.bed_lease_link_mc_invoice();

-- ── 6. Void / soft-delete cascade ───────────────────────────────────────────
create or replace function public.bed_lease_cascade_invoice_void()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  o bed_lease_payout_obligation%rowtype;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  -- Executive Director seat (Nina Johnson): the same id sweep_bed_lease_payout_alerts uses.
  v_exec uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';
  v_verb text := case when new.status = 'void' then 'voided' else 'deleted' end;
  v_why text := coalesce(nullif(btrim(new.void_reason), ''), nullif(btrim(new.soft_deleted_reason), ''), 'no reason recorded');
  v_name text; v_home text; v_label text;
begin
  for o in
    select * from bed_lease_payout_obligation
    where mc_invoice_id = new.id and status in ('pending_mc', 'paid')
    for update
  loop
    v_name := coalesce((select first_name || ' ' || last_name from resident where id = o.resident_id), 'resident');
    v_home := coalesce((select name from facility where id = o.facility_id), 'the home');
    v_label := v_name || ' — ' || to_char(o.service_month, 'Mon YYYY') || ' ($' || to_char(o.amount_owed, 'FM999999990.00') || ') to ' || v_home;

    if o.status = 'paid' then
      -- Money already left. Do NOT change the row; a person decides.
      if not exists (select 1 from task t where t.source_entity_type = 'bed_lease_paid_payout_no_revenue'
                     and t.source_entity_id = o.id and t.status not in ('approved', 'cancelled')) then
        insert into task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
                          resident_id, facility_id, source, source_entity_type, source_entity_id,
                          created_at, updated_at, last_activity_at)
        values ('Paid bed-lease payout now has no MasterCare revenue: ' || v_label,
                'MasterCare invoice ' || coalesce(new.number, new.id::text) || ' was ' || v_verb || ' on ' ||
                to_char(v_today, 'FMMM/FMDD/YY') || ' (' || v_why || '), but the payout for this month was ALREADY PAID. ' ||
                'The payout row was left unchanged. Decide whether to recover the payment from the home or reissue the invoice.',
                'A person has decided how to handle the paid payout and noted it on the payout row.',
                v_today, 'pending', 'high', v_exec, o.resident_id, o.facility_id, 'auto',
                'bed_lease_paid_payout_no_revenue', o.id, now(), now(), now());
      end if;

    elsif public.bed_lease_live_mc_invoice_count(o.resident_id, o.service_month, new.id) > 0 then
      -- Another live MasterCare invoice still covers this month (e.g. semi-monthly).
      -- Part of the revenue is gone, but not all of it: do not cancel, ask a person.
      if not exists (select 1 from task t where t.source_entity_type = 'bed_lease_payout_void_invoice'
                     and t.source_entity_id = o.id and t.status not in ('approved', 'cancelled')) then
        insert into task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
                          resident_id, facility_id, source, source_entity_type, source_entity_id,
                          created_at, updated_at, last_activity_at)
        values ('Review pending bed-lease payout: one MasterCare invoice voided: ' || v_label,
                'MasterCare invoice ' || coalesce(new.number, new.id::text) || ' was ' || v_verb || ' (' || v_why ||
                '), but another live MasterCare invoice still covers this month, so the payout was NOT cancelled. ' ||
                'Check whether the pending amount should be edited (Bed Lease → Edit amount).',
                'Pending payout amount checked against the remaining MasterCare invoices.',
                v_today, 'pending', 'normal', v_exec, o.resident_id, o.facility_id, 'auto',
                'bed_lease_payout_void_invoice', o.id, now(), now(), now());
      end if;

    else
      update bed_lease_payout_obligation
      set status = 'cancelled',
          notes = concat_ws(' | ', nullif(notes, ''),
            format('Cancelled %s — MC invoice %s %s. Reason: %s. (automatic)',
                   to_char(v_today, 'FMMM/FMDD/YY'), coalesce(new.number, new.id::text), v_verb, v_why)),
          updated_at = now()
      where id = o.id;

      update system_alert set resolved_at = now(), resolved_notes = 'payout cancelled: MC invoice ' || v_verb, updated_at = now()
      where alert_type in ('bed_lease_payout_due', 'bed_lease_payout_void_invoice')
        and resolved_at is null and source_entity_id = o.id::text;
      update task set status = 'cancelled', closed_at = now(), updated_at = now()
      where source_entity_type in ('bed_lease_payout_obligation', 'bed_lease_payout_void_invoice')
        and source_entity_id = o.id and status not in ('approved', 'cancelled');

      insert into task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
                        resident_id, facility_id, source, source_entity_type, source_entity_id,
                        created_at, updated_at, last_activity_at)
      values ('Bed-lease payout auto-cancelled: ' || v_label,
              'MasterCare invoice ' || coalesce(new.number, new.id::text) || ' was ' || v_verb || ' on ' ||
              to_char(v_today, 'FMMM/FMDD/YY') || ' (' || v_why || '). The unpaid payout for this month was cancelled ' ||
              'automatically; no MasterCare revenue is behind it. Nothing was paid. Re-open it by re-creating the payout if this was a mistake.',
              'Reviewed.', v_today, 'pending', 'normal', v_exec, o.resident_id, o.facility_id, 'auto',
              'bed_lease_payout_cancelled', o.id, now(), now(), now());
    end if;
  end loop;
  return null;
end; $$;
revoke all on function public.bed_lease_cascade_invoice_void() from public, anon, authenticated;

drop trigger if exists trg_accounting_invoice_bed_lease_void on public.accounting_invoice;
create trigger trg_accounting_invoice_bed_lease_void
  after update of status, is_soft_deleted on public.accounting_invoice
  for each row
  when ((new.status = 'void' or coalesce(new.is_soft_deleted, false))
        and not (old.status = 'void' or coalesce(old.is_soft_deleted, false)))
  execute function public.bed_lease_cascade_invoice_void();

-- ── 7. Sweep: cancelled is not unpaid; reverse safety net for dead invoices ─
create or replace function public.sweep_bed_lease_payout_alerts()
returns jsonb language plpgsql security definer
as $function$
DECLARE v_alerts int:=0; v_tasks int:=0; v_ares int:=0; v_tdone int:=0;
  v_mis int:=0; v_mtask int:=0; v_mres int:=0; v_mtdone int:=0;
  v_vis int:=0; v_vtask int:=0; v_vres int:=0; v_vtdone int:=0;
  v_cur date := date_trunc('month', (now() at time zone 'America/Los_Angeles')::date)::date;
  v_exec uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';
BEGIN
  UPDATE system_alert SET resolved_at=now(), resolved_notes='payout recorded or cancelled', updated_at=now()
  WHERE alert_type='bed_lease_payout_due' AND resolved_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM bed_lease_payout_obligation o WHERE o.id::text=system_alert.source_entity_id AND o.status NOT IN ('paid','cancelled'));
  GET DIAGNOSTICS v_ares = ROW_COUNT;

  UPDATE task SET status='approved', completed_flag=true, completed_datetime=now(), closed_at=now(), updated_at=now()
  WHERE source_entity_type='bed_lease_payout_obligation' AND status NOT IN ('approved','cancelled')
    AND NOT EXISTS (SELECT 1 FROM bed_lease_payout_obligation o WHERE o.id=task.source_entity_id AND o.status NOT IN ('paid','cancelled'));
  GET DIAGNOSTICS v_tdone = ROW_COUNT;

  INSERT INTO system_alert (alert_type, alert_domain, severity, resident_id, facility_id, title, description,
    context_key, action_url, source_entity_type, source_entity_id, triggered_at, triggered_by_action)
  SELECT 'bed_lease_payout_due','billing', CASE WHEN o.service_month<v_cur THEN 'critical' ELSE 'warning' END,
    o.resident_id, o.facility_id,
    'Bed-lease payout '||CASE WHEN o.service_month<v_cur THEN 'OVERDUE' ELSE 'due this month' END||': '
      ||coalesce((SELECT first_name||' '||last_name FROM resident WHERE id=o.resident_id),'resident')
      ||' — '||to_char(o.service_month,'Mon YYYY')||' ($'||round(o.amount_owed,2)||') to '||(SELECT name FROM facility WHERE id=o.facility_id),
    'Scheduled bed-lease payout is unpaid. Record it once sent.',
    'blpay_'||o.id::text,'/bed-lease','bed_lease_payout_obligation',o.id::text, now(),'sweep_bed_lease_payout_alerts'
  FROM bed_lease_payout_obligation o
  WHERE o.status NOT IN ('paid','cancelled') AND o.service_month<=v_cur
    AND EXISTS (SELECT 1 FROM bed_lease_payout_rate r WHERE r.resident_id=o.resident_id AND r.payout_model='room_and_board'
        AND r.effective_start<=o.service_month AND coalesce(r.effective_end,date '2999-12-31')>o.service_month)
    AND NOT EXISTS (SELECT 1 FROM system_alert sa WHERE sa.context_key='blpay_'||o.id::text AND sa.resolved_at IS NULL);
  GET DIAGNOSTICS v_alerts = ROW_COUNT;

  INSERT INTO task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
    resident_id, facility_id, source, source_entity_type, source_entity_id, created_at, updated_at, last_activity_at)
  SELECT
    'Send bed-lease payout: '||coalesce((SELECT first_name||' '||last_name FROM resident WHERE id=o.resident_id),'resident')
      ||' — '||to_char(o.service_month,'Mon YYYY')||' ($'||round(o.amount_owed,2)||') to '||(SELECT name FROM facility WHERE id=o.facility_id),
    'Scheduled bed-lease payout is due this month. Send the ACH, then record it: Bed Lease → home → Record Payout.',
    'Payout sent to the home and recorded in the CRM.',
    (o.service_month + interval '1 month - 1 day')::date,
    'pending', CASE WHEN o.service_month<v_cur THEN 'high' ELSE 'normal' END, v_exec,
    o.resident_id, o.facility_id, 'manual','bed_lease_payout_obligation',o.id, now(), now(), now()
  FROM bed_lease_payout_obligation o
  WHERE o.status NOT IN ('paid','cancelled') AND o.service_month<=v_cur
    AND EXISTS (SELECT 1 FROM bed_lease_payout_rate r WHERE r.resident_id=o.resident_id AND r.payout_model='room_and_board'
        AND r.effective_start<=o.service_month AND coalesce(r.effective_end,date '2999-12-31')>o.service_month)
    AND NOT EXISTS (SELECT 1 FROM task t WHERE t.source_entity_type='bed_lease_payout_obligation' AND t.source_entity_id=o.id AND t.status<>'approved');
  GET DIAGNOSTICS v_tasks = ROW_COUNT;

  UPDATE system_alert SET resolved_at=now(), resolved_notes='payout rate ended or resident back at home', updated_at=now()
  WHERE alert_type='bed_lease_payout_mismatch' AND resolved_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM bed_lease_payout_rate pr JOIN resident r ON r.id=pr.resident_id
                    WHERE pr.id::text=system_alert.source_entity_id AND pr.effective_end IS NULL AND pr.status='active'
                      AND (r.status<>'active' OR r.assigned_facility_id IS DISTINCT FROM pr.facility_id));
  GET DIAGNOSTICS v_mres = ROW_COUNT;

  UPDATE task SET status='approved', completed_flag=true, completed_datetime=now(), closed_at=now(), updated_at=now()
  WHERE source_entity_type='bed_lease_payout_rate' AND status NOT IN ('approved','cancelled')
    AND NOT EXISTS (SELECT 1 FROM bed_lease_payout_rate pr JOIN resident r ON r.id=pr.resident_id
                    WHERE pr.id=task.source_entity_id AND pr.effective_end IS NULL AND pr.status='active'
                      AND (r.status<>'active' OR r.assigned_facility_id IS DISTINCT FROM pr.facility_id));
  GET DIAGNOSTICS v_mtdone = ROW_COUNT;

  INSERT INTO system_alert (alert_type, alert_domain, severity, resident_id, facility_id, title, description,
    context_key, action_url, source_entity_type, source_entity_id, triggered_at, triggered_by_action)
  SELECT 'bed_lease_payout_mismatch','billing','critical', pr.resident_id, pr.facility_id,
    'Payout still active but resident '||CASE WHEN r.status<>'active' THEN 'is '||r.status ELSE 'moved to '||coalesce(af.name,'another home') END
      ||': '||r.first_name||' '||r.last_name||' — '||coalesce(pf.name,'home'),
    'Active bed-lease payout to '||coalesce(pf.name,'this home')||' but the resident is no longer there. Run Stop Payouts with the real move-out date before any more months are paid.',
    'blmismatch_'||pr.id::text,'/bed-lease','bed_lease_payout_rate',pr.id::text, now(),'sweep_bed_lease_payout_alerts'
  FROM bed_lease_payout_rate pr JOIN resident r ON r.id=pr.resident_id
  LEFT JOIN facility pf ON pf.id=pr.facility_id LEFT JOIN facility af ON af.id=r.assigned_facility_id
  WHERE pr.effective_end IS NULL AND pr.status='active'
    AND (r.status<>'active' OR r.assigned_facility_id IS DISTINCT FROM pr.facility_id)
    AND NOT EXISTS (SELECT 1 FROM system_alert sa WHERE sa.context_key='blmismatch_'||pr.id::text AND sa.resolved_at IS NULL);
  GET DIAGNOSTICS v_mis = ROW_COUNT;

  INSERT INTO task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
    resident_id, facility_id, source, source_entity_type, source_entity_id, created_at, updated_at, last_activity_at)
  SELECT 'Stop bed-lease payouts: '||r.first_name||' '||r.last_name||' is no longer at '||coalesce(pf.name,'the home'),
    'Resident '||CASE WHEN r.status<>'active' THEN 'is '||r.status ELSE 'is now at '||coalesce(af.name,'another home') END
      ||' but payouts to '||coalesce(pf.name,'the old home')||' are still active. Bed Lease → '||coalesce(pf.name,'home')||' → Stop Payouts with the real move-out date. Check nothing after that date was already paid.',
    'Payout rate ended at the correct move-out date; no overpayment outstanding.',
    (now() at time zone 'America/Los_Angeles')::date, 'pending', 'high', v_exec, pr.resident_id, pr.facility_id, 'auto','bed_lease_payout_rate', pr.id, now(), now(), now()
  FROM bed_lease_payout_rate pr JOIN resident r ON r.id=pr.resident_id
  LEFT JOIN facility pf ON pf.id=pr.facility_id LEFT JOIN facility af ON af.id=r.assigned_facility_id
  WHERE pr.effective_end IS NULL AND pr.status='active'
    AND (r.status<>'active' OR r.assigned_facility_id IS DISTINCT FROM pr.facility_id)
    AND NOT EXISTS (SELECT 1 FROM task t WHERE t.source_entity_type='bed_lease_payout_rate' AND t.source_entity_id=pr.id AND t.status NOT IN ('approved','cancelled'));
  GET DIAGNOSTICS v_mtask = ROW_COUNT;

  -- Reverse safety net: a still-pending (unpaid) payout whose linked MasterCare
  -- invoice is void / soft-deleted, with no other live MasterCare invoice
  -- covering the month. Normally the invoice trigger has already cancelled it;
  -- this catches anything that slipped past (trigger disabled, bulk load, ...).
  UPDATE system_alert SET resolved_at=now(), resolved_notes='payout cancelled or invoice live again', updated_at=now()
  WHERE alert_type='bed_lease_payout_void_invoice' AND resolved_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM bed_lease_payout_obligation o
                    JOIN accounting_invoice i ON i.id=o.mc_invoice_id
                    WHERE o.id::text=system_alert.source_entity_id AND o.status='pending_mc'
                      AND (i.status='void' OR coalesce(i.is_soft_deleted,false)));
  GET DIAGNOSTICS v_vres = ROW_COUNT;

  UPDATE task SET status='cancelled', closed_at=now(), updated_at=now()
  WHERE source_entity_type='bed_lease_payout_void_invoice' AND status NOT IN ('approved','cancelled')
    AND NOT EXISTS (SELECT 1 FROM bed_lease_payout_obligation o
                    JOIN accounting_invoice i ON i.id=o.mc_invoice_id
                    WHERE o.id=task.source_entity_id AND o.status='pending_mc'
                      AND (i.status='void' OR coalesce(i.is_soft_deleted,false)));
  GET DIAGNOSTICS v_vtdone = ROW_COUNT;

  INSERT INTO system_alert (alert_type, alert_domain, severity, resident_id, facility_id, title, description,
    context_key, action_url, source_entity_type, source_entity_id, triggered_at, triggered_by_action)
  SELECT 'bed_lease_payout_void_invoice','billing','critical', o.resident_id, o.facility_id,
    'Pending bed-lease payout but its MasterCare invoice is '||CASE WHEN i.status='void' THEN 'voided' ELSE 'deleted' END||': '
      ||coalesce((SELECT first_name||' '||last_name FROM resident WHERE id=o.resident_id),'resident')
      ||' — '||to_char(o.service_month,'Mon YYYY')||' ($'||round(o.amount_owed,2)||') · invoice '||coalesce(i.number,''),
    'The MasterCare invoice behind this payout is void or deleted, so no MasterCare revenue backs it. Cancel the payout (Bed Lease → Cancel) or edit the amount before it is paid.',
    'blvoid_'||o.id::text,'/bed-lease','bed_lease_payout_obligation',o.id::text, now(),'sweep_bed_lease_payout_alerts'
  FROM bed_lease_payout_obligation o JOIN accounting_invoice i ON i.id=o.mc_invoice_id
  WHERE o.status='pending_mc' AND (i.status='void' OR coalesce(i.is_soft_deleted,false))
    AND public.bed_lease_live_mc_invoice_count(o.resident_id, o.service_month, i.id) = 0
    AND NOT EXISTS (SELECT 1 FROM system_alert sa WHERE sa.context_key='blvoid_'||o.id::text AND sa.resolved_at IS NULL);
  GET DIAGNOSTICS v_vis = ROW_COUNT;

  INSERT INTO task (title, description, acceptance_criteria, due_date, status, priority, assigned_to,
    resident_id, facility_id, source, source_entity_type, source_entity_id, created_at, updated_at, last_activity_at)
  SELECT 'Pending bed-lease payout has a voided MasterCare invoice: '
      ||coalesce((SELECT first_name||' '||last_name FROM resident WHERE id=o.resident_id),'resident')
      ||' — '||to_char(o.service_month,'Mon YYYY')||' ($'||round(o.amount_owed,2)||')',
    'MasterCare invoice '||coalesce(i.number,'')||' is void or deleted but this payout is still pending. Bed Lease → home → Cancel (or Edit amount) with a reason.',
    'Payout cancelled or corrected.',
    (now() at time zone 'America/Los_Angeles')::date, 'pending', 'high', v_exec, o.resident_id, o.facility_id, 'auto',
    'bed_lease_payout_void_invoice', o.id, now(), now(), now()
  FROM bed_lease_payout_obligation o JOIN accounting_invoice i ON i.id=o.mc_invoice_id
  WHERE o.status='pending_mc' AND (i.status='void' OR coalesce(i.is_soft_deleted,false))
    AND public.bed_lease_live_mc_invoice_count(o.resident_id, o.service_month, i.id) = 0
    AND NOT EXISTS (SELECT 1 FROM task t WHERE t.source_entity_type='bed_lease_payout_void_invoice' AND t.source_entity_id=o.id AND t.status NOT IN ('approved','cancelled'));
  GET DIAGNOSTICS v_vtask = ROW_COUNT;

  RETURN jsonb_build_object('alerts_created',v_alerts,'tasks_created',v_tasks,'alerts_resolved',v_ares,'tasks_completed',v_tdone,
    'mismatch_alerts_created',v_mis,'mismatch_tasks_created',v_mtask,'mismatch_alerts_resolved',v_mres,'mismatch_tasks_completed',v_mtdone,
    'void_invoice_alerts_created',v_vis,'void_invoice_tasks_created',v_vtask,'void_invoice_alerts_resolved',v_vres,'void_invoice_tasks_closed',v_vtdone,
    'as_of_month',v_cur);
END; $function$;
