-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table promise_to_pay
  add constraint promise_to_pay_status_check
  check (status in ('pending','kept','kept_late','partial','broken','recorded'));

comment on column promise_to_pay.status is
  'pending   - promised, date not yet passed
   kept      - paid in full by the promised date (+grace)
   kept_late - the invoice settled, but after the promised date
   partial   - some money arrived, less than promised
   broken    - the date passed and nothing arrived
   recorded  - NOT a promise. A remittance bookkeeping row for money already
               sent. Never counted as a commitment kept or broken.';
