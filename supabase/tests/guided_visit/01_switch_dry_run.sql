-- Guided visit switch: ROLLED-BACK DRY RUN. Safe to run on live: one DO block that always ends in RAISE EXCEPTION, so nothing persists.
--
-- What it checks, inside the block, before it rolls back everything:
--   * the row it WOULD change:   public.overseer_rule, key = 'page_open.visit_guide'   (exactly one row; value "false" -> "true", a JSON string)
--   * that the database accepts that value for that key (overseer__rule_value_ok)
--   * that walkthrough_visit__enforce() then answers true (so a NEW arrival would be stamped as a guided visit)
--   * that no other overseer_rule row changed (a checksum of every other key and value, before and after)
-- Expected message:
--   DRY RUN, rolled back: before="false" after="true" rows=1 value_ok=true enforce_now=true others_unchanged=true
-- If `before` is not "false", or rows is not 1, or anything else differs: STOP and tell Troy. Nothing was changed either way.
--
-- It is NOT the switch. 02_switch_commit.sql is the switch, and it is run only after Troy says "commit".
do $$
declare
  b jsonb; a jsonb; n int; h1 text; h2 text; ok boolean; enf boolean;
begin
  select value into b from public.overseer_rule where key = 'page_open.visit_guide';
  select md5(string_agg(key || value::text, '|' order by key)) into h1 from public.overseer_rule where key <> 'page_open.visit_guide';
  ok := public.overseer__rule_value_ok('page_open.visit_guide', '"true"'::jsonb);

  update public.overseer_rule set value = '"true"'::jsonb, updated_at = now() where key = 'page_open.visit_guide';
  get diagnostics n = row_count;

  select value into a from public.overseer_rule where key = 'page_open.visit_guide';
  enf := public.walkthrough_visit__enforce();
  select md5(string_agg(key || value::text, '|' order by key)) into h2 from public.overseer_rule where key <> 'page_open.visit_guide';

  raise exception 'DRY RUN, rolled back: before=% after=% rows=% value_ok=% enforce_now=% others_unchanged=%', b, a, n, ok, enf, (h1 = h2);
end $$;
