-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
comment on column accounting_payment.cascaded_from_payment_id is
  'Set when this row is one PART of a single larger payment split across
   invoices — either by cascade_payment_to_oldest() (excess walking backward
   through the oldest unpaid) or by record_portal_payment() (a payer choosing
   specific invoices). Points at the payment the money actually arrived as, so
   one bank deposit still reconciles to one figure.';

-- One card charge, several invoices, recorded atomically.
--
-- WHY AN RPC AND NOT ROWS FROM THE PORTAL
-- The portal takes ONE amount from Stripe and may need to land it across
-- several invoices. Written client-side that is several inserts that can
-- half-succeed, leaving a charge taken and only some invoices credited. Here it
-- is one transaction: either every invoice is credited or none is, and the
-- allocations must sum to the charge or the whole thing is refused.
create or replace function record_portal_payment(
  p_allocations jsonb,          -- [{"invoice_id":"...","amount":123.45}, ...]
  p_total       numeric,        -- what Stripe actually captured
  p_method      text default 'card',
  p_reference   text default null,
  p_payment_date date default null,
  p_notes       text default null,
  p_dry_run     boolean default true
)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_date date := coalesce(p_payment_date, (now() at time zone 'America/Los_Angeles')::date);
  a jsonb; inv record; v_sum numeric := 0; v_n int := 0;
  v_parent uuid; v_first boolean := true; v_pay_id uuid;
  v_resident uuid; v_payer uuid; v_out jsonb := '[]'::jsonb;
begin
  if p_allocations is null or jsonb_array_length(p_allocations) = 0 then
    raise exception 'No invoices were selected';
  end if;

  -- Validate everything BEFORE writing anything.
  for a in select * from jsonb_array_elements(p_allocations) loop
    select ai.* into inv from accounting_invoice ai where ai.id = (a->>'invoice_id')::uuid;
    if not found then raise exception 'Invoice % not found', a->>'invoice_id'; end if;
    if coalesce(inv.is_soft_deleted,false) or inv.voided_at is not null or inv.status = 'void' then
      raise exception 'Invoice % is void and cannot be paid', coalesce(inv.number,'(unnumbered)'); end if;
    if (a->>'amount')::numeric <= 0 then
      raise exception 'Amount for invoice % must be greater than zero', coalesce(inv.number,'(unnumbered)'); end if;
    if (a->>'amount')::numeric > coalesce(inv.balance,0) + 0.005 then
      raise exception 'Cannot pay % against invoice % — only % is owed',
        to_char((a->>'amount')::numeric,'FM999,999,990.00'),
        coalesce(inv.number,'(unnumbered)'),
        to_char(coalesce(inv.balance,0),'FM999,999,990.00'); end if;

    -- One payer, one resident. A single charge must never straddle two payers:
    -- a family member paying a Private Pay balance cannot also settle a Kaiser
    -- claim, and the two must stay separately reconcilable.
    if v_resident is null then v_resident := inv.resident_id; v_payer := inv.payer_alias_id;
    elsif v_resident is distinct from inv.resident_id or v_payer is distinct from inv.payer_alias_id then
      raise exception 'All selected invoices must belong to the same resident and payer';
    end if;

    v_sum := v_sum + (a->>'amount')::numeric;
    v_n := v_n + 1;
  end loop;

  if abs(v_sum - p_total) > 0.01 then
    raise exception 'The selected invoices total % but the payment is % — these must match',
      to_char(v_sum,'FM999,999,990.00'), to_char(p_total,'FM999,999,990.00');
  end if;

  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'invoices', v_n,
      'total', v_sum, 'resident_id', v_resident, 'payer_alias_id', v_payer);
  end if;

  for a in select * from jsonb_array_elements(p_allocations) loop
    select ai.* into inv from accounting_invoice ai where ai.id = (a->>'invoice_id')::uuid;

    insert into accounting_payment
      (llc_id, facility_id, invoice_id, resident_id, payer_alias_id, amount, payment_date,
       method, reference_number, status, notes,
       cascaded_from_payment_id, posted_by_email)
    values (inv.llc_id, inv.facility_id, inv.id, inv.resident_id, inv.payer_alias_id,
            (a->>'amount')::numeric, v_date, coalesce(p_method,'card'), p_reference, 'completed',
            coalesce(nullif(btrim(p_notes),''),
              'Paid online. ' || case when v_n = 1 then 'Single invoice.'
                                      else 'One payment of $'||to_char(p_total,'FM999,999,990.00')
                                           ||' across '||v_n||' invoices chosen by the payer.' end),
            -- Every row after the first points at the first, so the bank
            -- deposit still reconciles to one figure.
            case when v_first then null else v_parent end,
            'pay-portal')
    returning id into v_pay_id;

    if v_first then v_parent := v_pay_id; v_first := false; end if;

    v_out := v_out || jsonb_build_object('invoice_id', inv.id, 'invoice_number', inv.number,
      'amount', (a->>'amount')::numeric, 'payment_id', v_pay_id);
  end loop;

  return jsonb_build_object('ok', true, 'dry_run', false, 'invoices', v_n,
    'total', v_sum, 'parent_payment_id', v_parent, 'allocations', v_out);
end $$;

grant execute on function record_portal_payment(jsonb, numeric, text, text, date, text, boolean) to authenticated, service_role;
