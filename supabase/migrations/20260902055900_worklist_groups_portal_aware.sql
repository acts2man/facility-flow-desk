-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create or replace function get_collections_worklist_groups(
  p_work_date date default null
)
returns table (
  group_key text, group_label text, recipient_email text, has_email boolean,
  contact_channel text, portal_url text, portal_label text,
  payer_names text[], llc_names text[], residents text[],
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
  left join billing_profile    bp_c on bp_c.resident_id = cc.resident_id
                                   and bp_c.payer_alias_id = cc.payer_alias_id
  left join payer_alias        pa0  on pa0.id = coalesce(cc.payer_alias_id, ai.payer_alias_id)
  where w.work_date = coalesce(p_work_date, (now() at time zone 'America/Los_Angeles')::date)
    and w.status = 'open'
    and w.collection_case_id is not null
)
select
  case when i.recipient <> '' then 'email:'||i.recipient
       else 'payer:'||coalesce(i.payer_alias_id::text,'unknown') end,
  case when i.recipient <> '' then i.recipient
       when i.is_portal      then coalesce(max(pa.alias),'Unknown payer')||' - portal submission'
       else coalesce(max(pa.alias),'Unknown payer')||' - no email on file' end,
  nullif(i.recipient,''),
  (i.recipient <> ''),
  -- 'email' = send it. 'portal' = log into their system, no email exists.
  -- 'none'  = a real gap someone must fill in.
  case when i.recipient <> '' then 'email'
       when i.is_portal      then 'portal'
       else 'none' end,
  max(i.portal_url), max(i.portal_label),
  array_agg(distinct pa.alias) filter (where pa.alias is not null),
  array_agg(distinct l.name)   filter (where l.name is not null),
  array_agg(distinct (r.first_name||' '||r.last_name)) filter (where r.id is not null),
  count(*)::int, sum(i.amount),
  array_agg(distinct i.section), array_agg(distinct i.track),
  array_agg(i.item_id),
  array_agg(i.invoice_id) filter (where i.invoice_id is not null),
  array_agg(distinct i.collection_case_id),
  count(*) filter (where i.last_attempt_date is null)::int,
  min(i.due_date)
from items i
left join payer_alias pa on pa.id = i.payer_alias_id
left join resident    r  on r.id  = i.resident_id
left join llc         l  on l.llc_id = i.llc_id
group by i.recipient, i.payer_alias_id, i.is_portal
order by count(*) desc, sum(i.amount) desc;
$$;

grant execute on function get_collections_worklist_groups(date) to authenticated;
