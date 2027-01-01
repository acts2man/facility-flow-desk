-- Protected email is turned on for everyone (rules: supabase/functions/_shared/pauboxMail.ts). A test email went out through
-- Paubox and its reply was filed in the CRM on 2026-12-31. "on": the Protected box shows on every office inbox, and email to
-- an always-protected address (ALWAYS_PROTECTED_DOMAINS) is protected without ticking it.
-- Only "test" is changed, so a switch somebody has turned off stays off.
update public.app_config set value = 'on', updated_at = now()
where key = 'secure_email_mode' and value = 'test';
