-- Security S2: run ai_readonly_query as a limited read-only role.
--
-- Before: public.ai_readonly_query(text) was SECURITY DEFINER owned by
-- postgres (BYPASSRLS, owner of nearly everything), so any SELECT it ran could
-- read vault.decrypted_secrets (the service-role key, ssn_enc_key, the cron
-- tokens), auth.users, storage, cron.job (which holds a cron token literal),
-- the migration ledger, and every encrypted SSN / tax-ID column. Since #880 only
-- service_role may call it; its only caller is the ai-triage-ticket edge
-- function, which feeds it SQL written by a model.
--
-- After:
--   * public.ai_readonly_query(text) keeps its name, signature and return type
--     (the edge function is unchanged), but is SECURITY INVOKER, rejects
--     queries naming restricted schemas / functions, and hands off to
--   * ai_sandbox.run_readonly(text), SECURITY DEFINER owned by the new NOLOGIN
--     role ai_readonly_reader. The model's SQL therefore executes with ONLY
--     ai_readonly_reader's privileges:
--       - USAGE on schema public. No grant on vault, auth, storage, cron,
--         supabase_migrations, extensions... (it still inherits what PUBLIC
--         holds everywhere — see "Residual exposure" below).
--       - SELECT on an explicit allow-list of the tables the triage function
--         actually reads (derived from the 425 queries in ai_query_log),
--         column-restricted where a table holds identifiers or medical data.
--       - BYPASSRLS, so allow-listed tables read the same as before; the grants
--         are what limit it. No table outside the list is readable at all.
--   * Before executing, run_readonly blanks the request.* settings PostgREST
--     puts in the session (request.headers carries the caller's Authorization
--     header, i.e. the service key), then forces the transaction read-only with
--     an 8s statement timeout, exactly as before.
--   * Both functions are executable by service_role only. Default privileges in
--     this project grant new functions to anon/authenticated BY NAME, so those
--     are revoked explicitly.
--
-- The migration ends with self-checks that RAISE (aborting the migration) if
-- the reader can reach any secret or sensitive column.
--
-- Residual exposure this migration CANNOT close (needs a platform/dashboard fix
-- or a change owned elsewhere; see the PR description):
--   * net.http_request_queue / net._http_response are granted ALL to PUBLIC by
--     supabase_admin, so every role can read them. Blocked here only by the
--     keyword filter.
--   * public.reveal_ssn / public.edit_ssn / public.drain_timesheet_link_dispatch
--     are SECURITY DEFINER, read the vault, and are executable by PUBLIC. From
--     this path they are inert: auth.uid() is blank (so the SSN functions
--     return not_authorized before decrypting), the transaction is read-only (so
--     drain cannot post), and the keyword filter rejects them by name. Their
--     grants belong to the PIN / timesheet owners and are not changed here.
--
-- Not touched: the PIN / SSN SQL functions, ssn_access_log, resident_document
-- and its triggers/RLS, storage buckets.

-- ── 1. Role ────────────────────────────────────────────────────────────────
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'ai_readonly_reader') then
    create role ai_readonly_reader nologin noinherit bypassrls;
  end if;
end
$$;
comment on role ai_readonly_reader is
  'Executes model-written SQL for ai_readonly_query. SELECT on an allow-list only. NOLOGIN.';

-- The applier must be able to SET ROLE to it to hand it function ownership.
grant ai_readonly_reader to current_user;

-- ── 2. Private schema (not exposed through the Data API) ───────────────────
create schema if not exists ai_sandbox authorization ai_readonly_reader;
revoke all on schema ai_sandbox from public;
revoke all on schema ai_sandbox from anon;
revoke all on schema ai_sandbox from authenticated;
grant usage on schema ai_sandbox to service_role;

-- ── 3. Allow-list ──────────────────────────────────────────────────────────
grant usage on schema public to ai_readonly_reader;

