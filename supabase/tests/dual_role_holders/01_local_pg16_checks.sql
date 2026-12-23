\set ON_ERROR_STOP on
set app.uid='00000000-0000-0000-0000-000000000001';
select 'julie', can_record_weekly_insurance_check() ins, can_use_mc_lt_track() mclt, can_change_room_type() room, can_manage_income_pathways() inc, can_read_facility_lease() lease, batch_c_seat(array['resident_services_coordinator'],array[]::text[]) rsc_seat, batch_c_seat(array['accounting_manager'],array[]::text[]) acct_seat, my_dual_roles() roles, (select departments from email_recipient_access()) inboxes;
set app.uid='00000000-0000-0000-0000-000000000002';
select 'otherTL', can_record_weekly_insurance_check(), can_use_mc_lt_track(), can_change_room_type(), can_manage_income_pathways(), can_read_facility_lease(), batch_c_seat(array['resident_services_coordinator'],array[]::text[]), my_dual_roles(), (select departments from email_recipient_access());
update user_profile set is_active=false where id='00000000-0000-0000-0000-000000000001';
set app.uid='00000000-0000-0000-0000-000000000001';
select 'julie inactive', can_use_mc_lt_track(), my_dual_roles();
select 'anon exec', has_function_privilege('anon','public.dual_role_holder(text[])','execute'), has_table_privilege('authenticated','public.functional_dual_role','select');
