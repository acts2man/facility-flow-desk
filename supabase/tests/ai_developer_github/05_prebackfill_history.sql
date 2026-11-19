-- Pre-existing engineering history, inserted BEFORE the activity migration is applied.
-- Why this file exists: the other proofs create their records AFTER the migrations, so the migration's backfill loops
-- over zero rows and its body is never executed. Live is the opposite case - on merge the five authoritative tables are
-- already full - so the backfill must be proven against rows that predate it. A typing error in the loop (a generic
-- `record` passed to a function that takes a table type) aborted the whole migration and no proof could see it.
\set ON_ERROR_STOP 1
\set tkt3 33333333-3333-3333-3333-333333333333
\set th3  44444444-4444-4444-4444-444444444444
\set lk3  55555555-5555-5555-5555-555555555555

insert into public.support_ticket (id, ticket_number, subject, description, category, page_context)
values (:'tkt3', 'TKT-03000', 'Reports export is empty', 'The CSV downloads with headers only', 'reports', '{}');

insert into public.ai_developer_thread (id, created_by, ticket_id, title, classification, module_id, engineering_status)
values (:'th3', '00000000-0000-0000-0000-00000000000a', :'tkt3', 'Reports export is empty', 'bug', 'reports_ui', 'pr_open');

insert into public.ai_developer_github_link
  (id, thread_id, seq, kind, body_sha256, status, issue_number, issue_url, pr_number, pr_url, pr_draft,
   created_by, created_at, sent_at, last_event_at)
values (:'lk3', :'th3', 1, 'implement', repeat('a', 64), 'pr_ready', 4242,
        'https://github.com/acts2man/facility-flow-desk/issues/4242', 777,
        'https://github.com/acts2man/facility-flow-desk/pull/777', true,
        '00000000-0000-0000-0000-00000000000a', now() - interval '3 days', now() - interval '3 days', now() - interval '1 day');

insert into public.ai_developer_message (thread_id, author_kind, kind, body, github_comment_id, created_at)
values (:'th3', 'claude_code', 'finding', 'The export query filters on a column that is always null.', 900001, now() - interval '2 days');

insert into public.ai_developer_assessment
  (thread_id, ticket_id, link_id, intent, classification, recommendation, confidence,
   acceptance_criteria, evidence, created_at, updated_at)
values (:'th3', :'tkt3', :'lk3', 'Export the rows that are on the screen', 'bug', 'code_change', 'high',
        array['The CSV holds one row per visible record'], array['src/lib/reportExporters.js'],
        now() - interval '2 days', now() - interval '2 days');

insert into public.ai_developer_release_event (link_id, phase, head_sha, merge_sha, created_at)
values (:'lk3', 'merged', repeat('b', 40), repeat('c', 40), now() - interval '1 day');
