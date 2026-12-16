-- OFFLINE stand-in for PR #1395's migration (the real one is inlined by assemble_proof.sh on live). Only the object the proof reads.
drop policy if exists stub_board_policy on public.pay_period;
create or replace view public.schedule_assignment_overseer as select id, facility_id, service_date, staff_id, status from public.schedule_assignment;
grant select on public.schedule_assignment_overseer to authenticated;
notify pgrst, 'reload schema';
