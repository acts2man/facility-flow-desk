\set ON_ERROR_STOP 1
do $$ begin
 assert (select assess_blocked_at is null from ai_developer_thread where id='40000000-0000-0000-0000-000000000001'), 'name-only lifted';
 assert (select assess_blocked_at is not null from ai_developer_thread where id='40000000-0000-0000-0000-000000000002'), 'mixed kept';
 assert (select status from support_ticket where ticket_number='M1')='resolved', 'backfill closed';
end $$;
select 'PRE/POST PASS';
