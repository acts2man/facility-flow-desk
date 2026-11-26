-- LIVE DRY RUN: applies the migration inside one DO block that ALWAYS ends in RAISE EXCEPTION (rolled back). Build the single
-- statement with: node scripts/time-off-cron-token-live-dry-run.mjs. Output: per function, whether removing the added line gives
-- the live hash back, the token line count, grants, and whether the vault secret is present. No names, emails or values.
do $dry$
declare v_out text := ''; r record;
begin
  execute $mig$
{{MIGRATION}}
  $mig$;
  for r in select * from (values
    ('ack_unavailability_request',   '3e45fb54995dd8ac51815912d61459ad', 6),
    ('escalate_stale_unavailability','14f6d1ec261d95b48160b41ff9348436', 8),
    ('notify_leads_unavailability',  '7d3a1134880dbdfd9cc46c98c76ec874', 8)) v(fn, live_md5, indent)
  loop
    v_out := v_out || rpad(r.fn, 32) || ' stripped_hash_matches_live=' ||
      (select md5(replace(p.prosrc, repeat(' ', r.indent) || '''cron_token'', (select decrypted_secret from vault.decrypted_secrets where name = ''timesheet_cron_token''),' || E'\n', '')) = r.live_md5
         from pg_proc p where p.proname = r.fn) ||
      ' token_lines=' || (select (length(p.prosrc) - length(replace(p.prosrc, '''cron_token'',', ''))) / length('''cron_token'',') from pg_proc p where p.proname = r.fn) || E'\n';
  end loop;
  v_out := v_out || 'escalate execute: anon=' || has_function_privilege('anon','public.escalate_stale_unavailability()','execute')
    || ' authenticated=' || has_function_privilege('authenticated','public.escalate_stale_unavailability()','execute')
    || ' service_role=' || has_function_privilege('service_role','public.escalate_stale_unavailability()','execute') || E'\n'
    || 'vault secret present and non-blank: ' || exists (select 1 from vault.decrypted_secrets where name = 'timesheet_cron_token' and coalesce(decrypted_secret,'') <> '');
  raise exception E'DRY RUN (rolled back, nothing persisted):\n%', v_out;
end
$dry$;
