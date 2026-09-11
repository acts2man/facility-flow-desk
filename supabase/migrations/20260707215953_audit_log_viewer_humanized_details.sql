-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Helper: flat array [label1, value1, label2, value2, ...] -> ordered jsonb array
-- of {label, value}, dropping any pair whose value is null/blank.
create or replace function public._audit_details(flat text[])
returns jsonb
language sql
immutable
as $h$
  select coalesce(
    jsonb_agg(jsonb_build_object('label', flat[i], 'value', flat[i+1]) order by i),
    null)
  from generate_series(1, array_length(flat,1), 2) as g(i)
  where flat[i+1] is not null and flat[i+1] <> '';
$h$;

create or replace function public.list_audit_log(
  p_date_from     timestamptz default null,
  p_date_to       timestamptz default null,
  p_actor         text        default null,
  p_resident_id   uuid        default null,
  p_entity_type   text        default null,
  p_action        text        default null,
  p_source        text        default null,
  p_search        text        default null,
  p_limit         int         default 50,
  p_offset        int         default 0
)
returns jsonb
language sql
stable
security invoker
set search_path to 'public'
as $fn$
  with filtered as (
    select a.*
    from public.audit_log a
    where (p_date_from   is null or a.occurred_at >= p_date_from)
      and (p_date_to     is null or a.occurred_at <  p_date_to)
      and (p_actor       is null or a.actor_name ilike '%'||p_actor||'%'
                                 or a.actor_email ilike '%'||p_actor||'%')
      and (p_resident_id is null or a.resident_id = p_resident_id::text)
      and (p_entity_type is null or a.entity_type = p_entity_type)
      and (p_action      is null or a.action = p_action)
      and (p_source      is null or a.source = p_source)
      and (p_search      is null or a.notes ilike '%'||p_search||'%'
                                 or a.entity_id ilike '%'||p_search||'%'
                                 or a.ip_address ilike '%'||p_search||'%')
  ),
  page as (
    select f.*,
           (select nullif(trim(coalesce(r.first_name,'')||' '||coalesce(r.last_name,'')),'')
              from public.resident r where r.id::text = f.resident_id) as resident_name,
           case f.entity_type
             when 'accounting_invoice' then
               (select i.number from public.accounting_invoice i where i.id::text = f.entity_id)
             when 'accounting_payment' then
               coalesce(
                 (select nullif(p.reference_number,'') from public.accounting_payment p where p.id::text = f.entity_id),
                 (select '$'||p.amount::text from public.accounting_payment p where p.id::text = f.entity_id))
             else null
           end as entity_label
    from filtered f
    order by f.occurred_at desc
    limit greatest(coalesce(p_limit,50), 1)
    offset greatest(coalesce(p_offset,0), 0)
  ),
  detailed as (
    select pg.*,
      case
        when pg.action not in ('insert','delete') or pg.field_changes is null then null

        when pg.entity_type = 'accounting_payment' then _audit_details(array[
          'Amount',       case when (pg.field_changes->>'amount') is not null then '$'||(pg.field_changes->>'amount') end,
          'Method',       nullif(initcap(replace(coalesce(pg.field_changes->>'method',''),'_',' ')),''),
          'Status',       nullif(initcap(coalesce(pg.field_changes->>'status','')),''),
          'Payment date', pg.field_changes->>'payment_date',
          'Reference',    nullif(pg.field_changes->>'reference_number',''),
          'Invoice',      (select i.number from public.accounting_invoice i where i.id::text = pg.field_changes->>'invoice_id'),
          'Resident',     pg.resident_name,
          'Facility',     (select fc.name from public.facility fc where fc.id::text = pg.field_changes->>'facility_id'),
          'Customer',     (select c.name from public.accounting_customer c where c.id::text = pg.field_changes->>'customer_id'),
          'Payer',        (select coalesce(pa.alias, pa.canonical) from public.payer_alias pa where pa.id::text = pg.field_changes->>'payer_alias_id'),
          'LLC',          nullif(pg.field_changes->>'llc_id',''),
          'Posted by',    nullif(pg.field_changes->>'posted_by_email',''),
          'Notes',        nullif(pg.field_changes->>'notes','')
        ])

        when pg.entity_type = 'accounting_invoice' then _audit_details(array[
          'Invoice #',    nullif(pg.field_changes->>'number',''),
          'Status',       nullif(initcap(coalesce(pg.field_changes->>'status','')),''),
          'Total',        case when (pg.field_changes->>'total') is not null then '$'||(pg.field_changes->>'total') end,
          'Balance',      case when (pg.field_changes->>'balance') is not null then '$'||(pg.field_changes->>'balance') end,
          'Due date',     nullif(pg.field_changes->>'due_date',''),
          'Resident',     pg.resident_name,
          'Facility',     (select fc.name from public.facility fc where fc.id::text = pg.field_changes->>'facility_id'),
          'Payer',        (select coalesce(pa.alias, pa.canonical) from public.payer_alias pa where pa.id::text = pg.field_changes->>'payer_alias_id'),
          'LLC',          nullif(pg.field_changes->>'llc_id','')
        ])

        when pg.entity_type = 'billing_profile' then _audit_details(array[
          'Resident',     pg.resident_name,
          'Payer',        (select coalesce(pa.alias, pa.canonical) from public.payer_alias pa where pa.id::text = pg.field_changes->>'payer_alias_id'),
          'Rate',         case when (pg.field_changes->>'rate_amount') is not null then '$'||(pg.field_changes->>'rate_amount') end,
          'Billing type', nullif(initcap(replace(coalesce(pg.field_changes->>'billing_type',''),'_',' ')),''),
          'Status',       nullif(initcap(coalesce(pg.field_changes->>'status','')),''),
          'Recurring',    case when pg.field_changes->>'recurring_enabled' = 'true' then 'On'
                               when pg.field_changes->>'recurring_enabled' = 'false' then 'Off' end,
          'Next invoice', nullif(pg.field_changes->>'next_invoice_date','')
        ])

        when pg.entity_type = 'resident' then _audit_details(array[
          'Name',         nullif(trim(coalesce(pg.field_changes->>'first_name','')||' '||coalesce(pg.field_changes->>'last_name','')),''),
          'Status',       nullif(initcap(coalesce(pg.field_changes->>'status','')),''),
          'Room',         nullif(pg.field_changes->>'room_number',''),
          'Admit date',   nullif(pg.field_changes->>'admission_date','')
        ])

        else null
      end as details
    from page pg
  )
  select jsonb_build_object(
    'total_count', (select count(*) from filtered),
    'rows', coalesce(jsonb_agg(to_jsonb(detailed) order by detailed.occurred_at desc), '[]'::jsonb)
  )
  from detailed;
$fn$;
