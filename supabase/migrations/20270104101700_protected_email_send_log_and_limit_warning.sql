-- Protected email (Paubox): one row per email sent, and a warning BEFORE the plan's limit is used up.
--
-- WHY. The plan allows a number of protected emails a day and a month, each person on an email (To, CC, BCC) counting as
-- one. The CRM only found out when Paubox refused an email. Now the CRM counts what it sends and alerts the executives
-- once at 80% of a limit, and once when it is used up.
--
-- It is also the "do not send twice" check for the MasterCare packets: Paubox has no retry key of its own, so a send is
-- written here BEFORE it goes out. A second try with the same key gets the first answer back instead of a second email.
--
-- WHO CAN READ / WRITE: no signed-in login and no anon, on either table. Only the service role (edge functions), through
-- the two functions below. No address, name or subject is stored. The limits change only by a migration.

create table public.protected_email_limit (
  only_row boolean primary key default true check (only_row),
  daily_limit integer not null check (daily_limit > 0),
  monthly_limit integer not null check (monthly_limit > 0),
  warn_percent integer not null check (warn_percent between 1 and 99)
);
insert into public.protected_email_limit (daily_limit, monthly_limit, warn_percent) values (100, 1000, 80);

create table public.protected_email_send (
  send_key text primary key check (char_length(send_key) between 8 and 200),
  source text not null check (source ~ '^[a-z-]{3,40}$'),
  recipients integer not null check (recipients > 0),
  status text not null check (status in ('sending', 'sent')),
  tracking_id text,
  created_at timestamptz not null default now(),
  constraint protected_email_send_sent_has_id check (status <> 'sent' or tracking_id is not null)
);
create index protected_email_send_created_idx on public.protected_email_send (created_at);

alter table public.protected_email_limit enable row level security;
alter table public.protected_email_send enable row level security;
revoke all on public.protected_email_limit, public.protected_email_send from public, anon, authenticated, service_role;

-- One alert per period and level, ever: resolving it does not bring it back. p_http 402 / 429 = Paubox itself said the
-- month / day is used up. Paubox's day starts at midnight UTC.
create function public.protected_email_limit_alerts(p_http integer default null) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_lim public.protected_email_limit%rowtype; v_utc timestamp := now() at time zone 'utc'; v_made integer := 0;
  r record; v_full boolean; v_key text; v_prefix text; v_body text; v_mail text; v_resets text;
