-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table payer_alias
  add column if not exists collections_track text;

alter table payer_alias
  drop constraint if exists payer_alias_collections_track_check;

alter table payer_alias
  add constraint payer_alias_collections_track_check
  check (collections_track is null or collections_track in
    ('private_pay','program_fast','program_slow','mastercare','excluded'));

create table if not exists collections_cadence (
  id                    uuid primary key default gen_random_uuid(),
  track                 text not null unique,
  label                 text not null,
  sort_order            int  not null default 100,
  pre_due_days          int[],
  post_due_days         int[],
  repeat_interval_days  int,
  contact_floor_days    int  not null default 0,
  weekly_report_dow     int,
  age_by_due_date       boolean not null default true,
  enabled               boolean not null default true,
  notes                 text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint collections_cadence_track_check check (track in
    ('private_pay','program_fast','program_slow','mastercare','excluded')),
  constraint collections_cadence_dow_check check
    (weekly_report_dow is null or weekly_report_dow between 0 and 6)
);

comment on column collections_cadence.pre_due_days is
  'Days BEFORE due date to surface a reminder, e.g. {7,3,1}. Null = no pre-due ladder.';
comment on column collections_cadence.post_due_days is
  'Specific days PAST due to surface, e.g. {1,7,14,30}. Null = none.';
comment on column collections_cadence.repeat_interval_days is
  'After the last post_due_days entry, resurface every N days until paid or noted.';
comment on column collections_cadence.contact_floor_days is
  'Do not surface for collections contact until this many days past due. MasterCare = 45.';
comment on column collections_cadence.weekly_report_dow is
  'Day of week this track is worked as a batch. 0=Sun, 5=Fri. Null = worked daily.';
comment on column collections_cadence.age_by_due_date is
  'False = do not show aging buckets; measure by days since last follow-up instead.';

create trigger collections_cadence_touch
  before update on collections_cadence
  for each row execute function set_updated_at();
