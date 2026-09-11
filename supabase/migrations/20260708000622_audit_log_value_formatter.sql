-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Universal value formatter for audit displays: resolves IDs to names, formats
-- dates/timestamps (Pacific), booleans, and money. Returns null for empty input.
create or replace function public._audit_val(p_key text, p_val text)
returns text
language plpgsql
stable
set search_path to 'public'
as $v$
declare r text;
begin
  if p_val is null or p_val = '' then return null; end if;

  -- ID fields -> human names (keyed by field name)
  if p_key in ('resident_id') then
    return (select nullif(trim(coalesce(first_name,'')||' '||coalesce(last_name,'')),'')
              from resident where id::text = p_val);
  elsif p_key in ('assigned_facility_id','facility_id') then
    return (select name from facility where id::text = p_val);
  elsif p_key in ('assigned_bed_id','bed_id') then
    return (select bed_label from bed where id::text = p_val);
  elsif p_key in ('assigned_room_id','room_id') then
    return (select 'Room '||room_number from room where id::text = p_val);
  elsif p_key in ('llc_id') then
    return (select name from llc where id::text = p_val);
  elsif p_key in ('payer_alias_id') then
    return (select coalesce(alias, canonical) from payer_alias where id::text = p_val);
  elsif p_key in ('invoice_id','applied_to_invoice_id') then
    return (select number from accounting_invoice where id::text = p_val);
  elsif p_key in ('customer_id') then
    return (select name from accounting_customer where id::text = p_val);
  end if;

  -- Type-based formatting by value shape
  if p_val ~ '^\d{4}-\d{2}-\d{2}$' then
    return to_char(p_val::date, 'FMMon DD, YYYY');
  elsif p_val ~ '^\d{4}-\d{2}-\d{2}T' then
    return to_char((p_val::timestamptz at time zone 'America/Los_Angeles'),
                   'FMMon DD, YYYY, FMHH12:MI AM');
  elsif p_val = 'true' then return 'Yes';
  elsif p_val = 'false' then return 'No';
  elsif p_key ~ '(amount|total|balance|rate)' and p_val ~ '^-?\d+(\.\d+)?$' then
    return '$'||to_char(p_val::numeric, 'FM999,999,990.00');
  end if;

  -- Last resort: if it's still a raw UUID, shorten it rather than show the code
  if p_val ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-' then
    return 'ref …'||right(p_val, 6);
  end if;

  return p_val;
end;
$v$;

-- Friendly label for a field key: overrides for the nice ones, sentence-case fallback.
create or replace function public._audit_label(p_key text)
returns text
language sql
immutable
as $l$
  select case p_key
    when 'assigned_bed_id'       then 'Bed'
    when 'assigned_room_id'      then 'Room'
    when 'assigned_facility_id'  then 'Facility'
    when 'llc_id'                then 'LLC'
    when 'payer_alias_id'        then 'Payer'
    when 'invoice_id'            then 'Invoice'
    when 'customer_id'           then 'Customer'
    when 'responsible_party_name'         then 'Responsible party'
    when 'responsible_party_email'        then 'Responsible party email'
    when 'responsible_party_phone'        then 'Responsible party phone'
    when 'responsible_party_relationship' then 'Responsible party relationship'
    when 'wrap_packet_submitted'    then 'Wrap packet submitted'
    when 'wrap_packet_submitted_at' then 'Wrap packet submitted at'
    when 'wrap_packet_submitted_by' then 'Wrap packet submitted by'
    when 'wrap_packet_resolved_at'  then 'Wrap packet resolved at'
    when 'wrap_packet_resolved_by'  then 'Wrap packet resolved by'
    when 'rate_amount'  then 'Rate'
    when 'move_in_date' then 'Move-in date'
    else upper(left(replace(p_key,'_',' '),1)) || substr(replace(p_key,'_',' '),2)
  end;
$l$;

-- Humanize an UPDATE diff ({field:{old,new}}) into an ordered {label,value} array.
-- Empty-before shows just the new value; cleared fields say so; else "old → new".
create or replace function public._audit_update_details(p_changes jsonb)
returns jsonb
language sql
stable
set search_path to 'public'
as $u$
  select jsonb_agg(entry order by ord)
  from (
    select row_number() over () as ord,
      jsonb_build_object(
        '_label', _audit_label(e.key),
        '_value',
        case
          when (e.value->>'old') is null or e.value->>'old' = ''
            then _audit_val(e.key, e.value->>'new')
          when (e.value->>'new') is null or e.value->>'new' = ''
            then 'cleared' || coalesce(' (was '||_audit_val(e.key, e.value->>'old')||')','')
          else coalesce(_audit_val(e.key, e.value->>'old'),'—') || ' → '
               || coalesce(_audit_val(e.key, e.value->>'new'),'—')
        end
      ) as entry_raw,
      e.key
    from jsonb_each(p_changes) as e
    where e.key <> 'updated_at'
  ) s
  cross join lateral (
    select jsonb_build_object('label', s.entry_raw->>'_label', 'value', s.entry_raw->>'_value') as entry
  ) x
  where s.entry_raw->>'_value' is not null and s.entry_raw->>'_value' <> '';
$u$;