begin
  select * into v_lim from public.protected_email_limit;
  if not found then return 0; end if;
  for r in
    select x.period, x.starts, x.cap, x.http,
           (select coalesce(sum(s.recipients), 0)::integer from public.protected_email_send s
             where s.created_at >= x.starts at time zone 'utc') as used
      from (values ('day', date_trunc('day', v_utc), v_lim.daily_limit, 429),
                   ('month', date_trunc('month', v_utc), v_lim.monthly_limit, 402)) x(period, starts, cap, http)
  loop
    v_prefix := 'protected_email_limit:' || r.period || ':' || to_char(r.starts, 'YYYY-MM-DD') || ':';
    -- An alert about an earlier day or month is over.
    update public.system_alert set resolved_at = now(), resolved_by = 'system (auto)'
     where alert_type = 'protected_email_limit' and resolved_at is null
       and context_key like 'protected_email_limit:' || r.period || ':%' and not starts_with(context_key, v_prefix);
    v_full := r.used >= r.cap or p_http is not distinct from r.http;
    continue when not v_full and r.used * 100 < r.cap * v_lim.warn_percent;
    v_key := v_prefix || case when v_full then 'full' else 'near' end;
    continue when exists (select 1 from public.system_alert a where a.context_key in (v_key, v_prefix || 'full'));
    if v_full then
      update public.system_alert set resolved_at = now(), resolved_by = 'system (auto)'
       where context_key = v_prefix || 'near' and resolved_at is null;
    end if;
    v_resets := case r.period
      when 'day' then 'The count starts over at ' || to_char(((r.starts + interval '1 day') at time zone 'utc') at time zone 'America/Los_Angeles', 'FMHH12 AM') || ' Pacific.'
      else 'The count starts over next month.' end;
    insert into public.system_alert (alert_domain, alert_type, severity, assigned_role, notify_roles, triggered_at, context_key, title, description)
    values ('system', 'protected_email_limit', case when v_full then 'critical' else 'warning' end,
      'executive_director', array['executive_director', 'app_manager'], now(), v_key,
      case when v_full then 'Protected email limit reached for the ' else 'Protected email is close to its limit for the ' end || r.period,
      format('The CRM has sent %s of %s protected emails %s. Each person on an email counts as one. %s %s To raise the limit, move to a bigger Paubox plan, then have the new number set in the CRM.',
        r.used, r.cap, case r.period when 'day' then 'today' else 'this month' end,
        case when v_full then 'More protected emails will be refused until then.' else 'Protected emails are refused once it is used up.' end, v_resets))
    on conflict do nothing;
    if not found then continue; end if;
    v_made := v_made + 1;
    v_body := case when v_full then 'Protected email has reached its limit for the ' else 'Protected email is close to its limit for the ' end || r.period || '. Open the CRM.';
    for v_mail in
      select distinct up.email from public.user_profile up
        join public.functional_assignment fa on lower(btrim(fa.user_email)) = lower(btrim(up.email))
       where up.is_active is true and lower(btrim(fa.assigned_role)) in ('executive_director', 'app_manager')
    loop
      perform public.task_push_enqueue(v_mail, v_body, '/tasks');
    end loop;
  end loop;
  return v_made;
end
$$;

-- Claim a send. 'new' = go ahead; 'sent' = already out, here is its id; 'unconfirmed' = an earlier try never got an
-- answer, so nobody may send it again on this key.
create function public.protected_email_begin(p_send_key text, p_source text, p_recipients integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_row public.protected_email_send%rowtype;
begin
  insert into public.protected_email_send (send_key, source, recipients, status) values (p_send_key, p_source, p_recipients, 'sending')
  on conflict (send_key) do nothing;
  if found then return jsonb_build_object('state', 'new'); end if;
  select * into v_row from public.protected_email_send where send_key = p_send_key;
  if v_row.status = 'sent' then return jsonb_build_object('state', 'sent', 'tracking_id', v_row.tracking_id); end if;
  return jsonb_build_object('state', 'unconfirmed');
end
$$;

-- Close a send. A tracking id = it went out. No tracking id = Paubox refused it (p_http), so the key is free again. A
-- problem while warning never undoes the record of the send.
create function public.protected_email_finish(p_send_key text, p_source text, p_recipients integer, p_tracking_id text, p_http integer) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if nullif(btrim(p_tracking_id), '') is not null then
    insert into public.protected_email_send (send_key, source, recipients, status, tracking_id)
    values (p_send_key, p_source, p_recipients, 'sent', p_tracking_id)
    on conflict (send_key) do update set status = 'sent', tracking_id = excluded.tracking_id;
  else
    delete from public.protected_email_send where send_key = p_send_key and status = 'sending';
  end if;
  begin
    perform public.protected_email_limit_alerts(p_http);
  exception when others then
    raise warning 'protected email limit check failed: %', sqlerrm;
  end;
end
$$;

revoke all on function public.protected_email_limit_alerts(integer) from public, anon, authenticated, service_role;
revoke all on function public.protected_email_begin(text, text, integer) from public, anon, authenticated;
revoke all on function public.protected_email_finish(text, text, integer, text, integer) from public, anon, authenticated;
grant execute on function public.protected_email_begin(text, text, integer) to service_role;
grant execute on function public.protected_email_finish(text, text, integer, text, integer) to service_role;

notify pgrst, 'reload schema';
