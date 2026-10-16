-- Weekly birthday list task: cover the vacant RSC seat (owner decision 2026-10-16).
--
-- The Monday generator (generate_birthday_report_tasks, 20261016132344) assigns
-- every active login whose PRIMARY role is in birthday_report_task_roles
-- (resident_services_coordinator, compliance_manager) plus every email in
-- birthday_report_extra_assignees. No one holds resident_services_coordinator as
-- a main role since Alyssa Kerswell left on 10/16, so only the two Team Leads
-- would get it. Nina Johnson, Esther Waqalala and Desiree Morales cover the RSC
-- work; they hold RSC only as an additional role, which the generator does not
-- count, so they are listed here by email.
--
-- This setting now holds COVERAGE people for the vacant RSC role (it was
-- reserved for administrator overseers; they can be appended here too). When a
-- new RSC starts, give them the main role resident_services_coordinator and
-- remove these three emails in a new migration.
--
-- Only generate_birthday_report_tasks reads this key. Data only: no schema change.
insert into public.app_config (key, value, updated_at)
values ('birthday_report_extra_assignees',
        'ninaj1984@gmail.com,tikotikocaesther@gmail.com,bookkeeping.department02@gmail.com',
        now())
on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;
