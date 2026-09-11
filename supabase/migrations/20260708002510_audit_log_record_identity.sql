-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Resolve a record's stable identifying facts (from its current row) into a
-- {label,value} array, so every audit row names the specific record + its worth,
-- not just what changed. Used to prefix update/no-op rows.
create or replace function public._audit_identity(p_entity_type text, p_entity_id text, p_resident_name text)
returns jsonb
language plpgsql
stable
set search_path to 'public'
as $id$
declare arr text[];
begin
  if p_entity_id is null then return null; end if;

  if p_entity_type = 'accounting_invoice' then
    select array[
      'Invoice #',  i.number,
      'Amount',     _audit_money(i.total::text),
      'Balance',    _audit_money(i.balance::text),
      'Status',     nullif(initcap(i.status),''),
      'Resident',   p_resident_name,
      'Payer',      (select coalesce(pa.alias, pa.canonical) from payer_alias pa where pa.id = i.payer_alias_id),
      'Facility',   (select f.name from facility f where f.id = i.facility_id),
      'Period',     case when i.period_start is not null
                         then to_char(i.period_start,'FMMon DD') || ' – ' || to_char(i.period_end,'FMMon DD, YYYY') end
    ] into arr
    from accounting_invoice i where i.id::text = p_entity_id;

  elsif p_entity_type = 'accounting_payment' then
    select array[
      'Payment',    coalesce(nullif(pm.reference_number,''), 'payment'),
      'Amount',     _audit_money(pm.amount::text),
      'Method',     nullif(initcap(replace(coalesce(pm.method,''),'_',' ')),''),
      'Applied to invoice', (select i.number from accounting_invoice i where i.id = pm.invoice_id),
      'Resident',   p_resident_name,
      'Payer',      (select coalesce(pa.alias, pa.canonical) from payer_alias pa where pa.id = pm.payer_alias_id),
      'Payment date', case when pm.payment_date is not null then to_char(pm.payment_date,'FMMon DD, YYYY') end
    ] into arr
    from accounting_payment pm where pm.id::text = p_entity_id;

  elsif p_entity_type = 'billing_profile' then
    select array[
      'Resident',   p_resident_name,
      'Payer',      (select coalesce(pa.alias, pa.canonical) from payer_alias pa where pa.id = bp.payer_alias_id),
      'Rate',       _audit_money(bp.rate_amount::text),
      'Status',     nullif(initcap(bp.status),'')
    ] into arr
    from billing_profile bp where bp.id::text = p_entity_id;

  elsif p_entity_type = 'resident' then
    select array[
      'Resident',   coalesce(p_resident_name, nullif(trim(coalesce(r.first_name,'')||' '||coalesce(r.last_name,'')),'')),
      'Status',     nullif(initcap(r.status),''),
      'Facility',   (select f.name from facility f where f.id = r.assigned_facility_id)
    ] into arr
    from resident r where r.id::text = p_entity_id;

  else
    return null;
  end if;

  return _audit_details(arr);
end;
$id$;
