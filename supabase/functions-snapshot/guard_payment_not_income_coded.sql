CREATE OR REPLACE FUNCTION public.guard_payment_not_income_coded()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  if NEW.bank_transaction_id is not null then
    if exists (
      select 1 from bank_transaction b
      where b.id = NEW.bank_transaction_id
        and ( b.status = 'coded'
              or exists (select 1 from transaction_allocation a
                         where a.bank_transaction_id = b.id) )
    ) then
      raise exception 'This deposit is already coded and cannot also be matched to invoices.';
    end if;
  end if;
  return NEW;
end; $function$
