-- Live dry run for 20261103140457_email_recipient_suggestions.sql.
--
-- HOW TO RUN: paste the migration file's full text, then this file's DO block,
-- into ONE execute_sql call (one implicit transaction). The DO block always
-- ends in RAISE EXCEPTION, so the migration, the temp table and the test
-- contact are rolled back; the results come back as the error text.
-- No existing row is read for writing or changed: the five people are only
-- "signed in as" (request.jwt.claim.sub) to see what each is offered.
-- Afterwards confirm nothing persisted:
--   select count(*) from pg_proc where proname in
--     ('email_recipient_access','email_recipient_suggestions','save_communication_contact');  -- 0
--   select count(*) from pg_indexes where indexname = 'communication_contact_email_lower_uniq'; -- 0
--
-- The leak check does NOT reuse email_recipient_access(): each person's
-- visible threads are written out by hand from PR #996's rules
-- at commit 23eced7 (src/lib/threadAccess.js getAccessibleDepartments + getWorkforceInboxScope):
--   Desiree  accounting_manager            team billing/accounting/resident_services/placement + own personal
--   Sophia   resident_services_coordinator same four + own personal
--   Esther   office_manager                the four + admin + team workforce (every LLC) + own personal
--   Una      home_director                 team workforce (every LLC) + own personal
--   Talica   caregiver                     own personal only
do $dry$
declare
  p record;
  out text := '';
  s record;
  n int; n2 int;
  before_counts text; after_counts text;
  res jsonb;
