-- After applying the migration a second time: one trigger of each, data intact.
\set ON_ERROR_STOP on
do $$ declare n int; begin
  select count(*) into n from pg_trigger where tgrelid = 'public.resident'::regclass
     and tgname in ('trg_resident_discharge_date_changed', 'trg_resident_do_not_readmit_guard');
  if n <> 2 then raise exception 'FAIL: expected 2 new triggers after re-run, got %', n; end if;
  select count(*) into n from public.task where task_type = 'discharge_billing_review';
  if n <> 3 then raise exception 'FAIL: review task count % after re-run', n; end if;
  if has_function_privilege('anon', 'public.edit_resident_discharge(uuid,date,text,text)', 'execute')
     or has_function_privilege('anon', 'public.clear_resident_do_not_readmit(uuid,text)', 'execute')
     or has_function_privilege('authenticated', 'public.create_discharge_billing_review_task_for(public.resident)', 'execute') then
    raise exception 'FAIL: grants';
  end if;
  raise notice 'ok: migration re-runs cleanly; anon cannot call the new RPCs; internal helpers not callable by authenticated';
end $$;
