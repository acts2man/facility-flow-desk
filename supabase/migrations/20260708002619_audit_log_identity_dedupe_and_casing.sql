-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- Fix acronym casing (ACH etc.) and dedupe identity entries whose label also
-- appears in the change list (keep the change line — it's the informative one).

-- Casing helper: initcap but preserve known acronyms.
create or replace function public._audit_nice(p text)
returns text language sql immutable as $n$
  select case
    when p is null or p = '' then null
    when lower(p) = 'ach' then 'ACH'
    when lower(p) = 'eft' then 'EFT'
    when lower(p) = 'llc' then 'LLC'
    else initcap(replace(p,'_',' '))
  end;
$n$;

-- Dedupe: given identity array and change array, drop identity entries whose
-- label matches a change label, then concatenate identity ++ changes.
create or replace function public._audit_merge(p_identity jsonb, p_changes jsonb)
returns jsonb
language sql
immutable
as $m$
  with ch as (
    select coalesce(p_changes,'[]'::jsonb) as arr
  ),
  change_labels as (
    select array_agg(e->>'label') as labels
    from jsonb_array_elements(coalesce(p_changes,'[]'::jsonb)) e
  ),
  kept_identity as (
    select coalesce(jsonb_agg(e), '[]'::jsonb) as arr
    from jsonb_array_elements(coalesce(p_identity,'[]'::jsonb)) e,
         change_labels cl
    where cl.labels is null or not ((e->>'label') = any(cl.labels))
  )
  select (select arr from kept_identity) || (select arr from ch);
$m$;
