-- Re-point one backfill plan that was created on the wrong resident (home 12 bed
-- instead of the home 13 resident moving out 2027-01-13).
-- Guarded: updates only if the row is still exactly as read, so it is a no-op if
-- anyone changed it since. Touches backfill_plan only (a planning note; no billing,
-- assignment, note, alert, task or discharge).
update public.backfill_plan
   set bed_id = '1247e941-1b41-48e3-97c7-99859080b097',
       outgoing_resident_id = '0e50cb40-ef21-41a5-a12f-d37cb0f2e888',
       updated_at = now()
 where id = 'd950a28e-a074-413a-aad1-16c2ba15b290'
   and bed_id = '4f707bc5-9f21-4c2b-a0e4-2ce8ca5868e4'
   and outgoing_resident_id = 'a5122754-1f0e-4c60-9bd7-f131d77c12c2'
   and expected_vacancy_date = date '2027-01-13'
   and status = 'planned'
   and incoming_lead_id is null;
