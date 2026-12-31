#!/usr/bin/env bash
# Local proof on a throwaway database (needs a running PG16: PGHOST / PGPORT). Stubs stand in for the tables the other branches read.
set -euo pipefail
cd "$(dirname "$0")/../../.."
DB=ovs_photo_$$
psql -qv ON_ERROR_STOP=1 -d postgres -c "create database $DB" >/dev/null
trap 'psql -q -d postgres -c "drop database if exists $DB" >/dev/null' EXIT
psql -qv ON_ERROR_STOP=1 -d $DB <<'SQL'
create schema if not exists auth; create or replace function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$; do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
create function public.overseer_can_access_resident(text) returns boolean language sql as $$ select false $$;
create function public.care_home_task_photo_can_add(text) returns boolean language sql as $$ select false $$;
create table public.support_ticket (id uuid, reporter_id uuid); create table public.receipt_pending (id uuid, status text);
-- the two helpers: allowed only under the caller's own home folder (home A)
create function public.home_sketch_photo_ok(p text) returns boolean language sql as $$ select p like 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/%' $$;
create function public.home_shutoff_photo_ok(p text) returns boolean language sql as $$ select p like 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/%' $$;
SQL
psql -qv ON_ERROR_STOP=1 -d $DB -f supabase/migrations/20270102003000_overseer_home_setup_photo_upload.sql
psql -qv ON_ERROR_STOP=1 -d $DB <<'SQL'
do $$ declare a text := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/11111111-1111-1111-1111-111111111111.jpg'; b text := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/11111111-1111-1111-1111-111111111111.jpg'; begin
  assert public.overseer_can_add_object('home-sketches', a), 'sketch, own home';
  assert public.overseer_can_add_object('home-shutoff-photos', a), 'shutoff, own home';
  assert not public.overseer_can_add_object('home-sketches', b), 'sketch, other home refused';
  assert not public.overseer_can_add_object('home-shutoff-photos', b), 'shutoff, other home refused';
  assert not public.overseer_can_add_object('staff-documents', a), 'other buckets stay refused';
  assert public.overseer_can_add_object('walkthrough-photos', a), 'existing branch unchanged';
  raise notice 'ALL PASS'; end $$;
SQL
