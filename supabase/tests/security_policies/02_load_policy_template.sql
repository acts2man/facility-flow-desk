-- ─────────────────────────────────────────────────────────────────────────────
-- LOAD ONE POLICY (run by the owner, in the Supabase SQL editor, AFTER the
-- migration 20261124032000_security_policies.sql has been merged and applied).
--
-- This is the only statement needed to create a document. There is NO separate
-- "first version row" to insert: version 1 IS this row. The history table
-- (security_policy_version) receives its first row only when somebody saves an
-- edit, and that row is the version being replaced. Do NOT insert a version-1
-- row there by hand: the first edit would then fail on its unique key.
--
-- Fill in the five values marked <<...>>. Run it once per document.
--   slug        lowercase letters, digits and hyphens only; must be unique
--   visibility  say it every time:  'executives'  = Troy, Nina, Mark, Javier
--                                   'technical'   = Troy and Nina only
--                                   (technical is for anything about the code,
--                                    GitHub, Supabase, Netlify, the Plaid
--                                    dashboard, access reviews, incident response)
--   body        pasted between the two $policy_body$ lines, exactly as written;
--               line breaks and numbering are kept. If the text itself ever
--               contains the characters $policy_body$, change that tag in both places.
--
-- It is wrapped in a transaction so you can read the result before keeping it.
-- Run as the owner (SQL editor) there is no login, so the audit columns
-- updated_by / updated_by_login are NULL = "loaded directly in the database".
-- ─────────────────────────────────────────────────────────────────────────────
begin;

insert into public.security_policy
  (slug, title, body, effective_date, owner_name, visibility)
values (
  '<<slug-like-this>>',
  '<<Title as it should appear>>',
  $policy_body$<<paste the policy text here>>$policy_body$,
  date '<<YYYY-MM-DD>>',
  '<<Owner name, printed on the PDF>>',
  '<<executives or technical>>'
)
returning id, slug, title, version, visibility, effective_date, owner_name, updated_by, updated_by_login;

-- Look at the one row above. Then:  commit;   (or  rollback;  to undo)
