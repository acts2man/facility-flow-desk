-- STEP 3 (READ-ONLY). Lists deactivated accounts whose Auth login is NOT fully
-- locked: not banned (or the ban has expired), or still holding sessions or
-- unrevoked refresh tokens. Nothing here writes anything; apply nothing to
-- existing accounts without the owner's explicit go.
--
-- Run query A for the list, query B for the one-line summary, query C for the
-- baseline of every existing ban (record it before and after any later change).

-- A. The list. Includes a profile with no Auth user (u.id is null), if any.
select
  up.id,
  up.email,
  up.role,
  up.is_active,
  u.banned_until,
  (u.banned_until is not null and u.banned_until > now())                          as banned_now,
  (select count(*) from auth.sessions s where s.user_id = up.id)                   as sessions,
  (select count(*) from auth.refresh_tokens r
    where r.user_id = up.id::text and not r.revoked)                               as unrevoked_refresh_tokens,
  u.last_sign_in_at,
  case
    when u.id is null then 'no Auth user'
    when not (u.banned_until is not null and u.banned_until > now()) then 'not banned'
    else 'banned but still has sessions/tokens'
  end                                                                              as why_listed
from public.user_profile up
left join auth.users u on u.id = up.id
where up.is_active is not true
  and (
        u.id is null
     or u.banned_until is null
     or u.banned_until <= now()
     or exists (select 1 from auth.sessions s where s.user_id = up.id)
     or exists (select 1 from auth.refresh_tokens r where r.user_id = up.id::text and not r.revoked)
  )
order by up.email;

-- B. Summary.
select
  count(*) filter (where up.is_active is not true)                                              as inactive_profiles,
  count(*) filter (where up.is_active is not true
                     and u.banned_until is not null and u.banned_until > now())                 as inactive_and_banned,
  count(*) filter (where up.is_active is not true
                     and not (u.banned_until is not null and u.banned_until > now()))           as inactive_not_banned,
  count(*) filter (where up.is_active is not true
                     and exists (select 1 from auth.sessions s where s.user_id = up.id))        as inactive_with_sessions,
  count(*) filter (where up.is_active is true
                     and u.banned_until is not null and u.banned_until > now())                 as ACTIVE_but_banned
from public.user_profile up
left join auth.users u on u.id = up.id;

-- C. Baseline of every ban that exists today (must be identical before/after).
select id, email, banned_until
  from auth.users
 where banned_until is not null
 order by banned_until, id;
