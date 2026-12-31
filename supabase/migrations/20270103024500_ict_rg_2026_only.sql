-- Intercompany transfer for resident R.G. (#15, LLC-0012 Vita Bella -> LLC-0001 Abounding Peace):
-- change the amount from $31,116.13 (Aug 2024 - Jun 2026, from old QuickBooks notes) to $7,000.00,
-- the 2026 part still owed. Leadership decision 2026-12-30.
--
-- How $7,000.00 is reached (read from the live bank lines 2026-12-30):
--   seven $1,400.00 rent deposits into the Vita Bella account, 2026-01-02 .. 2026-07-02 = $9,800.00
--   less two $1,400.00 transfers Vita Bella already sent to Abounding Peace on 2026-08-13 = $2,800.00
--   = $7,000.00. The 2024-2025 part (about $22,716.13) is not being moved.
--
-- Guarded: changes only that one row, only while it is still pending at $31,116.13 with no payment.
-- Writes intercompany_transfer and billing_audit_log only. No trigger on intercompany_transfer fires
-- on amount / reason / reference, so no task is created or changed.

do $$
declare
  v_row public.intercompany_transfer%rowtype;
begin
  select * into v_row from public.intercompany_transfer
   where id = '938c3b8b-3bab-4e6b-8b94-242fc1d46b73'
     and status = 'pending' and amount = 31116.13 and confirmed_payment_id is null
   for update;
  if not found then
    raise notice 'ict_rg_2026_only: transfer is not pending at $31,116.13; nothing changed';
    return;
  end if;

  update public.intercompany_transfer
     set amount = 7000.00,
         reference = 'ICT 2026 rent deposited to Vita Bella (Jan-Jul 2026, less 8/13 transfers)',
         reason = 'Changed to 2026 only (Leadership, 2026-12-30). Seven $1,400.00 rent deposits reached the '
               || 'Vita Bella account from 01/02/2026 to 07/02/2026 ($9,800.00). Vita Bella already sent '
               || '$2,800.00 of it to Abounding Peace on 08/13/2026 (two $1,400.00 transfers), leaving '
               || '$7,000.00 to move. The resident lives at #15 Abounding Peace, so LLC-0001 earned it. '
               || 'The 2024-2025 deposits from the old QuickBooks notes (earlier figure $31,116.13) are not '
               || 'being moved. Earlier reason: ' || coalesce(v_row.reason, '')
   where id = v_row.id;

  insert into public.billing_audit_log (resident_id, entity_type, entity_id, action, notes, performed_by, performed_at)
  values
    (v_row.resident_id::text, 'IntercompanyTransfer', v_row.id::text, 'intercompany_transfer_amount_changed',
     'Amount $31,116.13 -> $7,000.00 (2026 only: $9,800.00 deposited Jan-Jul 2026 less $2,800.00 sent 08/13/2026). '
       || '2024-2025 part not moved.',
     'System', now());
end;
$$;
