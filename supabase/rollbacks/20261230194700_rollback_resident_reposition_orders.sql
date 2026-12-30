-- Rollback for 20261230194700_resident_reposition_orders.sql. Run by hand only, on the owner's go.
-- Removes the triggers and functions and puts back the old 'bedridden' carry-over name. The two tables and the two catalog flags
-- are KEPT (they hold history and residents may carry the flags); drop them in a separate, reviewed step if ever needed.
set local lock_timeout = '3s';
drop trigger if exists trg_resident_health_flag_care_order on public.resident_health_flag;
drop trigger if exists trg_pre_assessment_care_rate on public.pre_assessment;
drop trigger if exists trg_in_person_assessment_care_rate on public.in_person_assessment;
drop function if exists public.care_order_on_flag_change();
drop function if exists public.lead_care_rate_on_pre_assessment();
drop function if exists public.lead_care_rate_on_in_person();
drop function if exists public.lead_care_rate__raise(uuid);
drop function if exists public.care_order_read(uuid);
drop function if exists public.care_review_answer(uuid, text, text);
drop function if exists public.care_hospice_answer(uuid, text, text);
drop function if exists public.care_order_end(uuid, text);
drop function if exists public.care_order__flag_added(uuid, text);
drop function if exists public.care_order__flag_removed(uuid, text);
drop function if exists public.care_order__open_review(uuid, text, uuid);
drop function if exists public.care_order__task(uuid, uuid);
drop function if exists public.care_order__close_task(uuid, text);
drop function if exists public.care_order__has_auto_flag(uuid);
drop function if exists public.care_order__has_hospice_flag(uuid);
drop function if exists public.care_order__can_read(uuid);
drop function if exists public.care_order__can_answer(uuid);
drop function if exists public.care_order__flag_kind(text);
create or replace function public.lead_carry_over_flag_name(p_key text)
 returns text language sql immutable set search_path to 'public', 'pg_temp' as $function$
  select case lower(btrim(p_key))
    when 'dementia'            then 'DEMENTIA'
    when 'alzheimers'          then 'DEMENTIA'
    when 'sundowning'          then 'DEMENTIA'
    when 'fall_risk'           then 'FALL RISK'
    when 'aggressive'          then 'BEHAVIOR'
    when 'wandering'           then 'AWOL'
    when 'hospice'             then 'HOSPICE'
    when 'bedridden'           then 'Non-ambulatory'
    when 'oxygen'              then 'OXYGEN'
    when 'wound_care'          then 'WOUND CARE'
    when 'catheter'            then 'CATHETER'
    when 'dialysis'            then 'DIALYSIS'
    when 'two_person_transfer' then '2-PERSON TRANSFER'
    when 'insulin_dependent'   then 'INSULIN DEPENDENT'
    when 'tube_feeding'        then 'TUBE FEEDING'
    when 'allergy'             then 'FOOD/MED ALLERGY'
    else null
  end
$function$;
