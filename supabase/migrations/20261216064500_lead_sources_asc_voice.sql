-- Lead Source list: add two outside placement companies,
-- 'A Senior Connection (ASC)' and 'A Voice for Seniors'.
--
-- Before this they could only be entered as "Other" with a typed name. Both are
-- outside companies that refer leads and are paid a placement fee, so they go in
-- the outside-company group everywhere the list is defined:
--
--   1. lead_source_check is replaced by a strict SUPERSET of itself (adds only
--      the two new values). Every value it allowed before is still allowed, so
--      no existing row can fail the new check.
--   2. lead_intake_required() (BEFORE INSERT on lead): the same body as live
--      (read 2026-12-16), with the two values added to v_outside.
--   3. placement_payout_rule(): the same body as live, with the two values added
--      to the outside-company list. A placement from either now gets the
--      outside-fee rule ($300 split between the internal agents, plus a line for
--      the outside company), exactly like Pearl's Placements or APFM.
--
-- Mirrors LEAD_SOURCE_OPTIONS in src/lib/leadCardFields.js; leadIntakeRequired.test.js
-- and placementPayouts.test.js read the NEWEST migration that defines each of
-- these and fail on drift. No row is changed; no table, policy or grant is added.

alter table public.lead drop constraint if exists lead_source_check;
alter table public.lead add constraint lead_source_check check (
  source is null or source = any (array[
    'referral', 'website', 'agency', 'walk_in', 'APFM', 'Caring.com',
    'Caseworker', 'Family', 'Self', 'other',
    'MasterCare', 'Pearl''s Placements', 'All About Seniors',
    'My Heart for Seniors (Judith)',
    'Care First',
    'A Senior Connection (ASC)', 'A Voice for Seniors'
  ])
);

create or replace function public.lead_intake_required()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_no_fee  constant text[] := array['MasterCare', 'Self', 'walk_in'];
  v_outside constant text[] := array['Pearl''s Placements', 'All About Seniors', 'My Heart for Seniors (Judith)', 'A Senior Connection (ASC)', 'A Voice for Seniors', 'APFM', 'Caring.com', 'Care First', 'other'];
begin
  if NEW.source is null or btrim(NEW.source) = '' then
    raise exception 'A new lead needs a Source.'
      using errcode = 'check_violation', hint = 'lead_source_required';
  end if;
  if not (NEW.source = any (v_no_fee) or NEW.source = any (v_outside)) then
    raise exception 'Source "%" cannot be chosen on a new lead.', NEW.source
      using errcode = 'check_violation', hint = 'lead_source_not_allowed';
  end if;

  if NEW.source = any (v_outside) then
    if not NEW.using_agent then
      raise exception 'An outside-company source (%) means using an outside company; using_agent must be true.', NEW.source
        using errcode = 'check_violation', hint = 'lead_outside_requires_agent';
    end if;
  elsif NEW.using_agent or NEW.agent_payment_type is not null or NEW.agent_payment_amount is not null then
    raise exception 'A no-fee source (%) cannot carry outside-company fee fields.', NEW.source
      using errcode = 'check_violation', hint = 'lead_no_fee_source';
  end if;

  if NEW.payer_alias_id is null and not coalesce(NEW.payer_not_known, false) then
    raise exception 'A new lead needs a Primary Payer, or "Not known yet".'
      using errcode = 'check_violation', hint = 'lead_payer_required';
  end if;

  return NEW;
end;
$fn$;

revoke all on function public.lead_intake_required() from public, anon;

create or replace function public.placement_payout_rule(p_source text, p_using_agent boolean)
returns text language sql immutable set search_path = public as $fn$
  select case
    when p_source is null or btrim(p_source) = '' then 'needs_review'
    when p_source = any (array['MasterCare', 'Self', 'walk_in'])
      then case when coalesce(p_using_agent, false) then 'needs_review' else 'no_outside_fee' end
    when p_source = any (array['Pearl''s Placements', 'All About Seniors', 'My Heart for Seniors (Judith)',
                               'A Senior Connection (ASC)', 'A Voice for Seniors',
                               'APFM', 'Caring.com', 'Care First', 'other'])
      then 'outside_fee'
    else 'needs_review'
  end
$fn$;

notify pgrst, 'reload schema';
