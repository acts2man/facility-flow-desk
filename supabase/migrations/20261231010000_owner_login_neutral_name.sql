-- The owner's login shows no person's name anywhere in the CRM. It reads "Leadership".
-- Display only: the login, its id, email, role and every access rule that points at it are untouched.
--
--   1. The login's own name fields (user_profile) become "Leadership". Every server-side list and history
--      that resolves a name from that row (pickers, "created by", task and approval text, email sender names)
--      then reads the neutral label with no code change.
--   2. Stored free text that carries the old name and is not a legal or billing record is rewritten:
--      task_event.detail (fallback routing notes), ticket_message.author_name, and the login's email signature.
--      The old values are copied to owner_name_scrub_backup first (one row per column changed).
--   3. NOT rewritten, listed for the owner: audit_log (append-only), legal_audit, accounting_payment notes,
--      received / sent emails, pre_assessment referral contact, the AI developer intake request.
-- Matched by the account's id, never by name; the old text is built from pieces so this file never spells it.
set local lock_timeout = '3s';

create table if not exists public.owner_name_scrub_backup (
  id bigserial primary key,
  table_name text not null,
  row_id text not null,
  column_name text not null,
  old_value text,
  scrubbed_at timestamptz not null default now()
);
alter table public.owner_name_scrub_backup enable row level security;
revoke all on table public.owner_name_scrub_backup from public, anon, authenticated;
revoke all on sequence public.owner_name_scrub_backup_id_seq from public, anon, authenticated;
comment on table public.owner_name_scrub_backup is
  'Old values of text columns rewritten by 20261231010000_owner_login_neutral_name. RLS on, no client grant.';

do $$
declare
  v_owner constant uuid := '41e48971-5109-4b7f-b81c-02177f6cf06a';
  v_old   constant text := 'Tr' || 'oy Johns' || 'on';
  v_label constant text := 'Leadership';
begin
  -- 1. the login's name fields
  insert into public.owner_name_scrub_backup (table_name, row_id, column_name, old_value)
  select 'user_profile', id::text, c.col, c.val
  from public.user_profile up
  cross join lateral (values ('first_name', up.first_name), ('last_name', up.last_name),
                             ('display_name', up.display_name), ('email_signature', up.email_signature)) as c(col, val)
  where up.id = v_owner and c.val is not null;

  update public.user_profile
     set first_name = v_label,
         last_name = '',
         display_name = v_label,
         email_signature = case when email_signature is null then null else replace(email_signature, v_old, v_label) end
   where id = v_owner;

  -- 2. stored text that is neither legal nor billing
  insert into public.owner_name_scrub_backup (table_name, row_id, column_name, old_value)
  select 'task_event', id::text, 'detail', detail from public.task_event where detail like '%' || v_old || '%';
  update public.task_event set detail = replace(detail, v_old, v_label) where detail like '%' || v_old || '%';

  insert into public.owner_name_scrub_backup (table_name, row_id, column_name, old_value)
  select 'ticket_message', id::text, 'author_name', author_name from public.ticket_message where author_name = v_old;
  update public.ticket_message set author_name = v_label where author_name = v_old;
end $$;