begin
  select format('resident=%s lead=%s billing_contact=%s resident_contact=%s invoice=%s communication_contact=%s user_profile=%s',
    (select count(*) from resident), (select count(*) from lead), (select count(*) from billing_contact),
    (select count(*) from resident_contact), (select count(*) from accounting_invoice),
    (select count(*) from communication_contact), (select count(*) from user_profile)) into before_counts;

  create temp table dry_people (who text, uid uuid, uemail text, depts text[], wf boolean) on commit drop;
  insert into dry_people values
    ('Desiree', '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0', 'bookkeeping.department02@gmail.com', array['billing','accounting','resident_services','placement'], false),
    ('Sophia',  '2d118e7e-a3c5-43d1-930e-699a13c570e0', (select email from public.user_profile where id = '2d118e7e-a3c5-43d1-930e-699a13c570e0'),               array['billing','accounting','resident_services','placement'], false),
    ('Esther',  '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de', (select email from public.user_profile where id = '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de'),         array['billing','accounting','resident_services','placement','admin'], true),
    ('Una',     '56e8c703-491b-4d22-98b5-cb982d92dd1a', 'unaphyllis@gmail.com',               '{}'::text[], true),
    ('Talica',  '0591e9bb-18d4-41e9-857d-5457b8c0260f', 'loveandserenity16@gmail.com',        '{}'::text[], false);

  -- Every address occurrence in every non-junk, non-deleted email, with its thread.
  create temp table dry_occ on commit drop as
    select lower(x[1]) as email, t.inbox_type, t.department_key, t.assigned_to
    from communication_message m join communication_thread t on t.id::text = m.thread_id
    cross join lateral (values (m.from_email), (m.to_email), (m.cc_email), (m.bcc_email)) v(f)
    cross join lateral regexp_matches(coalesce(v.f, ''),
      '([A-Za-z0-9._%+''-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})', 'g') x
    where m.channel = 'email' and coalesce(t.is_deleted, false) = false and coalesce(t.is_junk, false) = false;

  -- Addresses that appear ONLY in LLC/workforce threads (outside CRM domain).
  create temp table dry_wf_only on commit drop as
    select email from dry_occ where email !~ '@([a-z0-9-]+\.)*sacseniorcarecrm\.com$'
    group by email having bool_and(inbox_type = 'team' and department_key = 'workforce');

  create temp table dry_offered (who text, q text, email text, use_count int, is_saved boolean) on commit drop;
  grant all on dry_offered to authenticated;
  grant select on dry_wf_only to authenticated;

  for p in select * from dry_people loop
    perform set_config('request.jwt.claim.sub', p.uid::text, true);
    set local role authenticated;
    out := out || E'\n\n== ' || p.who || ' ==  access ' || (select row(a.*)::text from email_recipient_access() a);
    out := out || E'\n  mimi -> ' || coalesce((select string_agg(email || ' (' || use_count || ')', ', ') from email_recipient_suggestions('mimi', 8)), '(none)');
    out := out || E'\n  jose -> ' || coalesce((select string_agg(email || ' (' || use_count || ')', ', ') from email_recipient_suggestions('jose', 8)), '(none)');
    insert into dry_offered
      select p.who, qq, s2.email, s2.use_count, s2.is_saved_contact
      from unnest(array['a','e','i','o','u','gmail','yahoo','.com','.org','mimi','jose','mastercare']) qq
      cross join lateral email_recipient_suggestions(qq, 20) s2;
    -- LLC-only probe: search for each workforce-only address by its own text.
    insert into dry_offered
      select p.who, 'wf:' || w.email, s2.email, s2.use_count, s2.is_saved_contact
      from dry_wf_only w
      cross join lateral email_recipient_suggestions(split_part(w.email, '@', 1), 20) s2
      where s2.email = w.email;
    reset role;
  end loop;

  for p in select * from dry_people loop
    select count(distinct email) into n from dry_offered where who = p.who and not q like 'wf:%';
    out := out || E'\n\n' || p.who || ': ' || n || ' distinct addresses offered across the sample searches';
    out := out || E'\n  sample: ' || coalesce((select string_agg(email, ', ') from (select distinct email from dry_offered where who = p.who and not q like 'wf:%' order by email limit 8) z), '(none)');
    -- Leak check 1: offered (not a saved contact) but in NO thread this person can see.
    select count(distinct o.email) into n from dry_offered o
    where o.who = p.who and not o.is_saved
      and not exists (select 1 from dry_occ c where c.email = o.email and (
            (c.inbox_type = 'team' and (c.department_key = any(p.depts) or (p.wf and c.department_key = 'workforce')))
         or (c.inbox_type = 'personal' and c.assigned_to in (p.uid::text, p.uemail))));
    -- Leak check 2: use_count must equal the count from visible threads only
    -- (any extra use would have come from a thread they can't see).
    select count(*) into n2 from (
      select distinct o.email, o.use_count from dry_offered o
      where o.who = p.who and not o.is_saved and o.use_count > 0
        and o.q not like 'wf:%' and o.email like '%' || o.q || '%') z
    where z.use_count <> (select count(*) from dry_occ c where c.email = z.email and (
            (c.inbox_type = 'team' and (c.department_key = any(p.depts) or (p.wf and c.department_key = 'workforce')))
         or (c.inbox_type = 'personal' and c.assigned_to in (p.uid::text, p.uemail))));
    out := out || E'\n  leak check: offered from no visible thread = ' || n || '; counts including invisible threads = ' || n2;
    select count(distinct email) into n from dry_offered where who = p.who and q like 'wf:%';
    out := out || E'\n  LLC-only addresses offered: ' || n || ' of ' || (select count(*) from dry_wf_only)
      || coalesce(' (e.g. ' || (select string_agg(email, ', ') from (select distinct email from dry_offered where who = p.who and q like 'wf:%' order by email limit 3) z) || ')', '');
  end loop;

  -- Save as contact still saves once (as Esther), then rolls back.
  perform set_config('request.jwt.claim.sub', '4e2c7f9b-da59-41a4-80e8-711fcaf3c0de', true);
  set local role authenticated;
  res := save_communication_contact('Zz.DryRun.New@Example.com', 'Dry Run Person');
  out := out || E'\n\nSAVE #1 -> ' || (res->>'status');
  res := save_communication_contact('  zz.dryrun.new@example.com ', null);
  out := out || ', SAVE #2 -> ' || (res->>'status');
  out := out || ', rows for that address = ' || (select count(*) from communication_contact where lower(btrim(email)) = 'zz.dryrun.new@example.com');
  reset role;

  select format('resident=%s lead=%s billing_contact=%s resident_contact=%s invoice=%s communication_contact=%s user_profile=%s',
    (select count(*) from resident), (select count(*) from lead), (select count(*) from billing_contact),
    (select count(*) from resident_contact), (select count(*) from accounting_invoice),
    (select count(*) from communication_contact), (select count(*) from user_profile)) into after_counts;
  out := out || E'\nbefore: ' || before_counts || E'\nafter:  ' || after_counts;

  raise exception 'DRY RUN RESULTS (rolled back):%', out;
end
$dry$;
