-- Puts every phone number back exactly as it was before 20261227010000 and removes the auto-format triggers.
-- Only restores a value that still holds what the migration wrote (a number edited since is left alone).
do $$
declare r record;
begin
  for r in select distinct table_name from public.phone_format_backup loop
    execute format('drop trigger if exists trg_normalize_phone on public.%I', r.table_name);
  end loop;
  for r in select * from public.phone_format_backup order by id desc loop
    execute format('update public.%I set %I = %L where id::text = %L and %I = %L',
      r.table_name, r.column_name, r.old_value, r.row_id, r.column_name, r.new_value);
  end loop;
end
$$;
-- public.phone_format_backup, normalize_us_phone() and normalize_phone_columns() are kept so the rollback can be re-checked.
