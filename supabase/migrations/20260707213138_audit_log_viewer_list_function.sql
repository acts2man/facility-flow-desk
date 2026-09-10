-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Phase 4: server-side list function for the audit-log viewer.
-- SECURITY INVOKER so the caller's RLS (_can_read_audit_log) still governs access.
-- Server-side filtering + pagination + resident-name / entity-label resolution.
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
  )
  select jsonb_build_object(
    'total_count', (select count(*) from filtered),
    'rows', coalesce(jsonb_agg(to_jsonb(page) order by page.occurred_at desc), '[]'::jsonb)
  )
  from page;
$fn$;

grant execute on function public.list_audit_log(
  timestamptz, timestamptz, text, uuid, text, text, text, text, int, int
) to authenticated;
