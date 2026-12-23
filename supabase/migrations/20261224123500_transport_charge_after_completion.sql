-- Transportation: a resident is charged for a ride only after the ride is
-- marked completed, plus three ride fixes the owner decided on 2026-12-23.
--
-- 1. COMPLETION GATE (owner answer "YES", 2026-12-23).
--    transport_ride_pni_sync() created the PNI back-bill charge the moment a
--    backbilled ride was SAVED, even for a ride weeks away. Now a NEW charge is
--    created only when the ride's status is 'completed' (the overseer's
--    day-after "mark completed", or a ride entered after the fact as
--    completed). Everything else is unchanged:
--      * a charge that already exists keeps its old behaviour (it follows
--        edits, and is removed on cancel or payer change);
--      * paid rides, voided / written-off charges, sent statements: unchanged;
--      * driver payouts are not touched by this function.
--    Body = the live body (md5 of prosrc 0d6f8438db56c9f05d7ad9bf49dc0625,
--    same as 20261215190000) plus ONE marked block. search_path keeps the
--    live value ('public', 'pg_temp'); grants are kept by create or replace.
--
-- 2. DATA (owner answers 2026-12-23), exact ids, each a no-op unless the row
--    is still exactly as read on 2026-12-23:
--    a. Two rides an overseer drove, entered at $0 as "back bill": the owner
--       said do not charge the residents, and overseers get no extra pay.
--       Set payer = company, driver pay = 0, so they read "Driver not paid"
--       and leave the payouts list (they were listed as unpaid $0 lines).
--       Ride 2026-11-24 (LLC-0011) and ride 2026-12-02 (LLC-0001).
--    b. Ride 2026-11-30 (LLC-0012, completed, driver pay $50 not yet paid, ride price
--       $150, payer never set): owner said back-bill the resident at the
--       normal $150. Payer = resident, back bill. The trigger then creates the
--       $150 PNI charge and the $50 driver payout becomes payable.
--    A row whose state no longer matches is left alone and reported.
--
-- KNOWN SIDE EFFECT: the "resident has no LLC" error (23514) used to appear
-- when the payer was chosen; now it appears when a backbilled ride is saved
-- as Completed. 0 backbilled rides on live have a resident with no LLC
-- (checked 2026-12-23).

create or replace function public.transport_ride_pni_sync()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_total      numeric;
  v_should     boolean;
  v_desc       text;
  v_charge     public.pni_transaction%rowtype;
  v_live       boolean := false;
  v_on_sent    boolean;
  v_llc        text;
  v_res_name   text;
  v_actor      text;
  v_result     jsonb;
  v_paid       boolean := false;
  v_settled    boolean := false;
