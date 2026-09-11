-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function public.guard_invoice_import_integrity()
returns trigger
language plpgsql
as $$
begin
  -- Skip deleted / voided rows.
  if coalesce(new.is_soft_deleted,false) or new.voided_at is not null
     or new.status = 'void' then
    return new;
  end if;

  -- Skip DRAFT rows. claim_invoice_number() reserves a number by inserting a
  -- bare draft (no payer, no period) and the caller fills it in on the next
  -- update. Blocking the draft blocks every manual invoice, credit memo,
  -- write-off and late fee in the app.
  if new.status = 'draft' then
    return new;
  end if;

  -- Credit memos and write-offs are documents issued against an invoice.
  -- They carry no billing period of their own.
  if new.invoice_type in ('credit_memo','write_off')
     or new.status in ('credit_memo','write_off') then
    return new;
  end if;

  if new.payer_alias_id is null then
    raise exception
      'Invoice % has no payer. Every billable invoice needs one, or it is invisible on screen but still counted by collections.',
      coalesce(new.number,'(unnumbered)')
      using errcode = '23514';
  end if;

  if new.period_start is null or new.period_end is null then
    raise exception
      'Invoice % has no billing period. Without one it cannot be grouped, aged, or matched to a remittance line.',
      coalesce(new.number,'(unnumbered)')
      using errcode = '23514';
  end if;

  return new;
end
$$;

notify pgrst, 'reload schema';
