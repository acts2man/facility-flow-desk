-- Rollback for the overseer rules migration (the file ending _overseer_rules.sql). Not a migration (kept outside supabase/migrations on purpose).
-- Run only before any later Slice 2 file reads these rules; later files call overseer_rules_public() / overseer_rule_get().
drop function if exists public.overseer_rule_set(text, jsonb);
drop function if exists public.overseer_rule_get(text);
drop function if exists public.overseer_rules_public();
drop function if exists public.overseer__rule_value_ok(text, jsonb);
drop table if exists public.overseer_rule;
