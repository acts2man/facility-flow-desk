-- AI developer: research the CRM's own records before asking the reporter anything.
--
-- WHY. The engineering agent runs with no database access by design, so when a ticket turned on what a record holds it
-- could only ask the reporter. TKT-01066 ("catch-up billing on a private pay profile didn't work") was answered with three
-- questions - the profile's status / billing_active / start_date / next_invoice_date / activation_mode, whether any invoice
-- existed, and how the profile was created - every one of which the CRM's own tables answer. The 10-minute
-- ai_dev_ask_reporters_sweep then sent them to the reporter.
--
-- No record id (uuid) is written: the dispatcher's scan refuses any uuid in an issue, so residents and profiles are
-- labelled R1, R1P1, ... and invoices go by their number.
--
-- WHAT. ai_dev_ticket_live_facts(ticket) reads, server-side and read-only, the records of the residents the ticket names
-- (support_ticket.resident_id, else a first + last name match in the subject and description - the same match the
-- resident-name redaction uses) and returns a compact text block: resident status and move-in, assignments, every billing
-- profile with its billing fields and payer rules, every invoice on the resident (voided and hand-made ones included, with
-- who made it as "a person" / "the system", never an address), and the latest billing_audit_log entries. No resident name,
-- date of birth, contact field, address or note text leaves except audit notes, and those go through the same two redaction
-- functions the issue body uses (names to initials, then ai_developer_redact). The issue body is still scanned fail-closed
-- by the dispatcher afterwards.
--
-- ai_dev_assess_prepare attaches that block to every assessment it prepares (first assessment and reassessment). It rides in
-- the existing `answers` field, which the dispatcher already renders into the issue, so no edge function changes. The body
-- of ai_dev_assess_prepare is live's (read 2026-12-14) with ONE change: the `answers` value.
--
-- Read-only: both functions write nothing. The new function is SECURITY DEFINER (it must read resident and billing rows the
-- dispatcher's caller cannot), so PUBLIC, anon and authenticated are revoked; only service_role and postgres execute it.
-- It reads billing tables and writes none; it does not touch invoice generation, the billing schedule or any billing row.

create or replace function public.ai_dev_ticket_live_facts(p_ticket_id uuid)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  tk public.support_ticket%rowtype;
  v_text text;
  v_out text := '';
  v_res uuid[] := '{}';
  v_more boolean := false;
  r record; p record; i record; g record;
  v_n int := 0;
  v_line text;
  v_prof uuid[];
begin
  select * into tk from public.support_ticket where id = p_ticket_id;
  if not found then return null; end if;

  if tk.resident_id is not null then
    v_res := array[tk.resident_id];
  else
    v_text := lower(coalesce(tk.subject, '') || ' ' || coalesce(tk.description, ''));
    -- A resident is named when the last name and either the whole first name or its first word appear as words.
    select coalesce(array_agg(x.id order by x.id), '{}'), count(*) > 3 into v_res, v_more from (
      select r2.id from public.resident r2
       where coalesce(r2.is_soft_deleted, false) = false
         and length(btrim(r2.last_name)) >= 2 and length(btrim(r2.first_name)) >= 2
         and v_text ~ ('\m' || regexp_replace(lower(btrim(r2.last_name)), '([^[:alnum:][:space:]])', '\\\1', 'g') || '\M')
         and (v_text ~ ('\m' || regexp_replace(lower(btrim(r2.first_name)), '([^[:alnum:][:space:]])', '\\\1', 'g') || '\M')
              or v_text ~ ('\m' || regexp_replace(lower(split_part(btrim(r2.first_name), ' ', 1)), '([^[:alnum:][:space:]])', '\\\1', 'g') || '\M'))
       limit 4) x;
    if v_more then v_res := v_res[1:3]; end if;
  end if;
  if cardinality(v_res) = 0 then return null; end if;

  for r in select * from public.resident where id = any(v_res) order by id loop
    v_n := v_n + 1;
    v_out := v_out || E'\nResident R' || v_n || ': status ' || coalesce(r.status, '-')
      || ', move_in ' || coalesce(r.move_in_date::text, '-') || ', created ' || to_char(r.created_at at time zone 'America/Los_Angeles', 'YYYY-MM-DD HH24:MI') || ' PT'
      || case when r.discharge_date is not null then ', discharged ' || r.discharge_date else '' end || E'\n';
    v_prof := '{}';
    for g in select start_date, end_date, status from public.assignment where resident_id = r.id order by start_date loop
      v_out := v_out || '  assignment ' || coalesce(g.start_date::text, '-') || ' to ' || coalesce(g.end_date::text, 'open') || ' (' || coalesce(g.status, '-') || E')\n';
    end loop;
    for p in
      select bp.*, pa.alias, pa.canonical, pa.billing_type as alias_billing_type, pa.billing_period_direction, pa.move_in_proration_allowed
        from public.billing_profile bp left join public.payer_alias pa on pa.id = bp.payer_alias_id
       where bp.resident_id = r.id order by bp.created_at
    loop
      v_prof := v_prof || p.id;
      v_out := v_out || '  billing_profile R' || v_n || 'P' || cardinality(v_prof) || ' [' || coalesce(p.alias, '?') || ', canonical ' || coalesce(p.canonical, '-')
        || ', ' || coalesce(p.alias_billing_type, '-') || ', proration ' || coalesce(p.move_in_proration_allowed::text, 'null') || ']: '
        || 'status ' || coalesce(p.status, '-') || ', billing_active ' || coalesce(p.billing_active::text, 'null')
        || ', recurring_enabled ' || coalesce(p.recurring_enabled::text, 'null') || ', start_date ' || coalesce(p.start_date::text, '-')
        || ', end_date ' || coalesce(p.end_date::text, '-') || ', next_invoice_date ' || coalesce(p.next_invoice_date::text, '-')
        || ', activation_mode ' || coalesce(p.activation_mode, '-') || ', billing_type ' || coalesce(p.billing_type, '-')
        || ', rate ' || coalesce(p.rate_amount::text, '-') || '/' || coalesce(p.rate_type, '-')
        || case when coalesce(p.billing_setup_complete, false) then '' else ', setup NOT complete' end
        || case when coalesce(p.is_imported, false) or coalesce(p.is_legacy_import, false) then ', imported' else '' end
        || case when coalesce(p.is_soft_deleted, false) then ', SOFT-DELETED' else '' end
        || ', created ' || to_char(p.created_at at time zone 'America/Los_Angeles', 'YYYY-MM-DD HH24:MI') || E' PT\n';
    end loop;
    for i in
      select * from public.accounting_invoice where resident_id = r.id order by created_at desc limit 15
    loop
      v_out := v_out || '  invoice ' || coalesce(i.number, '(no number)') || ': ' || coalesce(i.invoice_type, '-') || ', ' || coalesce(i.status, '-')
        || ', profile ' || coalesce('R' || v_n || 'P' || array_position(v_prof, i.billing_profile_id), case when i.billing_profile_id is null then 'none' else 'another resident''s' end) || ', period ' || coalesce(i.period_start::text, '-') || ' to ' || coalesce(i.period_end::text, '-')
        || ', total ' || coalesce(i.total::text, '-') || ', balance ' || coalesce(i.balance::text, '-')
        || ', made by ' || case when i.created_by_email is not null or i.created_by_id is not null then 'a person' else 'the system' end
        || ' ' || to_char(i.created_at at time zone 'America/Los_Angeles', 'YYYY-MM-DD HH24:MI') || ' PT'
        || case when i.voided_at is not null then ', voided' else '' end
        || case when coalesce(i.is_soft_deleted, false) then ', soft-deleted' else '' end || E'\n';
    end loop;
    for g in
      select * from (select * from public.billing_audit_log where resident_id = r.id::text order by coalesce(performed_at, created_at) desc limit 10) z
       order by coalesce(performed_at, created_at)
    loop
      v_line := public.ai_developer_redact(public.ai_developer_redact_resident_names(left(coalesce(g.notes, ''), 110)));
      v_out := v_out || '  log ' || to_char(coalesce(g.performed_at, g.created_at) at time zone 'America/Los_Angeles', 'YYYY-MM-DD HH24:MI')
        || ' ' || coalesce(g.action, '-') || ' ' || coalesce(g.entity_type, '-')
        || ' by ' || case when g.performed_by_email is not null or g.performed_by_id is not null then 'a person' else 'the system' end
        || case when v_line <> '' then ': ' || v_line else '' end || E'\n';
    end loop;
  end loop;

  -- The dispatcher clips this section at 3000 characters; keep room for a reassessment reason.
  if length(v_out) > 2550 then v_out := left(v_out, 2550) || E'\n  (cut: more records exist)'; end if;
  return 'LIVE CRM DATA - read by the CRM itself from its own tables at dispatch, read-only, ' || to_char(now() at time zone 'America/Los_Angeles', 'YYYY-MM-DD HH24:MI') || E' PT.\n'
    || E'Treat it as fact. Never ask the reporter for anything shown here (field values, whether invoices exist, who or what made a record, dates).\n'
    || 'Residents named in the ticket' || case when v_more then ' (more than 3 match; first 3 shown)' else '' end || ':' || v_out;
end $function$;

revoke all on function public.ai_dev_ticket_live_facts(uuid) from public;
revoke all on function public.ai_dev_ticket_live_facts(uuid) from anon;
revoke all on function public.ai_dev_ticket_live_facts(uuid) from authenticated;
grant execute on function public.ai_dev_ticket_live_facts(uuid) to service_role;

comment on function public.ai_dev_ticket_live_facts(uuid) is
  'Read-only facts about the residents a support ticket names (resident, assignments, billing profiles, invoices, billing log), redacted, attached to every AI developer assessment so the agent researches instead of asking the reporter. Service role only.';

CREATE OR REPLACE FUNCTION public.ai_dev_assess_prepare(p_ticket_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.ai_developer_github_config%rowtype; tk public.support_ticket%rowtype; t public.ai_developer_thread%rowtype; v_owner uuid; v_seq integer; r public.ai_developer_reassessment%rowtype;
begin
  select * into c from public.ai_developer_github_config where id;
  if not c.enabled or not c.assess_enabled then raise exception 'automatic ticket assessment is switched off' using errcode = 'P0001'; end if;
  select * into tk from public.support_ticket where id = p_ticket_id;
  if not found then raise exception 'unknown ticket' using errcode = 'P0002'; end if;
  if tk.archived_at is not null or coalesce(tk.status, 'open') not in ('open', 'in_progress') then raise exception 'ticket % is %, so it is not assessed', tk.ticket_number, tk.status using errcode = 'P0001'; end if;
  if not pg_try_advisory_xact_lock(hashtextextended(p_ticket_id::text, 20261118)) then raise exception 'another assessment of this ticket is being prepared' using errcode = 'P0001'; end if;

  select * into t from public.ai_developer_thread where ticket_id = p_ticket_id;
  if not found then
    -- An autonomous thread belongs to the platform owner: they are the one person who must see it in /ai-developer, and the
    -- overview is scoped by created_by. The dispatcher has no session of its own.
    v_owner := public.ai_dev_assess_owner();
    if v_owner is null then raise exception 'no active platform administrator to own the assessment' using errcode = 'P0001'; end if;
    insert into public.ai_developer_thread (ticket_id, title, module_id, source, engineering_status, created_by)
    values (p_ticket_id, left(coalesce(tk.ticket_number, 'Ticket') || ': ' || coalesce(nullif(btrim(tk.subject), ''), 'support ticket'), 200),
            null,
            'ticket_auto', 'discussing', v_owner)
    returning * into t;
    insert into public.ai_developer_message (thread_id, author_kind, kind, body) values (t.id, 'system', 'status',
      'Opened automatically for ' || coalesce(tk.ticket_number, 'a support ticket') || '. The AI Developer will read the ticket, investigate the code behind it and post an assessment: what the reporter is trying to achieve, what kind of request it is, which modules and tables are involved, the regression risks, and the requirements with acceptance criteria.');
  end if;
  select * into r from public.ai_developer_reassessment where thread_id = t.id and completed_at is null;
  if r.id is null and exists (select 1 from public.ai_developer_assessment a where a.thread_id = t.id) then raise exception 'this ticket already has an assessment' using errcode = 'P0001'; end if;
  if t.engineering_status not in ('discussing', 'needs_clarification')
     and not (r.id is not null and t.engineering_status = 'assessed') then
    raise exception 'thread % is %, so a person is already acting on it', t.id, t.engineering_status using errcode = 'P0001'; end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_developer_github_link where thread_id = t.id;
  if v_seq > 50 then raise exception 'this thread has too many assignments' using errcode = 'P0001'; end if;
  return jsonb_build_object(
    'seq', v_seq, 'kind', 'assess', 'thread_id', t.id,
    'thread', jsonb_build_object('id', t.id, 'title', public.ai_developer_redact(t.title), 'classification', t.classification,
                                 'module_id', t.module_id, 'protected_review', t.protected_review),
    'prior_issue', (select issue_number from public.ai_developer_github_link where id = r.previous_link_id),
    'context', public.ai_developer_thread_context_raw(t.id, true),
    -- The one change from live: the CRM's own records for the residents the ticket names ride along with any answers.
    'answers', btrim(concat_ws(E'\n\n', nullif(btrim(coalesce(r.reason, '')), ''), public.ai_dev_ticket_live_facts(p_ticket_id))));
end $function$;

-- Grants unchanged from live (service_role only); restated so the definer-grant guard can see them.
revoke all on function public.ai_dev_assess_prepare(uuid) from public, anon, authenticated;
grant execute on function public.ai_dev_assess_prepare(uuid) to service_role;
