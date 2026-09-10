-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create table if not exists collections_followup_rule (
  id            uuid primary key default gen_random_uuid(),
  outcome       text not null,
  contact_method text,
  payer_kind    text not null default 'any',
  days_until_next int,
  also_day_after_promise boolean not null default false,
  closes_case   boolean not null default false,
  escalates     boolean not null default false,
  label         text not null,
  notes         text,
  sort_order    int not null default 100,
  constraint cfr_payer_kind_check check (payer_kind in ('any','family','organization')),
  constraint cfr_unique unique (outcome, contact_method, payer_kind)
);

comment on table collections_followup_rule is
  'When an effort is logged, this decides when the case comes back. Editable
   data, not code. payer_kind distinguishes a family (chase faster) from an
   organisation on a processing cycle (chasing every 2 days trains them to
   filter you).';

insert into collections_followup_rule
  (outcome, contact_method, payer_kind, days_until_next, also_day_after_promise, closes_case, escalates, label, notes, sort_order) values
  ('left_voicemail',  null,      'any',          3, false, false, false, 'Left a message', 'No answer in 3 days means try again, by a different route.', 10),
  ('no_answer',       null,      'any',          3, false, false, false, 'No answer', null, 20),
  ('spoke_to_rp',     null,      'any',          3, false, false, false, 'Spoke to them, no commitment', 'Keep the pressure on.', 30),
  ('other',           'email',   'family',       2, false, false, false, 'Emailed a family contact', null, 40),
  ('other',           'email',   'organization', 5, false, false, false, 'Emailed an organisation', 'Conservators, counties and rep payees run their own cycles. Chasing every 2 days trains them to filter you.', 50),
  ('no_answer',       'email',   'family',       2, false, false, false, 'Emailed a family contact, no reply', null, 45),
  ('no_answer',       'email',   'organization', 5, false, false, false, 'Emailed an organisation, no reply', null, 55),
  ('other',           'mail',    'any',          7, false, false, false, 'Sent a written notice', 'The hand-delivered past-due notice. Dated, in the file, and the step before anything irreversible.', 60),
  ('payment_promised',null,      'any',       null, true,  false, false, 'Promise to pay', 'Surfaces the day BEFORE the promised date, and again the day AFTER - the day after is when you learn it broke.', 70),
  ('payment_received',null,      'any',       null, false, true,  false, 'Payment received', 'Closes the case.', 80),
  ('disputed',        null,      'any',          1, false, false, true,  'Disputed', 'Escalates immediately. A dispute left to sit becomes a write-off.', 90),
  ('refused',         null,      'any',          1, false, false, true,  'Refused to pay', 'Escalates. This is a decision for the collections meeting, not another voicemail.', 95),
  ('bad_contact',     null,      'any',          1, false, false, true,  'Bad contact information', 'Escalates. No cadence fixes a wrong number - the contact record has to be fixed.', 97),
  ('escalated',       null,      'any',       null, false, false, true,  'Escalated', null, 98),
  ('other',           null,      'any',          3, false, false, false, 'Other', null, 99)
on conflict (outcome, contact_method, payer_kind) do nothing;

alter table collections_followup_rule enable row level security;
create policy cfr_read on collections_followup_rule for select to authenticated
  using (has_finance_access() or _has_functional_role(array['executive_director','app_manager','accounting_manager']));
create policy cfr_write on collections_followup_rule for update to authenticated
  using (_has_functional_role(array['executive_director','app_manager']))
  with check (_has_functional_role(array['executive_director','app_manager']));
