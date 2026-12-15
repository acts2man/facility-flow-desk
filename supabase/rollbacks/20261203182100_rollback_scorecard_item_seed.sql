-- Rollback for the S2 scorecard seed. Not a migration (kept outside supabase/migrations on purpose).
delete from public.scorecard_item_source where scorecard_item_code ~ '^(RES|FAC|STF)-[0-9]+$';
delete from public.scorecard_item where code ~ '^(RES|FAC|STF)-[0-9]+$';
