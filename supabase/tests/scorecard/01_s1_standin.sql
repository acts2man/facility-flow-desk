-- STAND-IN for S1's overseer_rule table (the S1 migration is not on this branch). Only the rules S3a reads, with the values
-- contract section 2 gives. Used ONLY in the throwaway cluster. For the live rolled-back proof, put the real S1 migration
-- text in its place (and delete this file from the batch); the proof reads the same keys either way.
create table if not exists public.overseer_rule (key text primary key, value jsonb not null, note text, updated_at timestamptz default now(), updated_by uuid);
insert into public.overseer_rule (key, value) values
  ('score_points', '{"met":10,"needs_attention":5,"not_met":1}'),
  ('item_bands', '{"met":[8,10],"needs_attention":[3,7],"not_met":[1,2]}'),
  ('min_reason_chars', '10'),
  ('gap_flag_threshold', '3'),
  ('combine_rule', '"worst"'),
  ('late_flags_start_week', '"2026-12-14"')
on conflict (key) do nothing;
alter table public.overseer_rule enable row level security;
revoke all on public.overseer_rule from public, anon, authenticated;
