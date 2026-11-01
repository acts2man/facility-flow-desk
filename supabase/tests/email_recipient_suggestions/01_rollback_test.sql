-- Live dry run for 20261101151450_email_recipient_suggestions.sql.
--
-- HOW TO RUN: paste the migration file's full text, then this file's DO block,
-- into ONE execute_sql call (one implicit transaction). The DO block always
-- ends in RAISE EXCEPTION, so the migration, the throwaway login and every
-- saved contact are rolled back; the results come back as the error text.
-- Afterwards confirm nothing persisted:
--   select count(*) from pg_proc where proname in
--     ('email_recipient_access','email_recipient_suggestions','save_communication_contact');  -- 0
--   select count(*) from pg_indexes where indexname = 'communication_contact_email_lower_uniq'; -- 0
--
-- Users: Troy (supervisor), Mike Hawj (placement only, live), and a throwaway
-- billing-only login created inside the transaction (no live user has the
-- billing department today).
do $dry$
declare
  troy uuid := '41e48971-5109-4b7f-b81c-02177f6cf06a';
  plc  uuid := '56359539-a9af-4918-92ba-e794e1e776f8';
  bil  uuid := '00000000-0000-4000-8000-00000000b111';
  out text := '';
  res jsonb;
  leak int;
  before_counts text; after_counts text;
begin
  select format('resident=%s lead=%s billing_contact=%s resident_contact=%s invoice=%s communication_contact=%s',
    (select count(*) from resident), (select count(*) from lead), (select count(*) from billing_contact),
    (select count(*) from resident_contact), (select count(*) from accounting_invoice),
    (select count(*) from communication_contact)) into before_counts;

  perform set_config('request.jwt.claim.sub', troy::text, true);
  insert into auth.users (id, email, aud, role) values (bil, 'dryrun-billing@example.invalid', 'authenticated', 'authenticated');
  update user_profile set role = 'user', departments = '["billing"]'::jsonb, department = 'billing' where id = bil;

  set local role authenticated;

  perform set_config('request.jwt.claim.sub', troy::text, true);
  out := out || E'\nTROY access -> ' || (select row(a.*)::text from email_recipient_access() a);
  out := out || E'\nTROY mimi -> ' || coalesce((select string_agg(email || ' n=' || use_count || ' saved=' || is_saved_contact, ', ') from email_recipient_suggestions('mimi', 8)), '(none)');
  out := out || E'\nTROY jose -> ' || coalesce((select string_agg(email || ' n=' || use_count, ', ') from email_recipient_suggestions('jose', 8)), '(none)');

  perform set_config('request.jwt.claim.sub', bil::text, true);
  out := out || E'\nBILLING access -> ' || (select row(a.*)::text from email_recipient_access() a);
  out := out || E'\nBILLING mimi -> ' || coalesce((select string_agg(email || ' n=' || use_count, ', ') from email_recipient_suggestions('mimi', 8)), '(none)');
  out := out || E'\nBILLING jose -> ' || coalesce((select string_agg(email || ' n=' || use_count, ', ') from email_recipient_suggestions('jose', 8)), '(none)');
  select count(*) into leak from (
    select s.email from unnest(array['a','e','o','m','s','gmail','.com']) qq
    cross join lateral email_recipient_suggestions(qq, 20) s
    where not s.is_saved_contact
      and not exists (select 1 from communication_message m join communication_thread t on t.id::text = m.thread_id
                      where t.inbox_type = 'team' and t.department_key = 'billing'
                        and coalesce(t.is_deleted,false)=false and coalesce(t.is_junk,false)=false
                        and concat_ws(' ', m.from_email, m.to_email, m.cc_email, m.bcc_email) ilike '%' || s.email || '%')) z;
  out := out || E'\nBILLING leak check (addresses not from a billing thread) = ' || leak;

  perform set_config('request.jwt.claim.sub', plc::text, true);
  out := out || E'\nPLACEMENT access -> ' || (select row(a.*)::text from email_recipient_access() a);
  out := out || E'\nPLACEMENT mimi -> ' || coalesce((select string_agg(email, ', ') from email_recipient_suggestions('mimi', 8)), '(none)');
  out := out || E'\nPLACEMENT jose -> ' || coalesce((select string_agg(email || ' n=' || use_count, ', ') from email_recipient_suggestions('jose', 8)), '(none)');
  select count(*) into leak from (
    select s.email from unnest(array['a','e','o','m','s','gmail','.com']) qq
    cross join lateral email_recipient_suggestions(qq, 20) s
    where not s.is_saved_contact
      and not exists (select 1 from communication_message m join communication_thread t on t.id::text = m.thread_id
                      where ((t.inbox_type = 'team' and t.department_key = 'placement')
                             or (t.inbox_type = 'personal' and t.assigned_to in (plc::text, 'mike_hawj@yahoo.com')))
                        and coalesce(t.is_deleted,false)=false and coalesce(t.is_junk,false)=false
                        and concat_ws(' ', m.from_email, m.to_email, m.cc_email, m.bcc_email) ilike '%' || s.email || '%')) z;
  out := out || E'\nPLACEMENT leak check (addresses not from a placement/own thread) = ' || leak;

  res := save_communication_contact('Zz.DryRun.New@Example.com', 'Dry Run Person');
  out := out || E'\nSAVE #1 -> ' || (res->>'status');
  res := save_communication_contact('  zz.dryrun.new@example.com ', null);
  out := out || E'\nSAVE #2 -> ' || (res->>'status');
  res := save_communication_contact('ZZ.DRYRUN.NEW@EXAMPLE.COM', 'Other Name');
  out := out || E'\nSAVE #3 -> ' || (res->>'status');
  out := out || E'\nrows for that address = ' || (select count(*) from communication_contact where lower(btrim(email)) = 'zz.dryrun.new@example.com');
  out := out || E'\nPLACEMENT zz.dry -> ' || coalesce((select string_agg(email || ' "' || coalesce(display_name,'') || '" saved=' || is_saved_contact, ', ') from email_recipient_suggestions('zz.dry', 8)), '(none)');
  out := out || E'\nPLACEMENT "dry run" (name) -> ' || coalesce((select string_agg(email, ', ') from email_recipient_suggestions('dry run', 8)), '(none)');
  begin
    perform save_communication_contact('not-an-email', null);
    out := out || E'\ninvalid email -> ACCEPTED (bad)';
  exception when others then out := out || E'\ninvalid email -> refused: ' || sqlerrm;
  end;
  begin
    insert into communication_contact (email, source) values ('ZZ.dryrun.new@example.com', 'manual');
    out := out || E'\ndirect duplicate insert -> ACCEPTED (bad)';
  exception when unique_violation then out := out || E'\ndirect duplicate insert -> refused by unique index';
  end;

  reset role;
  select format('resident=%s lead=%s billing_contact=%s resident_contact=%s invoice=%s communication_contact=%s',
    (select count(*) from resident), (select count(*) from lead), (select count(*) from billing_contact),
    (select count(*) from resident_contact), (select count(*) from accounting_invoice),
    (select count(*) from communication_contact)) into after_counts;
  out := out || E'\nother tables before: ' || before_counts || E'\nother tables after:  ' || after_counts;

  raise exception 'DRY RUN RESULTS (rolled back):%', out;
end
$dry$;
