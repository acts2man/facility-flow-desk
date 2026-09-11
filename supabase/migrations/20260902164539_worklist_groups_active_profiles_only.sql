-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function get_collections_worklist_groups(
  p_work_date date default null
)
returns table (
  group_key text, group_label text, recipient_email text, has_email boolean,
  contact_channel text, portal_url text, portal_label text,
  org_key text, org_name text, org_type text,
  payer_names text[], llc_names text[], residents text[], recipient_emails text[],
  item_count int, total_amount numeric, sections text[], tracks text[],
  worklist_item_ids uuid[], invoice_ids uuid[], case_ids uuid[],
  never_contacted int, oldest_due_date date
)
language sql stable security definer as $$
with items as (
  select w.id as item_id, w.section, w.track, w.amount,
         w.collection_case_id, w.invoice_id,
         coalesce(cc.resident_id, ai.resident_id)       as resident_id,
         coalesce(cc.llc_id, ai.llc_id)                 as llc_id,
         coalesce(cc.payer_alias_id, ai.payer_alias_id) as payer_alias_id,
         cc.last_attempt_date,
         coalesce(cc.oldest_due_date, ai.due_date)      as due_date,
         coalesce(pa0.requires_manual_portal_upload,false) as is_portal,
         pa0.portal_url, pa0.portal_label,
         lower(trim(coalesce(
           nullif(trim(ai.delivery_email),''),
           nullif(trim(bp_i.billing_contact_email),''),
           nullif(trim(bp_i.payer_email),''),
           nullif(trim(bp_c.billing_contact_email),''),
           nullif(trim(bp_c.payer_email),''),
           nullif(trim(pa0.invoice_email),''),
           ''
         ))) as recipient
  from collections_worklist_item w
  left join collection_case    cc   on cc.id = w.collection_case_id
  left join accounting_invoice ai   on ai.id = w.invoice_id
  left join billing_profile    bp_i on bp_i.id = ai.billing_profile_id
  -- ACTIVE profiles only. A retired profile (Edward Harrison's pre-2026 one,
  -- ended 2025-12-31, still holding 7 historical invoices) is correct data,
  -- not a duplicate — but counting it here split one case across two recipient
  -- groups and produced a "merged away" warning about nothing.
  left join lateral (
    select b.* from billing_profile b
     where b.resident_id = cc.resident_id
       and b.payer_alias_id = cc.payer_alias_id
       and coalesce(b.billing_active, true)
       and coalesce(b.status,'active') <> 'inactive'
     order by b.created_at desc limit 1
  ) bp_c on true
  left join payer_alias pa0 on pa0.id = coalesce(cc.payer_alias_id, ai.payer_alias_id)
  where w.work_date = coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date)
    and w.status = 'open'
    and w.collection_case_id is not null
),
tagged as (
  select i.*, bo.name as org_nm, bo.org_type as org_ty, bo.domain as org_dom,
         case
           when bo.domain is not null and bo.group_together then 'org:'||bo.domain
           when i.recipient <> ''                            then 'email:'||i.recipient
           else 'payer:'||coalesce(i.payer_alias_id::text,'unknown')
         end as grp,
         case when bo.domain is not null and bo.group_together then ''
              else i.recipient end as grp_email
  from items i
  left join billing_org bo on bo.domain = split_part(i.recipient,'@',2) and i.recipient <> ''
)
select
  t.grp,
  case when t.org_nm is not null    then t.org_nm
       when t.grp_email <> ''       then t.grp_email
       when bool_or(t.is_portal)    then coalesce(max(pa.alias),'Unknown payer')||' - portal submission'
       else coalesce(max(pa.alias),'Unknown payer')||' - no email on file' end,
  nullif(max(t.recipient),''),
  bool_or(t.recipient <> ''),
  case when bool_or(t.recipient <> '') then 'email'
       when bool_or(t.is_portal)       then 'portal'
       else 'none' end,
  max(t.portal_url), max(t.portal_label),
  t.org_dom, t.org_nm, t.org_ty,
  array_agg(distinct pa.alias) filter (where pa.alias is not null),
  array_agg(distinct l.name)   filter (where l.name is not null),
  array_agg(distinct (r.first_name||' '||r.last_name)) filter (where r.id is not null),
  array_agg(distinct t.recipient) filter (where t.recipient <> ''),
  count(*)::int, sum(t.amount),
  array_agg(distinct t.section), array_agg(distinct t.track),
  array_agg(t.item_id),
  array_agg(t.invoice_id) filter (where t.invoice_id is not null),
  array_agg(distinct t.collection_case_id),
  count(*) filter (where t.last_attempt_date is null)::int,
  min(t.due_date)
from tagged t
left join payer_alias pa on pa.id = t.payer_alias_id
left join resident    r  on r.id  = t.resident_id
left join llc         l  on l.llc_id = t.llc_id
group by t.grp, t.grp_email, t.org_dom, t.org_nm, t.org_ty
order by count(*) desc, sum(t.amount) desc;
$$;

grant execute on function get_collections_worklist_groups(date) to authenticated;
