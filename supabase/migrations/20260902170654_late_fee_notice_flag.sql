-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- run_late_fees queues the revised invoice for resend, but the resend used the
-- ordinary "please find attached invoice" wording. A payer would get a second
-- copy of the same invoice, $100 higher, with nothing saying it was past due or
-- that a fee had been added. That is worse than sending nothing.
--
-- This flag tells the sender to use past-due wording for that one send.
alter table accounting_invoice
  add column if not exists pending_past_due_notice boolean not null default false;

comment on column accounting_invoice.pending_past_due_notice is
  'Set by run_late_fees when a late fee is applied. The next send uses past-due
   wording (fee added, new balance) instead of the ordinary invoice wording,
   and clears the flag. Never set by hand.';

create or replace function run_late_fees(
  p_run_date date default null, p_dry_run boolean default true
)
returns jsonb language plpgsql security definer as $$
declare
  v_run date := coalesce(p_run_date, (now() at time zone 'America/Los_Angeles')::date);
  v_effective_from date;
  inv record; prof billing_profile%rowtype;
  v_grace int; v_fee numeric; v_cutoff date;
  v_applied int := 0; v_skipped int := 0; v_out jsonb := '[]'::jsonb;
begin
  select coalesce(nullif(value,'')::date,'2026-10-04'::date) into v_effective_from
    from app_config where key = 'late_fee_effective_from';
  if v_effective_from is null then v_effective_from := '2026-10-04'::date; end if;

  for inv in
    select ai.* from accounting_invoice ai
    join payer_alias pa on pa.id = ai.payer_alias_id
    where ai.status in ('open','overdue')
      and coalesce(ai.late_fee_applied,false) = false
      and ai.due_date is not null and ai.billing_profile_id is not null
      and coalesce(ai.is_soft_deleted,false) = false and ai.voided_at is null
      and ai.due_date >= v_effective_from
      and pa.collections_track = 'private_pay'
  loop
    select * into prof from billing_profile where id = inv.billing_profile_id;
    if not found or not coalesce(prof.late_fee_enabled,false) then
      v_skipped := v_skipped + 1; continue; end if;

    v_grace  := coalesce(prof.grace_period_days, 5);
    v_fee    := coalesce(prof.late_fee_amount, 100);
    v_cutoff := inv.due_date + v_grace;
    if v_run <= v_cutoff then v_skipped := v_skipped + 1; continue; end if;

    if not p_dry_run then
      insert into invoice_line_item
        (invoice_id, resident_id, description, charge_type, quantity, unit_price, amount, period_start, period_end)
      values (inv.id, inv.resident_id, 'Late Fee', 'other', 1, v_fee, v_fee, inv.period_start, inv.period_end);
      update accounting_invoice set
        subtotal = coalesce(subtotal,0) + v_fee,
        total    = coalesce(total,0) + v_fee,
        balance  = coalesce(balance,0) + v_fee,
        late_fee_applied = true,
        pending_past_due_notice = true,
        delivery_status = 'queued',
        scheduled_send_at = now() + interval '15 minutes',
        last_edited_at = now()
      where id = inv.id;
    end if;

    v_applied := v_applied + 1;
    v_out := v_out || jsonb_build_object('invoice_number', inv.number,
      'due_date', inv.due_date, 'late_fee', v_fee, 'new_total', coalesce(inv.total,0) + v_fee);
  end loop;

  return jsonb_build_object('run_date', to_char(v_run,'YYYY-MM-DD'),
    'effective_from', to_char(v_effective_from,'YYYY-MM-DD'),
    'dry_run', p_dry_run, 'applied', v_applied, 'skipped', v_skipped, 'details', v_out);
end $$;
