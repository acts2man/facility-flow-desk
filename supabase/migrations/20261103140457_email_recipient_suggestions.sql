-- Email recipient suggestions (To / CC / BCC) + "Save as contact".
-- Approved by the owner 2026-11-01; access rules updated 2026-11-03 to match
-- PR #996 at commit 23eced7 (role-based team-inbox grants; office_manager also
-- gets the LLC/workforce inboxes). Dry run:
-- supabase/tests/email_recipient_suggestions/01_rollback_test.sql
--
-- New objects only. No existing row is inserted, updated or deleted.
--   1. public.email_recipient_access()           -- who can open which threads (twin of src/lib/threadAccess.js)
--   2. public.email_recipient_suggestions(q, n)   -- ranked addresses from threads the caller can open + saved contacts
--   3. public.save_communication_contact(e, name) -- saves one address to communication_contact, never twice
--   4. unique index communication_contact_email_lower_uniq (one saved contact per address)
--
-- All three functions are SECURITY INVOKER: they can never read more than the
-- caller's own table grants allow. They touch only communication_thread,
-- communication_message, communication_contact, user_profile and
-- functional_assignment. Nothing here reads or writes resident, lead,
-- billing_contact, invoice, payment or payout tables.

-- 1 ── Access descriptor for the signed-in user ──────────────────────────────
-- SQL twin of src/lib/threadAccess.js (PR #996): isSupervisorAccess,
-- getAccessibleDepartments and getWorkforceInboxScope. Keep both in sync;
-- emailRecipients.test.js fails if they drift.
--   functional role = the PRIMARY functional_assignment.assigned_role (legacy
--     aliases mapped); a platform admin with no row defaults to app_manager,
--     as AuthContext does. additional_roles are not used.
--   is_supervisor   = platform role 'admin', or functional role
--                     executive_director / app_manager / executive / director.
--                     Sees every thread.
--   departments     = getAccessibleDepartments():
--                     supervisors → the five standard team inboxes;
--                     everyone else → own departments (user_profile.departments,
--                     else legacy department) PLUS the role grants
--                       accounting_manager, resident_services_coordinator →
--                         billing, accounting, resident_services, placement
--                       office_manager → those four + admin
--                     with 'admin' removed unless the role is office_manager.
--   workforce_all   = getWorkforceInboxScope(): home_director / compliance_manager /
--                     office_manager see every LLC/workforce team thread
--                     (WORKFORCE_INBOX_ROLES; office_manager added by #996 commit
--                     23eced7, owner decision 2026-11-03). This is the LLC grant
--                     only; it never adds a standard inbox. Anyone with 'workforce'
--                     in their own departments still matches those threads through
--                     `departments`.
create or replace function public.email_recipient_access()
returns table (user_id uuid, user_email text, is_supervisor boolean, workforce_all boolean, departments text[])
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with me as (
    select up.id, up.email,
      (coalesce(up.role = 'admin', false) or coalesce(up.is_admin, false)) as is_platform_admin,
      coalesce(up.role = 'admin', false) as role_admin,
      coalesce(
        case when jsonb_typeof(up.departments) = 'array' and jsonb_array_length(up.departments) > 0
             then (select array_agg(d) from jsonb_array_elements_text(up.departments) d where d <> '') end,
        case when nullif(up.department, '') is not null then array[up.department] end,
        '{}'::text[]) as own_departments,
      (select case fa.assigned_role
                when 'care_home_admin'    then 'home_admin'
                when 'care_home_director' then 'home_director'
                when 'care_home_staff'    then 'caregiver'
                else fa.assigned_role end
         from functional_assignment fa
        where fa.user_email = up.email
        limit 1) as frole
    from user_profile up
    where up.id = auth.uid()
  ),
  r as (
    select me.*,
      coalesce(me.frole, case when me.is_platform_admin then 'app_manager' end) as role,
      me.role_admin
        or coalesce(coalesce(me.frole, case when me.is_platform_admin then 'app_manager' end)
             in ('executive_director', 'app_manager', 'executive', 'director'), false) as sup
    from me
  ),
  g as (
    select r.*,
      -- ROLE_INBOX_GRANTS in src/lib/threadAccess.js
      case r.role
        when 'accounting_manager'            then array['billing', 'accounting', 'resident_services', 'placement']
        when 'resident_services_coordinator' then array['billing', 'accounting', 'resident_services', 'placement']
        when 'office_manager'                then array['placement', 'accounting', 'resident_services', 'billing', 'admin']
        else '{}'::text[]
      end as grants
    from r
  )
  select g.id, g.email, g.sup,
    -- WORKFORCE_INBOX_ROLES in src/lib/threadAccess.js
    coalesce(g.role in ('home_director', 'compliance_manager', 'office_manager'), false),
    case
      -- STANDARD_TEAM_INBOXES
      when g.sup then array['placement', 'accounting', 'resident_services', 'billing', 'admin']
      else coalesce((
        select array_agg(distinct d order by d)
        from unnest(g.own_departments || g.grants) d
        -- ADMIN_INBOX_ROLES in src/lib/threadAccess.js
        where d <> 'admin' or g.role in ('office_manager')
      ), '{}'::text[])
    end
  from g
$$;

-- 2 ── Suggestions ────────────────────────────────────────────────────────────
-- Ranking: (a) the address or a word of the name STARTS with what was typed,
-- then (b) score = sum over every message that used the address of
-- 0.5 ^ (age in days / 30) — recent and frequent both raise it — then
-- (c) last used, newest first. Saved contacts with no mail history still match.
-- Excluded: junk / deleted threads, the CRM's own sacseniorcarecrm.com
-- addresses (team members are suggested from the user directory instead),
-- and no-reply / mailer-daemon style addresses.
create or replace function public.email_recipient_suggestions(p_query text, p_limit integer default 8)
returns table (email text, display_name text, is_saved_contact boolean,
               use_count integer, last_used_at timestamptz, score double precision)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with acc as (select * from email_recipient_access()),
  q as (
    select lower(btrim(coalesce(p_query, ''))) as q
  ),
  pat as (
    select q.q, '%' || replace(replace(replace(q.q, '\', '\\'), '%', '\%'), '_', '\_') || '%' as p
    from q where length(q.q) >= 1
  ),
  msgs as (
    select m.from_email, m.from_name, m.to_email, m.cc_email, m.bcc_email, m.created_at
    from communication_message m
    join communication_thread t on t.id::text = m.thread_id
    cross join acc
    cross join pat
    where m.channel = 'email'
      and coalesce(t.is_deleted, false) = false
      and coalesce(t.is_junk, false) = false
      and concat_ws(' ', m.from_email, m.from_name, m.to_email, m.cc_email, m.bcc_email) ilike pat.p
      and (
        acc.is_supervisor
        or (
          -- internal chat never carries email; refused for non-supervisors
          not (coalesce(t.source_channel, '') = 'internal' or coalesce(t.inbox_type, '') = 'internal'
               or coalesce(t.department_key, '') = 'internal')
          and (
            (t.inbox_type = 'personal' and (t.assigned_to = acc.user_id::text or t.assigned_to = acc.user_email))
            or (t.inbox_type = 'team' and (
                  (t.department_key = 'workforce' and acc.workforce_all)
                  or t.department_key = any(acc.departments)))
          )
        )
      )
  ),
  addr as (
    select lower(x[1]) as email,
           case when v.kind = 'from' and nullif(btrim(msgs.from_name), '') is not null
                     and msgs.from_name !~ '@' then btrim(msgs.from_name) end as nm,
           msgs.created_at
    from msgs
    cross join lateral (values ('from', msgs.from_email), ('to', msgs.to_email),
                               ('cc', msgs.cc_email), ('bcc', msgs.bcc_email)) v(kind, field)
    cross join lateral regexp_matches(coalesce(v.field, ''),
      '([A-Za-z0-9._%+''-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})', 'g') x
  ),
  hist as (
    select a.email,
           (array_agg(a.nm order by a.created_at desc) filter (where a.nm is not null))[1] as nm,
           count(*)::int as n,
           max(a.created_at) as last_at,
           sum(power(0.5, greatest(extract(epoch from (now() - a.created_at)), 0) / 86400.0 / 30.0)) as score
    from addr a
    group by a.email
  ),
  saved as (
    select distinct on (lower(btrim(c.email)))
           lower(btrim(c.email)) as email,
           nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), '') as nm,
           c.company
    from communication_contact c
    where c.email is not null and btrim(c.email) <> ''
    order by lower(btrim(c.email)), c.created_at
  ),
  merged as (
    select coalesce(s.email, h.email) as email,
           coalesce(s.nm, h.nm) as nm,
           s.company,
           s.email is not null as is_saved,
           coalesce(h.n, 0) as n,
           h.last_at,
           coalesce(h.score, 0) as score
    from hist h
    full join saved s on s.email = h.email
  )
  select mg.email, mg.nm, mg.is_saved, mg.n, mg.last_at, mg.score
  from merged mg, pat
  where (mg.email ilike pat.p or coalesce(mg.nm, '') ilike pat.p or coalesce(mg.company, '') ilike pat.p)
    and (mg.n > 0 or mg.is_saved)
    and mg.email !~ '@([a-z0-9-]+\.)*sacseniorcarecrm\.com$'
    and mg.email !~ '^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?)[@+.]'
  order by
    (mg.email like pat.q || '%'
      or exists (select 1 from regexp_split_to_table(lower(coalesce(mg.nm, '')), '[^a-z0-9]+') w
                 where w <> '' and w like pat.q || '%')) desc,
    mg.score desc,
    mg.last_at desc nulls last,
    mg.email
  limit least(greatest(coalesce(p_limit, 8), 1), 20)
$$;

-- 3 ── One saved contact per address ─────────────────────────────────────────
-- Live has 3 contacts and 0 duplicate addresses (checked 2026-11-01), so this
-- builds without touching any row. Blank / null emails are not covered.
create unique index if not exists communication_contact_email_lower_uniq
  on public.communication_contact (lower(btrim(email)))
  where email is not null and btrim(email) <> '';

-- 4 ── Save as contact ───────────────────────────────────────────────────────
-- Returns {"status": "created" | "exists", "id": <uuid>}. Never updates an
-- existing contact. Writes communication_contact only.
create or replace function public.save_communication_contact(p_email text, p_name text default null)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_name  text := nullif(btrim(coalesce(p_name, '')), '');
  v_first text;
  v_last  text;
  v_id    uuid;
begin
  if auth.uid() is null then
    raise exception 'Sign in to save a contact' using errcode = '42501';
  end if;
  if v_email !~ '^[a-z0-9._%+''-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$' then
    raise exception 'Not a valid email address: %', p_email using errcode = '22023';
  end if;

  select c.id into v_id
  from communication_contact c
  where lower(btrim(c.email)) = v_email
  order by c.created_at
  limit 1;
  if v_id is not null then
    return jsonb_build_object('status', 'exists', 'id', v_id);
  end if;

  if v_name is not null and v_name !~ '@' then
    v_first := split_part(v_name, ' ', 1);
    v_last  := nullif(btrim(substr(v_name, length(v_first) + 1)), '');
  end if;

  insert into communication_contact (email, first_name, last_name, source, created_by, last_activity_at)
  values (v_email, v_first, v_last, 'compose',
          (select up.email from user_profile up where up.id = auth.uid()), now())
  on conflict ((lower(btrim(email)))) where email is not null and btrim(email) <> ''
  do nothing
  returning id into v_id;

  if v_id is null then
    -- Someone saved the same address a moment earlier.
    select c.id into v_id from communication_contact c
    where lower(btrim(c.email)) = v_email order by c.created_at limit 1;
    return jsonb_build_object('status', 'exists', 'id', v_id);
  end if;
  return jsonb_build_object('status', 'created', 'id', v_id);
end;
$$;

revoke all on function public.email_recipient_access() from public, anon;
revoke all on function public.email_recipient_suggestions(text, integer) from public, anon;
revoke all on function public.save_communication_contact(text, text) from public, anon;
grant execute on function public.email_recipient_access() to authenticated;
grant execute on function public.email_recipient_suggestions(text, integer) to authenticated;
grant execute on function public.save_communication_contact(text, text) to authenticated;
