-- No daily cap on what the AI Developer may work on.
--
-- Three caps throttled the queue: assess_max_per_day (6), implement_max_per_day
-- (20 by CHECK, 2 in the row) and followup_max_per_day (10). They were sized
-- for a pipeline nobody trusted yet. They now do nothing except make tickets
-- wait for tomorrow while the dashboard shows them "in progress".
--
-- Owner decision 2026-12-02: remove them. The thing that decides whether work
-- is safe is the tier policy and the release gate, not a counter.
--
-- HOW, and why this way. The caps are read in four functions
-- (ai_dev_assess_candidates / _reserve, ai_dev_implement_candidates /
-- _reserve). Rewriting four large bodies to delete a comparison is a far
-- bigger change than this problem deserves, and re-transcribing a working
-- function is exactly how two bugs shipped today. Instead the CEILING is
-- lifted: the CHECK constraints no longer cap the values, and the row is set
-- high enough that the comparison can never bind. The enforcement code stays,
-- reads the same column, and is simply never the reason anything waits.
--
-- The other bounds in those constraints are kept exactly as they were:
-- assess_min_age_minutes, assess_lookback_days and the non-negative floors.

alter table public.ai_developer_github_config
  drop constraint if exists ai_developer_github_config_assess_limits_check,
  drop constraint if exists ai_developer_github_config_implement_limits_check,
  drop constraint if exists ai_developer_github_config_followup_cap;

alter table public.ai_developer_github_config
  add constraint ai_developer_github_config_assess_limits_check
    check (assess_max_per_day >= 0
           and assess_min_age_minutes >= 0 and assess_min_age_minutes <= 10080
           and assess_lookback_days >= 1 and assess_lookback_days <= 365),
  add constraint ai_developer_github_config_implement_limits_check
    check (implement_max_per_day >= 0),
  add constraint ai_developer_github_config_followup_cap
    check (followup_max_per_day >= 0);

update public.ai_developer_github_config
   set assess_max_per_day = 1000000,
       implement_max_per_day = 1000000,
       followup_max_per_day = 1000000
 where id;
