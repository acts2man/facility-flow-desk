-- Protected email (Paubox), part 1: the switch and the draft's "Protected" tick.
--   secure_email_mode: off | test | on (rules: supabase/functions/_shared/pauboxMail.ts). Seeded "test": only an email
--   somebody ticks is protected, nothing else changes. "on" adds the rule that email to Anthem is always protected.
--   app_config keeps its own policies: every signed-in login reads, only can_write_app_config() writes.
-- communication_draft.is_protected: a draft written as protected must come back ticked. No policy or grant changes.
set local lock_timeout = '3s';

alter table public.communication_draft add column if not exists is_protected boolean not null default false;

insert into public.app_config (key, value) values ('secure_email_mode', 'test')
on conflict (key) do nothing;
