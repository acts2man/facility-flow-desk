-- Bed-lease write attribution — WHO recorded each write, and when.
--
-- ATTRIBUTION ONLY. This migration adds no role check and blocks no action.
-- Bed Lease is deliberately ungated (see CLAUDE.md §10 "Bed Lease access"):
-- accounting_manager and resident_services_coordinator have full write access
-- and keep it. Every RPC below stays SECURITY DEFINER, granted to
-- `authenticated`, with no role test — only the stamping is new.
--
-- Two layers, so no write path can miss the stamp:
--   1. `created_by` DEFAULTs to auth.uid() and a BEFORE UPDATE trigger sets
--      `updated_by` — this covers DIRECT writes from PostgREST (the Add/Delete
--      Home and Edit Home dialogs write bed_lease_facility straight through
--      base44.entities), with no client change and nothing to forget at a
--      future call site.
--   2. The four RPCs stamp explicitly as well, so the attribution is visible in
--      the function body rather than only implied by the table definition.
--
-- auth.uid() works inside SECURITY DEFINER: it reads the request's JWT claim
-- GUC, not the executing database role. For the background jobs
-- (roll_forward_bed_lease_obligations, sweep_bed_lease_payout_alerts) there is
-- no JWT, so auth.uid() is NULL and the row reads as system-written — which is
-- why the UPDATE trigger COALESCEs to the old value instead of overwriting a
-- real person's name with NULL on the next nightly sweep.

-- ── 1. Columns ──────────────────────────────────────────────────────────────
-- uuid -> public.user_profile(id), matching the house convention
-- (external_link, kb_article, user_coverage). user_profile.id IS the auth.users
-- id (verified: all 15 rows join 1:1), so auth.uid() is directly storable and
-- the display name is a single lookup away.
-- ON DELETE SET NULL: attribution is informational and must never block the
-- removal of a user profile.
do $$
declare t text;
begin
  foreach t in array array[
    'bed_lease_payout_payment',
    'bed_lease_payout_obligation',
    'bed_lease_payout_rate',
    'bed_lease_facility',
    'bed_lease_resident'
  ] loop
    execute format(
      'alter table public.%I
         add column if not exists created_by uuid
           references public.user_profile(id) on delete set null,
         add column if not exists updated_by uuid
           references public.user_profile(id) on delete set null',
      t);
    -- Direct-write path: PostgREST inserts get stamped without the client
    -- sending anything.
    execute format(
      'alter table public.%I alter column created_by set default auth.uid()', t);
    execute format(
      'comment on column public.%I.created_by is
         ''Who recorded this row (auth.uid()). Attribution only — never a permission check.''', t);
    execute format(
      'comment on column public.%I.updated_by is
         ''Who last changed this row (auth.uid()). NULL means a background job. Attribution only.''', t);
  end loop;
end $$;

-- ── 2. updated_by trigger ───────────────────────────────────────────────────
create or replace function public.set_bed_lease_updated_by()
returns trigger language plpgsql security definer set search_path = public as $fn$
begin
  -- COALESCE, not a bare assignment: the nightly sweeps run without a JWT, and
  -- they must not erase the person who actually made the change.
  new.updated_by := coalesce(auth.uid(), old.updated_by);
  return new;
end $fn$;

do $$
declare t text;
begin
  foreach t in array array[
    'bed_lease_payout_payment',
    'bed_lease_payout_obligation',
    'bed_lease_payout_rate',
    'bed_lease_facility',
    'bed_lease_resident'
  ] loop
    execute format('drop trigger if exists trg_%s_updated_by on public.%I', t, t);
    execute format(
      'create trigger trg_%s_updated_by before update on public.%I
         for each row execute function public.set_bed_lease_updated_by()', t, t);
  end loop;
end $$;

-- ── 3. RPCs — stamp auth.uid() on every insert and update ───────────────────
-- Bodies are otherwise unchanged from the live definitions, with one exception
-- called out at its line: a bare CURRENT_DATE that CLAUDE.md §3 rule 10
-- forbids. It could not be re-committed verbatim into a new file.

CREATE OR REPLACE FUNCTION public.create_bed_lease_placement(p_resident_id uuid, p_facility_id uuid, p_arrangement text, p_monthly_rate numeric, p_start_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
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
      INSERT INTO bed_lease_payout_obligation (resident_id, facility_id, service_month, amount_owed, status, notes, created_by, updated_by)
      VALUES (p_resident_id, p_facility_id, v_m, v_amt, 'pending_mc', p_arrangement, v_actor, v_actor);
      v_created := v_created + 1;
    END IF;
    v_m := (v_m + interval '1 month')::date;
  END LOOP;

  RETURN jsonb_build_object('payout_model', v_model, 'monthly', p_monthly_rate, 'obligations_created', v_created, 'window_end', v_window_end);
END; $function$;

CREATE OR REPLACE FUNCTION public.record_bed_lease_payout(p_facility_id uuid, p_resident_id uuid, p_amount numeric, p_send_date date, p_reference text, p_memo text, p_obligation_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE v_payment_id uuid; v_bad int; v_count int; v_memo text; v_blocked text;
  v_actor uuid := auth.uid();
BEGIN
  IF p_obligation_ids IS NULL OR array_length(p_obligation_ids,1) IS NULL THEN
    RAISE EXCEPTION 'At least one month must be selected'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Amount must be greater than zero'; END IF;

  SELECT count(*) INTO v_bad FROM bed_lease_payout_obligation
  WHERE id = ANY(p_obligation_ids)
    AND (resident_id <> p_resident_id OR facility_id <> p_facility_id OR status = 'paid');
  IF v_bad > 0 THEN RAISE EXCEPTION 'Selected months are already paid or do not belong to this resident/home'; END IF;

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
      -- Was a bare CURRENT_DATE, which is the UTC date on this server and rolls
      -- a day forward after ~4pm PT — flagging a current-month payout as
      -- "paid in advance". CLAUDE.md §3 rule 10 forbids it; corrected here
      -- because the line could not be re-committed as-is.
      paid_in_advance = (service_month > date_trunc('month', (now() at time zone 'America/Los_Angeles')::date)::date),
      updated_at=now(), updated_by=v_actor
  WHERE id = ANY(p_obligation_ids);
  GET DIAGNOSTICS v_count = ROW_COUNT;

  RETURN jsonb_build_object('payment_id', v_payment_id, 'obligations_marked', v_count, 'memo', COALESCE(v_memo,'Bed-lease payout'));
END; $function$;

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

CREATE OR REPLACE FUNCTION public.wrap_bed_lease_resident(p_resident_id uuid, p_facility_id uuid, p_mc_portion numeric, p_pp_portion numeric, p_is_charity boolean, p_wrap_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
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
    INSERT INTO bed_lease_payout_obligation (resident_id, facility_id, service_month, amount_owed, status, notes, created_by, updated_by)
    VALUES (p_resident_id, p_facility_id, v_m, v_amt, 'pending_mc', 'wrap', v_actor, v_actor);
    v_created := v_created + 1;
    v_m := (v_m + interval '1 month')::date;
  END LOOP;

  RETURN jsonb_build_object('monthly_payout', v_monthly, 'combined', v_combined, 'model', v_model,
    'recup_expiry', v_recup_expiry, 'wrap_obligations_created', v_created);
END; $function$;

-- EXECUTE grants are unchanged (authenticated keeps them) — CREATE OR REPLACE
-- preserves existing grants, and no revoke is issued anywhere in this file.
