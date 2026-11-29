-- The three time-off email functions now send the scheduler token to crm-send-messages.
--
-- WHY. crm-send-messages (live v83) has verify_jwt off and no login check of its own, so anyone who knows its address can
-- make it send email from the CRM sender (the sandbox is off on live: 49 of 49 logged sends on 2026-11-25 Pacific showed it
-- off). These three database functions are its only callers that send NO credential at all; they post with a content-type
-- header only. A login check cannot be turned on until they can present one. They do it the way the other 10 cron jobs do
-- (CLAUDE.md section 11): `cron_token` in the request body, read at run time from the Vault secret `timesheet_cron_token`
-- (present and non-blank on live, 2026-11-26; used today by 10 cron jobs). Nothing is hard-coded.
--
-- WHAT CHANGES. Exactly one added line in each function: the `'cron_token', (select decrypted_secret ...)` argument inside
-- the jsonb_build_object that becomes the request body. Every other line of every function is byte-for-byte what is live
-- (proved: remove that one line and md5(prosrc) equals the live value). Function signatures, SECURITY DEFINER, search_path
-- and the triggers attached to them are unchanged. The crm-send-messages function does not read `cron_token` yet, so this
-- is invisible today; it is the first step of the order in the pull request.
--
--   ack_unavailability_request()       trigger on time_off - emails the caregiver "we received your notice"
--   notify_leads_unavailability()      trigger on time_off - emails each active compliance manager
--   escalate_stale_unavailability()    daily 16:00 UTC job  - emails each active home director
--
-- If the Vault secret were ever missing, the body would carry a null token; the notice below says so at apply time.
-- Rollback: supabase/rollbacks/20261126043716_rollback_time_off_callers_send_cron_token.sql

do $$
begin
  if not exists (select 1 from vault.decrypted_secrets where name = 'timesheet_cron_token' and coalesce(decrypted_secret, '') <> '') then
    raise notice 'vault secret timesheet_cron_token is missing or blank: these three functions will send a null cron_token';
  end if;
end $$;

CREATE OR REPLACE FUNCTION public.ack_unavailability_request()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_name text; v_first text; v_email text; v_llc text; v_from text; v_brand text;
  v_when text; v_body text;
begin
  if NEW.status <> 'requested' then return NEW; end if;

  select s.first_name, s.first_name||' '||s.last_name, s.contact_email
    into v_first, v_name, v_email
  from staff s where s.id = NEW.staff_id;

  if coalesce(v_email,'') = '' then return NEW; end if;

  -- sender: the LLC of the home they work most, so the reply address is one they recognise
  select coalesce(sa.llc, 'LLC-0001') into v_llc
  from (select f.llc_id as llc, count(*) c
        from schedule_assignment a join facility f on f.id=a.facility_id
        where a.staff_id = NEW.staff_id and a.service_date > current_date - 90
        group by 1 order by c desc limit 1) sa;

  select ls.from_address, coalesce(l.dba_name, l.name) into v_from, v_brand
  from llc_sender ls join llc l on l.llc_id = ls.llc_id where ls.llc_id = v_llc;

  v_when := case
    when NEW.scope = 'today' then 'today, ' || to_char(NEW.starts_on,'FMDay FMMonth FMDD')
    when NEW.ends_on is null or NEW.ends_on = NEW.starts_on
      then to_char(NEW.starts_on,'FMDay FMMonth FMDD')
    else to_char(NEW.starts_on,'FMMonth FMDD') || ' through ' || to_char(NEW.ends_on,'FMMonth FMDD')
  end;

  v_body :=
    'Hi ' || coalesce(v_first,'there') || E',\n\n' ||
    'We have received your unavailability notice for ' || v_when || E'.\n\n' ||
    'Nothing further is needed from you right now. We will review it against the schedule and ' ||
    'come back to you to confirm it, or to let you know if there is a conflict we need to work ' ||
    E'out together.\n\n' ||
    'Please keep working to your current schedule until you hear from us — this notice is not ' ||
    E'confirmed yet.\n\n' ||
    'Thank you for letting us know in advance.' || E'\n\n' || coalesce(v_brand,'Sacramento Senior Care');

  perform net.http_post(
    url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/crm-send-messages',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := jsonb_build_object(
      'cron_token', (select decrypted_secret from vault.decrypted_secrets where name = 'timesheet_cron_token'),
      'type','email',
      'from_email', coalesce(v_from,'servicelogs@aboundingpeacellc.com'),
      'from_display_name', coalesce(v_brand,'Sacramento Senior Care'),
      'to_email', v_email,
      'subject','Unavailability notice received — ' || v_when,
      'text', v_body));

  return NEW;
end; $function$
;

