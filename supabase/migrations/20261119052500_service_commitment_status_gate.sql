-- ─────────────────────────────────────────────────────────────────────────────
-- THE FIX. Three changes to public.service_commitment_status(integer), and
-- nothing else.
--
--   1. ACCESS. The function is SECURITY DEFINER, so it reads
--      service_day_shortfall straight past that table's `sds_exec_only` RLS
--      policy. Until now it carried NO authorisation check of its own and
--      PUBLIC (so anon, the un-logged-in browser key) held EXECUTE. Anyone
--      with the project's anon key could read every person's service-day
--      history and the fee adjustment pending in the current pay window.
--      Now: EXECUTE is revoked from PUBLIC and anon, and the body refuses
--      anyone outside the allowed seats with errcode 42501.
--
--   2. PACIFIC DATE — a HARDENING change, not an active-bug fix. Read this
--      before quoting it as a defect.
--
--      CLAUDE.md § ABSOLUTE ARCHITECTURE RULES #10 says "Supabase runs in UTC,
--      so current_date ... yields the UTC date". THAT IS NOT TRUE OF THIS
--      PROJECT, verified on live 2026-11-19:
--
--        current_setting('TimeZone')                    -> America/Los_Angeles
--        current_date                                   -> 2026-11-18
--        (now() at time zone 'America/Los_Angeles')::date -> 2026-11-18
--        (now() at time zone 'UTC')::date               -> 2026-11-19
--
--      `TimeZone=America/Los_Angeles` is set in pg_db_role_setting on the
--      `postgres` database for ALL ROLES, and again on anon, authenticated,
--      authenticator, postgres and service_role. So `current_date` has been
--      returning the PACIFIC date for every client role all along, and the
--      window/pay_date corruption one would expect from a UTC database does
--      NOT occur here. No historical number is wrong because of this.
--
--      The change is still right, for two reasons that do not depend on the
--      UTC story: it satisfies rule 10 as written ("Never bare current_date"),
--      and it removes the function's dependence on a mutable session GUC that
--      lives outside version control. `current_date` is evaluated in the
--      caller's TimeZone; a role created without that setting, a connection
--      that sets its own, or a Supabase platform default change would all
--      silently move the answer. The explicit expression cannot.
--
--      (Rule 10's warning remains correct for Deno edge functions, which do
--      run in UTC. The rule conflates the two; that is worth correcting in
--      CLAUDE.md separately, and is NOT done in this PR.)
--
--   3. LANGUAGE. sql -> plpgsql, because a `raise exception ... using errcode`
--      needs a procedural body. Nothing else about the declaration moves.
--
-- UNCHANGED, DELIBERATELY:
--   * The return shape — same 9 columns, same names, same types, same order.
--   * The query itself, character for character, apart from the one
--     `current_date` -> Pacific expression.
--   * STABLE, SECURITY DEFINER, SET search_path TO 'public', and the
--     `p_year integer DEFAULT 2026` signature, so no call site has to change.
--   * public.is_exec() is NOT edited (CLAUDE.md: do not edit it).
--   * public.admin_pay_window(date) is NOT changed and keeps its open EXECUTE.
--     It is pure date arithmetic over its argument and reads no table, so it
--     discloses no data. Left alone to keep this PR to one function.
--
-- WHO MAY CALL IT, after this file:
--   * public.is_exec()        — an ACTIVE login whose PLATFORM role is 'admin'.
--   * public.can_run_payout() — the existing payroll tier, i.e.
--     _has_functional_role(app_manager, executive_director, office_manager).
--   Reusing can_run_payout() keeps one definition of the payout tier rather
--   than inventing a second list that could drift from it. Two properties of
--   that helper are worth stating plainly, because they are inherited, not
--   introduced here: it matches `additional_roles` as well as the primary
--   `assigned_role`, and it does not test user_profile.is_active. Measured on
--   live 2026-11-19: 5 logins pass it, all 5 hold the role as their PRIMARY
--   role, and all 5 are active — so today the wider reading admits nobody
--   extra. It is latent, not actual, and both paths are pinned by the proof so
--   a future change to them is visible. If either should deny, the fix belongs
--   in can_run_payout()/_has_functional_role, not in a second list here.
--
--   THIS GATE IS DELIBERATELY WIDER THAN THE TABLE'S OWN RLS. `service_day_
--   shortfall`'s only policy, `sds_exec_only`, is `is_exec()` — platform
--   admins, 4 live logins. This function admits `is_exec() OR
--   can_run_payout()`, which is 5: the extra seat is one `office_manager`
--   whose platform role is not `admin`. So that seat gets rows from this
--   function and zero rows reading the table directly. That is intended, not
--   an oversight: CLAUDE.md § USER ROLES documents `office_manager`
--   ("Operations Supervisor") as an owner-tier seat, owner-confirmed
--   2026-09-11, and the service-day commitment drives the admin payout
--   window, which is squarely that seat's work. Relative to the function's
--   PREVIOUS state this is an enormous narrowing — before this file, every
--   authenticated caller AND anon got every row. If the owner would rather
--   the function match the table exactly, drop `or public.can_run_payout()`
--   and the four payout-tier assertions in the proof flip to deny.
--
-- SAFE TO APPLY: no caller breaks. Searched the whole repo, every edge function
-- under supabase/functions, and all 44 live cron jobs on 2026-11-19 — there is
-- no caller of service_commitment_status anywhere. The only repo mention is the
-- schema snapshot docs/agent/context/db-baseline.json, which is not a call.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.service_commitment_status(p_year integer DEFAULT 2026)
 RETURNS TABLE(person_name text, total_logged numeric, counting_days numeric, partial_days numeric, beyond_commitment numeric, exempt boolean, this_window text, pay_date date, adjust_this_window numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- Authorisation reads the REAL auth.uid() (CLAUDE.md § Audit / stamp
  -- attribution: effective_actor_uuid() is for "who did it", never for
  -- "may they"). Both helpers already do that.
  if not (public.is_exec() or public.can_run_payout()) then
    raise exception 'Not authorised. Service commitment data is restricted to executives and the payout tier.'
      using errcode = '42501';
  end if;

  return query
  with ranked as (
    select d.person_name, d.service_date, d.day_fraction,
           sum(case when d.day_fraction = 1.0 then 1 else 0 end)
             over (partition by d.person_name order by d.service_date
                   rows between unbounded preceding and current row) as running_whole
    from service_day_shortfall d
    where extract(year from d.service_date) = p_year
  ),
  -- Pacific calendar date, not the UTC one. Every column here is aliased and
  -- every reference to it qualified: under plpgsql the OUT column names
  -- (person_name, pay_date, exempt, ...) are also variables, so a bare
  -- `pay_date` is ambiguous and the function would fail at run time.
  cur as (select w.window_start, w.window_label, w.pay_date
            from admin_pay_window((now() at time zone 'America/Los_Angeles')::date) w),
  agg as (
    select r.person_name,
           sum(r.day_fraction) as total_logged,
           sum(case when r.day_fraction = 1.0 then 1 else 0 end)::numeric as counting_days,
           sum(case when r.day_fraction = 0.5 then 0.5 else 0 end)::numeric as partial_days,
           sum(case when r.day_fraction = 1.0 and r.running_whole > 11
                     and (select w2.window_start from admin_pay_window(r.service_date) w2) = (select cur.window_start from cur)
                    then 1 else 0 end)::numeric as adjustable
    from ranked r group by 1
  )
  select a.person_name, a.total_logged, a.counting_days, a.partial_days,
         greatest(a.counting_days - coalesce(ap.service_days_committed,11), 0),
         coalesce(ap.service_commitment_exempt,false),
         (select cur.window_label from cur), (select cur.pay_date from cur),
         case when coalesce(ap.service_commitment_exempt,false) then 0 else a.adjustable end
  from agg a
  left join admin_personnel ap on ap.full_legal_name = a.person_name
  order by 5 desc, 3 desc;
end;
$function$
;

-- Close the open door. `from public` removes the implicit PUBLIC grant that a
-- CREATE FUNCTION hands out; `from anon` removes Supabase's explicit one.
--
-- `authenticated` keeps EXECUTE because the body is the gate for logged-in
-- callers. `service_role` keeps it only to leave live's ACL as it is, but the
-- grant is INERT: a service-role connection carries no `auth.uid()`, so both
-- is_exec() and can_run_payout() are false and the body refuses it with 42501.
-- There is no service-role caller today. An edge function that needs this data
-- in future must not simply use the service key and expect it to work — it
-- would need its own explicit, audited path.
revoke execute on function public.service_commitment_status(integer) from public;
revoke execute on function public.service_commitment_status(integer) from anon;
grant  execute on function public.service_commitment_status(integer) to authenticated, service_role;