do $$
declare
  -- relation => columns withheld (empty array = whole table readable)
  allow constant jsonb := jsonb_build_object(
    'resident',                to_jsonb(array['date_of_birth','medi_cal_cin','primary_diagnosis','health_summary','allergies','code_status']),
    'bed_lease_resident',      to_jsonb(array['dob']),
    'llc',                     to_jsonb(array['ein']),
    'billing_profile',         '[]'::jsonb,
    'payer_alias',             '[]'::jsonb,
    'accounting_invoice',      '[]'::jsonb,
    'accounting_payment',      '[]'::jsonb,
    'invoice_line_item',       '[]'::jsonb,
    'assignment',              '[]'::jsonb,
    'bed',                     '[]'::jsonb,
    'room',                    '[]'::jsonb,
    'facility',                '[]'::jsonb,
    'support_ticket',          '[]'::jsonb,
    'ticket_message',          '[]'::jsonb,
    'resident_hold_event',     '[]'::jsonb,
    'v_active_resident_holds', '[]'::jsonb,
    'resident_alert',          '[]'::jsonb,
    'pni_statement',           '[]'::jsonb,
    'billing_audit_log',       '[]'::jsonb,
    'promise_to_pay',          '[]'::jsonb,
    'intercompany_transfer',   '[]'::jsonb,
    'collection_case',         '[]'::jsonb,
    'collection_effort',       '[]'::jsonb,
    'app_config',              '[]'::jsonb
  );
  rel text;
  withheld text[];
  cols text;
begin
  for rel, withheld in
    select key, array(select jsonb_array_elements_text(value)) from jsonb_each(allow)
  loop
    if to_regclass('public.' || quote_ident(rel)) is null then
      raise exception 'ai_readonly allow-list: public.% does not exist', rel;
    end if;
    if cardinality(withheld) = 0 then
      execute format('grant select on public.%I to ai_readonly_reader', rel);
    else
      select string_agg(quote_ident(column_name::text), ', ' order by ordinal_position)
        into cols
        from information_schema.columns
       where table_schema = 'public' and table_name = rel
         and column_name::text <> all (withheld);
      execute format('grant select (%s) on public.%I to ai_readonly_reader', cols, rel);
    end if;
  end loop;
end
$$;

