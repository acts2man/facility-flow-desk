`crm-send-messages.before-enforce.index.ts.txt` is the function as it was on `main` before sec-A (log-only default,
client-controlled `bypass_sandbox`). To roll back: copy it over `supabase/functions/crm-send-messages/index.ts`, drop the
two new `_shared` imports, and redeploy by hand with `verify_jwt` OFF. See docs/security/SEC_A_CRM_SEND_MESSAGES.md.
