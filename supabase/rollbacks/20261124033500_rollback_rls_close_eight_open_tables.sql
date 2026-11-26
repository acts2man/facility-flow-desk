-- ROLLBACK for supabase/migrations/20261124033500_rls_close_eight_open_tables.sql.  Written as an emergency undo; not applied.
--
-- ONE STEP. This file lives in supabase/rollbacks/, NOT supabase/migrations/, on purpose: the production applier runs every
-- pending file in supabase/migrations on merge to main, so a rollback left there would undo the migration the moment it
-- merged. To use it, in an emergency: copy it to supabase/migrations/ under a version LATER than max(version) in the live
-- ledger (CLAUDE.md section 0A rules 1 and 3), merge that, and verify. Break-glass over MCP follows section 0A rule 7.
--
-- WHAT IT RESTORES (the state read from live on 2026-11-24 before the migration):
--   * row level security OFF and no policy on the eight tables;
--   * `authenticated` holds TRUNCATE, REFERENCES and TRIGGER again (every other privilege was never taken away);
--   * `anon` holds nothing - exactly as before, so nothing is granted to it here;
--   * the view and the five gate functions are gone.
-- WHAT IT DOES NOT TOUCH: any row, any other table, function, policy or cron job. It cannot lose data.
-- The pre-migration per-table ACL hash was md5 4f8866650301b0542a35e8e83ce790b1 on all eight tables; the self-check at the
-- bottom refuses to commit unless that is what the tables carry again.
--
-- This restores the OPEN state. That state is the problem the migration solves; use this only if the migration breaks a
-- screen that cannot wait for a fix-forward.

drop view if exists public.staff_payroll_adjustment_floor;

do $undo$
declare t text;
begin
  foreach t in array array['resident_contact','resident_status_history','resident_transportation',
                           'resident_transportation_profile','lead_condition','cardholder_contact',
                           'staff_llc_ach_enrollment','staff_payroll_adjustment'] loop
    -- every policy on the table (this migration's, by whatever name), so RLS can be switched off cleanly
    declare pol record;
    begin
      for pol in select polname from pg_policy where polrelid = ('public.' || t)::regclass loop
        execute format('drop policy if exists %I on public.%I', pol.polname, t);
      end loop;
    end;
    execute format('alter table public.%I disable row level security', t);
    execute format('grant truncate, references, trigger on public.%I to authenticated', t);
  end loop;
end $undo$;

drop function if exists public.can_open_resident_records();
drop function if exists public.can_use_cardholder_contacts(boolean);
drop function if exists public.can_manage_ach_enrollment();
drop function if exists public.can_manage_payroll_adjustments();
drop function if exists public.can_adjust_staff_pay(uuid, text);

do $check$
declare t text;
begin
  foreach t in array array['resident_contact','resident_status_history','resident_transportation',
                           'resident_transportation_profile','lead_condition','cardholder_contact',
                           'staff_llc_ach_enrollment','staff_payroll_adjustment'] loop
    if (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception 'rollback: RLS is still on for %', t;
    end if;
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass) then
      raise exception 'rollback: a policy remains on %', t;
    end if;
    if md5(coalesce((select relacl::text from pg_class where oid = ('public.' || t)::regclass), '')) <> '4f8866650301b0542a35e8e83ce790b1' then
      raise exception 'rollback: % does not carry its pre-migration privileges', t;
    end if;
  end loop;
  if to_regclass('public.staff_payroll_adjustment_floor') is not null
     or to_regprocedure('public.can_open_resident_records()') is not null
     or to_regprocedure('public.can_use_cardholder_contacts(boolean)') is not null
     or to_regprocedure('public.can_manage_ach_enrollment()') is not null
     or to_regprocedure('public.can_manage_payroll_adjustments()') is not null
     or to_regprocedure('public.can_adjust_staff_pay(uuid,text)') is not null then
    raise exception 'rollback: a migration object still exists';
  end if;
end $check$;