-- ── 4. The executor (runs as ai_readonly_reader) ───────────────────────────
create or replace function ai_sandbox.run_readonly(query text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog, pg_temp
as $fn$
declare
  q text := btrim(coalesce(query, ''));
  lower_q text;
  result jsonb;
begin
  if right(q, 1) = ';' then q := btrim(left(q, length(q) - 1)); end if;
  lower_q := lower(q);
  if left(lower_q, 6) <> 'select' and left(lower_q, 4) <> 'with' then
    raise exception 'ai_readonly_query: only SELECT/WITH queries are allowed';
  end if;
  if position(';' in q) > 0 then
    raise exception 'ai_readonly_query: multiple statements are not allowed';
  end if;

  -- PostgREST stores the caller's request in these settings; request.headers
  -- includes the Authorization header (the service key). Blank them so the
  -- model's SQL cannot read them back with current_setting().
  perform set_config('request.headers',          '', true);
  perform set_config('request.cookies',          '', true);
  perform set_config('request.jwt.claims',       '', true);
  perform set_config('request.jwt.claim.sub',    '', true);
  perform set_config('request.jwt.claim.role',   '', true);
  perform set_config('request.jwt.claim.email',  '', true);

  set local transaction_read_only = on;   -- hard read-only guarantee
  set local statement_timeout = '8s';
  execute format(
    'select coalesce(jsonb_agg(t), ''[]''::jsonb) from (select * from (%s) sub limit 1000) t', q
  ) into result;
  return result;
end
$fn$;

alter function ai_sandbox.run_readonly(text) owner to ai_readonly_reader;
revoke all on function ai_sandbox.run_readonly(text) from public;
revoke all on function ai_sandbox.run_readonly(text) from anon;
revoke all on function ai_sandbox.run_readonly(text) from authenticated;
grant execute on function ai_sandbox.run_readonly(text) to service_role;

-- ── 5. Public entry point (same signature; now SECURITY INVOKER) ───────────
create or replace function public.ai_readonly_query(query text)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $fn$
begin
  -- Defense in depth only; the reader's privileges are the real boundary.
  if query ~* '"?\m(vault|auth|storage|cron|net|supabase_migrations|supabase_functions|pgsodium|pgsodium_masks|realtime|graphql|graphql_public|extensions|ai_sandbox|pgbouncer)"?\s*\.'
     or query ~* '\m(pg_read_file|pg_read_binary_file|pg_ls_dir|pg_stat_file|lo_import|lo_export|lo_get|dblink\w*|set_config|current_setting|pgp_\w+|crypt|gen_salt|decrypt\w*|reveal_\w*|edit_ssn|drain_\w*|http\w*|query_to_xml\w*|query_to_json\w*|table_to_xml\w*|cursor_to_xml\w*|schema_to_xml\w*|database_to_xml\w*)\s*\('
     or query ~* '\m(_http_response|http_request_queue)\M'
  then
    raise exception 'ai_readonly_query: query references a restricted schema or function';
  end if;
  return ai_sandbox.run_readonly(query);
end
$fn$;

revoke all on function public.ai_readonly_query(text) from public;
revoke all on function public.ai_readonly_query(text) from anon;
revoke all on function public.ai_readonly_query(text) from authenticated;
grant execute on function public.ai_readonly_query(text) to service_role;

-- ── 6. Self-checks: abort the migration if anything sensitive is reachable ──
do $$
declare
  r record;
  bad text[] := '{}';
begin
  -- Platform schemas: no readable relation.
  --
  -- KNOWN EXCEPTION — schema net (pg_net). Its tables http_request_queue and
  -- _http_response are owned by supabase_admin and granted ALL to PUBLIC by
  -- supabase_admin, so EVERY role (anon, authenticated and this reader too)
  -- holds SELECT on them, and postgres — not the grantor — cannot revoke it.
  -- It is excluded from this check; ai_readonly_query's keyword filter rejects
  -- any query naming net.* or a dynamic-SQL function (query_to_xml etc.), and
  -- the real fix is a dashboard/platform change (see the PR description).
  for r in
    select n.nspname, c.relname
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname in ('vault','auth','storage','cron','supabase_migrations',
                         'supabase_functions','pgsodium','realtime','extensions')
       and c.relkind in ('r','v','m','p','f')
  loop
    if has_schema_privilege('ai_readonly_reader', r.nspname, 'USAGE')
       and has_table_privilege('ai_readonly_reader', format('%I.%I', r.nspname, r.relname), 'SELECT') then
      bad := bad || (r.nspname || '.' || r.relname);
    end if;
  end loop;

  -- sensitive columns anywhere in public (by name)
  for r in
    select c.table_name, c.column_name
      from information_schema.columns c
     where c.table_schema = 'public'
       and (c.column_name ~* '(ssn|tax_id|encrypt|secret|password|token|pin_hash|routing|account_number|^ein$|date_of_birth|^dob$|medi_cal_cin)')
  loop
    if has_column_privilege('ai_readonly_reader', format('public.%I', r.table_name::text), r.column_name::text, 'SELECT') then
      bad := bad || (r.table_name || '.' || r.column_name);
    end if;
  end loop;

  -- tables that must stay unreadable in full
  for r in select unnest(array['user_profile','staff','vendor','insurance_policy','admin_personnel',
                                'facility_license','facility_utility_account','ai_query_log',
                                'ssn_access_log','resident_document','communication_message',
                                'vendor_tax_id_legacy_backup_20260904']) t loop
    if to_regclass('public.' || r.t) is not null
       and has_table_privilege('ai_readonly_reader', 'public.' || r.t, 'SELECT') then
      bad := bad || ('table ' || r.t);
    end if;
  end loop;

  if has_function_privilege('anon', 'public.ai_readonly_query(text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.ai_readonly_query(text)', 'EXECUTE')
     or has_function_privilege('anon', 'ai_sandbox.run_readonly(text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'ai_sandbox.run_readonly(text)', 'EXECUTE') then
    bad := bad || 'anon/authenticated can execute'::text;
  end if;

  -- The keyword filter must reject the pg_net tables (see KNOWN EXCEPTION above).
  -- A rejected query raises before anything executes.
  begin
    perform public.ai_readonly_query('select count(*) from net._http_response');
    bad := bad || 'filter did not block net._http_response'::text;
  exception when raise_exception then
    null;  -- blocked, as intended
  end;

  if cardinality(bad) > 0 then
    raise exception 'ai_readonly_reader self-check failed: %', array_to_string(bad, ', ');
  end if;
end
$$;
