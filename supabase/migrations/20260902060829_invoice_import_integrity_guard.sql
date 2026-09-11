-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- A billable invoice must know WHO owes it and WHAT PERIOD it covers.
-- Batch MC-OPEN-20260811 saved 6 rows with neither: invisible on the invoice
-- screen (the payer filter has no "unassigned" option) but live in collections,
-- where they created 5 phantom cases worth $32,275.
create or replace function guard_invoice_import_integrity()
returns trigger language plpgsql as $$
begin
  if coalesce(new.is_soft_deleted,false) or new.voided_at is not null
     or new.status = 'void' then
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
end $$;

drop trigger if exists invoice_import_integrity on accounting_invoice;
create trigger invoice_import_integrity
  before insert on accounting_invoice
  for each row execute function guard_invoice_import_integrity();