begin
  select coalesce(nullif(btrim(up.email), ''), 'system:transportation')
    into v_actor from public.user_profile up where up.id = auth.uid();
  v_actor := coalesce(v_actor, 'system:transportation');

  -- ── DELETE ──
  if tg_op = 'DELETE' then
    if old.contractor_payment_id is not null then
      raise exception 'This ride''s driver payout is already recorded, so it can''t be deleted. Void the payment first.'
        using errcode = '23514';
    end if;
    if old.pni_transaction_id is not null then
      v_result := public.pni_transaction_void_or_delete(old.pni_transaction_id, 'delete', null, v_actor);
      if coalesce((v_result->>'must_void')::boolean, false) then
        perform public.pni_transaction_void_or_delete(old.pni_transaction_id, 'void',
          'Transportation ride deleted', v_actor);
      end if;
    end if;
    return old;
  end if;

  -- ── paid-ride lock ──
  if tg_op = 'UPDATE' and old.contractor_payment_id is not null
     and new.contractor_payment_id is not distinct from old.contractor_payment_id
     and (new.who_pays             is distinct from old.who_pays
       or new.resident_pay_method  is distinct from old.resident_pay_method
       or new.driver_id            is distinct from old.driver_id
       or new.driver_other_name    is distinct from old.driver_other_name
       or new.driver_other_rate    is distinct from old.driver_other_rate
       or new.total_hours          is distinct from old.total_hours
       or new.wheelchair           is distinct from old.wheelchair
       or new.extra_mileage_amount is distinct from old.extra_mileage_amount
       or new.override_total       is distinct from old.override_total
       or (new.driver_pay_amount   is distinct from old.driver_pay_amount and not (coalesce(current_setting('app.transport_payout_correct', true), '') = 'on'))
       or new.llc_id               is distinct from old.llc_id
       or new.appointment_date     is distinct from old.appointment_date
       or (new.status = 'cancelled' and old.status is distinct from 'cancelled')) then
    raise exception 'This ride''s driver payout is already recorded, so its payer, driver, amount, date and status can''t change. Void the payment first.'
      using errcode = '23514';
  end if;

  -- correct_transport_payout changes only driver pay, never the resident charge:
  -- leave the PNI charge exactly as it is.
  if tg_op = 'UPDATE' and coalesce(current_setting('app.transport_payout_correct', true), '') = 'on' then
    return new;
  end if;

  -- Paid before or after this write (linking and unlinking count too): the
  -- charge is settled. Never create, replace or void it; a voided/deleted
  -- charge counts as "no charge" (fourth review, 2026-10-17).
  v_paid := tg_op = 'UPDATE'
            and (old.contractor_payment_id is not null or new.contractor_payment_id is not null);

  v_total  := coalesce(new.override_total, new.calculated_total);
  -- coalesce: a NULL payer must read as "no charge", never as unknown.
  v_should := coalesce(new.who_pays = 'resident_rp'
          and new.resident_pay_method = 'backbill'
          and coalesce(new.status, 'scheduled') <> 'cancelled'
          and coalesce(v_total, 0) > 0, false);

  if new.pni_transaction_id is not null then
    select * into v_charge from public.pni_transaction where id = new.pni_transaction_id;
    v_live := found and v_charge.voided_at is null and v_charge.deleted_at is null;
    -- Voided, removed or written off before this write: settled for good
    -- (sixth review). The ride keeps pointing at it and never gets a new one.
    v_settled := not v_live or v_charge.written_off_at is not null or v_charge.reimbursable = false;
  end if;

  -- ── should NOT have a charge ──
  if not v_should then
    if v_paid or v_settled then
      return new;   -- leave a paid ride's / a settled charge and its link alone
    end if;
    if v_live then
      v_result := public.pni_transaction_void_or_delete(v_charge.id, 'delete', null, v_actor);
      if coalesce((v_result->>'must_void')::boolean, false) then
        perform public.pni_transaction_void_or_delete(v_charge.id, 'void',
          'Transportation ride no longer backbilled to the resident', v_actor);
      end if;
    end if;
    new.pni_transaction_id := null;
    return new;
  end if;

  -- ── SHOULD have a charge ──
  v_desc := public.transport_ride_pni_description(new);

  -- Voided, removed or written off: leave it exactly as it is, no new charge.
  if v_settled then
    return new;
  end if;

  -- (2026-12-23, owner decision) Completion gate: a NEW charge is created only
  -- once the ride is marked completed. A charge that already exists keeps its
  -- old behaviour (follows edits, removed on cancel or payer change).
  if not v_live and coalesce(new.status, 'scheduled') <> 'completed' then
    return new;
  end if;

  if v_live then
    if v_charge.amount is distinct from v_total
       or v_charge.transaction_date is distinct from new.appointment_date
       or v_charge.description is distinct from v_desc then
      v_on_sent := exists (
        select 1 from public.pni_statement s
         where s.sent_at is not null and v_charge.id::text = any (s.transaction_ids::text[]));
      if not v_on_sent then
        update public.pni_transaction
           set amount = v_total, transaction_date = new.appointment_date,
               description = v_desc, updated_at = now()
         where id = v_charge.id;
        return new;
      end if;
      -- On a sent statement: void and re-create below — but never for a paid
      -- ride (its charge stays as it is).
      if v_paid then
        return new;
      end if;
      perform public.pni_transaction_void_or_delete(v_charge.id, 'void',
        'Transportation ride changed after the statement was sent; replaced', v_actor);
    else
      return new;   -- nothing changed
    end if;
  end if;

  -- A paid ride never gets a new charge. A charge voided, removed or written
  -- off before this write already returned above (sixth review); only one the
  -- sync itself just voided (sent statement) is replaced here.
  if v_paid then
    return new;
  end if;

  -- Create (first time, or replacing the one the sync just voided).
  select nullif(btrim(coalesce(r.llc_id, '')), ''),
         nullif(btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), '')
    into v_llc, v_res_name
    from public.resident r where r.id = new.resident_id;
  if v_llc is null then
    raise exception '% has no LLC on their resident record, so the PNI charge for this ride can''t be created. Set the resident''s LLC first, then choose the payer again.',
      coalesce(v_res_name, 'This resident') using errcode = '23514';
  end if;

  insert into public.pni_transaction
    (resident_id, llc_id, txn_type, amount, transaction_date, description, reimbursable, notes, created_by_email)
  values
    (new.resident_id, v_llc, 'purchase', v_total, new.appointment_date, v_desc, true,
     'Created automatically from a backbilled transportation ride.', v_actor)
  returning id into new.pni_transaction_id;

  return new;
end $$;

do $$
declare n int;
begin
  -- 2a. overseer-driven $0 rides: no charge, no driver pay.
  update public.resident_transportation
     set who_pays = 'llc', resident_pay_method = null, driver_pay_amount = 0
   where id in ('6251bfd8-f938-4136-8748-9a8c5d00191b', '83274020-235b-4c14-9ea7-d047a923d26d')
     and status = 'completed'
     and who_pays = 'resident_rp' and resident_pay_method = 'backbill'
     and coalesce(ride_total, 0) = 0
     and driver_pay_amount is null
     and contractor_payment_id is null
     and pni_transaction_id is null;
  get diagnostics n = row_count;
  raise notice 'overseer $0 rides set to company / driver not paid: % of 2', n;

  -- 2b. ride with payer not set: back-bill the resident $150.
  update public.resident_transportation
     set who_pays = 'resident_rp', resident_pay_method = 'backbill'
   where id = 'd305ee43-410d-4058-a65b-9be0591b96a9'
     and status = 'completed'
     and who_pays is null
     and ride_total = 150
     and driver_pay_amount = 50
     and contractor_payment_id is null
     and pni_transaction_id is null;
  get diagnostics n = row_count;
  raise notice 'payer-not-set ride set to back bill $150: % of 1', n;
end $$;