CREATE OR REPLACE FUNCTION public.notify_leads_unavailability()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_name text; v_email text; v_when text; v_home text; v_body text; r record;
begin
  if NEW.status <> 'requested' then return NEW; end if;

  select s.first_name||' '||s.last_name, s.contact_email into v_name, v_email
  from staff s where s.id = NEW.staff_id;

  select f.name into v_home
  from schedule_assignment a join facility f on f.id=a.facility_id
  where a.staff_id = NEW.staff_id and a.service_date > current_date - 90
  group by f.name order by count(*) desc limit 1;

  v_when := case
    when NEW.ends_on is null or NEW.ends_on = NEW.starts_on
      then to_char(NEW.starts_on,'FMDay, FMMonth FMDD')
    else to_char(NEW.starts_on,'FMMonth FMDD') || ' through ' || to_char(NEW.ends_on,'FMMonth FMDD, YYYY')
  end;

  v_body :=
    'An unavailability notice has come in and needs a decision.' || E'\n\n' ||
    'Caregiver:  ' || coalesce(v_name,'(unknown)') || E'\n' ||
    'Dates:      ' || v_when || E'\n' ||
    'Usual home: ' || coalesce(v_home,'not established') || E'\n' ||
    'Submitted:  ' || to_char(coalesce(NEW.requested_at, now()),'FMDay FMMonth FMDD at FMHH12:MI AM') || E'\n' ||
    case when coalesce(NEW.reason,'') <> '' then 'Note:       ' || NEW.reason || E'\n' else '' end ||
    E'\n' ||
    'They have been told we received it and that it is NOT confirmed until we come back to them.' || E'\n\n' ||
    'Please review it against the schedule and approve or decline in the CRM. If it is still ' ||
    'undecided in 3 days it will be escalated to the Home Director.' || E'\n\n' ||
    'https://sacseniorcarecrm.com/scheduling';

  for r in
    select distinct up.email, up.first_name
    from functional_assignment fa
    join user_profile up on up.email = fa.user_email
    where normalize_role(fa.assigned_role) = 'compliance_manager' and up.is_active
  loop
    perform net.http_post(
      url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/crm-send-messages',
      headers := '{"Content-Type":"application/json"}'::jsonb,
      body := jsonb_build_object(
        'cron_token', (select decrypted_secret from vault.decrypted_secrets where name = 'timesheet_cron_token'),
        'type','email',
        'from_email','support@sacseniorcarecrm.com',
        'from_display_name','Sacramento Senior Care CRM',
        'to_email', r.email,
        'subject','Unavailability notice — ' || coalesce(v_name,'a caregiver') || ', ' || v_when,
        'text','Hi ' || coalesce(r.first_name,'there') || E',\n\n' || v_body));
  end loop;

  update time_off set lead_notified_at = now() where id = NEW.id;
  return NEW;
end; $function$
;

CREATE OR REPLACE FUNCTION public.escalate_stale_unavailability()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare r record; d record; v_lines text := ''; v_count int := 0;
begin
  for r in
    select t.id, t.starts_on, t.ends_on,
           coalesce(t.requested_at, t.created_at) as asked_at,
           s.first_name||' '||s.last_name as worker
    from time_off t join staff s on s.id = t.staff_id
    where t.status = 'requested'
      and t.escalated_at is null
      and coalesce(t.requested_at, t.created_at) < now() - interval '3 days'
    order by 4
  loop
    v_count := v_count + 1;
    v_lines := v_lines || '  ' || r.worker || ' — ' ||
      case when r.ends_on is null or r.ends_on = r.starts_on
           then to_char(r.starts_on,'FMMon FMDD')
           else to_char(r.starts_on,'FMMon FMDD') || ' to ' || to_char(r.ends_on,'FMMon FMDD') end ||
      ', waiting ' || extract(day from now() - r.asked_at)::int || ' days' || E'\n';
    update time_off set escalated_at = now() where id = r.id;
  end loop;

  if v_count = 0 then return jsonb_build_object('ok',true,'escalated',0); end if;

  for d in
    select distinct up.email, up.first_name
    from functional_assignment fa join user_profile up on up.email = fa.user_email
    where normalize_role(fa.assigned_role) = 'home_director' and up.is_active
  loop
    perform net.http_post(
      url := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/crm-send-messages',
      headers := '{"Content-Type":"application/json"}'::jsonb,
      body := jsonb_build_object(
        'cron_token', (select decrypted_secret from vault.decrypted_secrets where name = 'timesheet_cron_token'),
        'type','email','from_email','support@sacseniorcarecrm.com',
        'from_display_name','Sacramento Senior Care CRM','to_email', d.email,
        'subject', v_count || ' unavailability notice' || case when v_count=1 then '' else 's' end
                   || ' still undecided after 3 days',
        'text','Hi ' || coalesce(d.first_name,'there') || E',\n\n' ||
               'These unavailability notices have been with the team leads for more than 3 days ' ||
               'and still have no decision:' || E'\n\n' || v_lines || E'\n' ||
               'The caregivers were told we would come back to them. Until someone decides, they ' ||
               'do not know whether to plan around these dates and the schedule may be wrong.' || E'\n\n' ||
               'https://sacseniorcarecrm.com/scheduling'));
  end loop;
  return jsonb_build_object('ok',true,'escalated',v_count);
end; $function$
;

-- A SECURITY DEFINER function must not be callable by anon (lint-definer-grants). escalate_stale_unavailability is a
-- scheduler function: only service_role (and the owner, postgres, which the cron job runs as) may run it. This matches
-- what is live after 20261126015400. (The two trigger functions above cannot be called directly.)
revoke all on function public.escalate_stale_unavailability() from public, anon, authenticated;
grant execute on function public.escalate_stale_unavailability() to service_role;
