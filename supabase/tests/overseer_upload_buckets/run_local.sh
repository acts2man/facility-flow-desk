#!/usr/bin/env bash
# Local proof on a throwaway database (needs a running PG16: PGHOST / PGPORT). Stubs stand in for the tables other branches read.
set -euo pipefail
cd "$(dirname "$0")/../../.."
DB=ovs_up_$$
psql -qv ON_ERROR_STOP=1 -d postgres -c "create database $DB" >/dev/null
trap 'psql -q -d postgres -c "drop database if exists $DB" >/dev/null' EXIT
psql -qv ON_ERROR_STOP=1 -d $DB <<'SQL'
create schema if not exists auth; create or replace function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$; do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
create function public.overseer_can_access_resident(text) returns boolean language sql as $$ select false $$;
create function public.care_home_task_photo_can_add(text) returns boolean language sql as $$ select false $$;
create table public.support_ticket (id uuid, reporter_id uuid); create table public.receipt_pending (id uuid, status text);
create function public.home_sketch_photo_ok(p text) returns boolean language sql as $$ select false $$;
create function public.home_shutoff_photo_ok(p text) returns boolean language sql as $$ select false $$;
-- her home is A; care_home 'cccccccc-...' belongs to home A
create function public.overseer_folder_home_ok(p text) returns boolean language sql as $$ select split_part(p,'/',1) = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' $$;
create function public.overseer_home_care_home_ok(p text) returns boolean language sql as $$ select p = 'cccccccc-cccc-cccc-cccc-cccccccccccc' $$;
SQL
psql -qv ON_ERROR_STOP=1 -d $DB -f supabase/migrations/20270102020000_overseer_upload_buckets_visits_photos_profile.sql
psql -qv ON_ERROR_STOP=1 -d $DB <<'SQL'
set test.uid = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
do $$ declare A text := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'; B text := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'; begin
  assert public.overseer_can_add_object('facility-documents', A||'/licensing_visit/x.jpg'), 'visit file, own home';
  assert public.overseer_can_add_object('facility-documents', A||'/civil_penalty/p/x.jpg'), 'penalty file, own home';
  assert not public.overseer_can_add_object('facility-documents', B||'/licensing_visit/x.jpg'), 'visit file, other home refused';
  assert not public.overseer_can_add_object('facility-documents', A||'/lease/x.jpg'), 'other facility-documents folders stay refused';
  assert not public.overseer_can_add_object('facility-documents', A||'/tax/x.jpg'), 'tax folder stays refused';
  assert public.overseer_can_add_object('care-home-activity', 'cccccccc-cccc-cccc-cccc-cccccccccccc/1-a.jpg'), 'activity, own care home';
  assert not public.overseer_can_add_object('care-home-activity', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee/1-a.jpg'), 'activity, other care home refused';
  assert public.overseer_can_add_object('user-profile-photos', 'dddddddd-dddd-dddd-dddd-dddddddddddd/1-a.jpg'), 'own profile photo';
  assert not public.overseer_can_add_object('user-profile-photos', 'ffffffff-ffff-ffff-ffff-ffffffffffff/1-a.jpg'), 'someone else''s profile photo refused';
  assert not public.overseer_can_add_object('facility-images', A||'/x.jpg'), 'other buckets stay refused';
  assert public.overseer_can_add_object('walkthrough-photos', A||'/x.jpg'), 'existing branch unchanged';
  raise notice 'ALL PASS'; end $$;
SQL
