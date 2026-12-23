-- "Bill for the record only" (2026-12-16 collections meeting, decided by Leadership).
--
-- Some residents refuse to pay at all while Leadership has an understanding of
-- what is going on. Billing must CONTINUE (the unpaid ledger is the record if
-- the home ever has to give notice), but the account should not come up on the
-- collector's daily queue. It comes back once a quarter for a review: are we
-- still in that situation, or can they pay now?
--
-- What changes:
--   * collection_case gains record_only_since / record_only_review_on /
--     record_only_reason / record_only_set_by. Nothing here touches invoices,
--     billing profiles, invoice delivery or the billing engine: invoices keep
--     being generated and sent exactly as before.
--   * collections_case_stood_down() (the one rule the queue builder, the
--     performance page and the payment trigger already ask) also returns true
--     for a record-only case until its review date. On the review date the
--     case is back on the normal ladder until someone renews or ends it.
--   * collection_case_record_only(case, action, reason, review_on, dry_run):
--     start / renew / end. Same seats as the collections money tables
--     (can_use_billing_money_tables()). Start and renew need a reason; the
--     review date defaults to 3 months out and must be within a year. Each
--     action writes one history row (outcome 'note', which is not an attempt)
--     and start / renew defer the case's open queue items.

alter table public.collection_case
  add column if not exists record_only_since date,
  add column if not exists record_only_review_on date,
  add column if not exists record_only_reason text,
  add column if not exists record_only_set_by uuid;

comment on column public.collection_case.record_only_since is
  'Bill for the record only: billing continues, the case stays off the daily queue until record_only_review_on. Set only by collection_case_record_only().';

create or replace function public.collections_case_stood_down(p_case_id uuid, p_as_of date default null)
 returns boolean
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_as_of date := coalesce(p_as_of, (now() at time zone 'America/Los_Angeles')::date);
  pl record; st jsonb;
begin
  -- Bill for the record only (2026-12-16): off the queue until the review date.
  if exists (select 1 from collection_case cc
              where cc.id = p_case_id and cc.record_only_since is not null
                and (cc.record_only_review_on is null or cc.record_only_review_on > v_as_of)) then
    return true;
  end if;

  -- ONE source: the arrangement record. Nothing on the billing profile can
  -- change how collections behaves.
  select * into pl from collection_payment_plan
   where collection_case_id = p_case_id and status = 'active' limit 1;
  if not found then return false; end if;

  st := payment_plan_period_status(pl.id, v_as_of);
  return ((st->>'met')::boolean or not (st->>'overdue_in_period')::boolean);
end $function$;

revoke all on function public.collections_case_stood_down(uuid, date) from public, anon;

create or replace function public.collection_case_record_only(
  p_case_id uuid, p_action text, p_reason text default null,
  p_review_on date default null, p_dry_run boolean default true
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_case record;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_review date;
  v_who text;
  v_note text;
  v_deferred int := 0;
begin
  if auth.uid() is null or not public.can_use_billing_money_tables() then
    raise exception 'Only collections and billing staff can change this.' using errcode = '42501';
  end if;
  if p_action not in ('start', 'renew', 'end') then
    return jsonb_build_object('ok', false, 'error', 'Unknown action.');
  end if;

  select * into v_case from collection_case where id = p_case_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Collection case not found.');
  end if;
  if v_case.status = 'closed' then
    return jsonb_build_object('ok', false, 'error', 'This case is closed.');
  end if;

  if p_action = 'end' then
    if v_case.record_only_since is null then
      return jsonb_build_object('ok', false, 'error', 'This case is not billed for the record only.');
    end if;
  else
    if v_reason is null then
      return jsonb_build_object('ok', false, 'error', 'Say why this account is billed for the record only.');
    end if;
    if p_action = 'renew' and v_case.record_only_since is null then
      return jsonb_build_object('ok', false, 'error', 'This case is not billed for the record only yet.');
    end if;
    if p_action = 'start' and v_case.record_only_since is not null then
      return jsonb_build_object('ok', false, 'error', 'This case is already billed for the record only. Renew it instead.');
    end if;
    v_review := coalesce(p_review_on, (v_today + interval '3 months')::date);
    if v_review <= v_today or v_review > (v_today + interval '1 year')::date then
      return jsonb_build_object('ok', false, 'error', 'The review date must be after today and within a year.');
    end if;
  end if;

  select coalesce(nullif(trim(up.display_name), ''),
                  nullif(trim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
                  up.email)
    into v_who from user_profile up where up.id = auth.uid();

  v_note := case p_action
    when 'start' then 'Bill for the record only from ' || to_char(v_today, 'Mon DD YYYY')
                      || '. Next review ' || to_char(v_review, 'Mon DD YYYY') || '. ' || v_reason
    when 'renew' then 'Record only renewed. Next review ' || to_char(v_review, 'Mon DD YYYY') || '. ' || v_reason
    else 'Record only ended; back on the normal collections ladder.'
         || coalesce(' ' || v_reason, '')
  end;

  if p_dry_run then
    return jsonb_build_object('ok', true, 'dry_run', true, 'action', p_action,
      'review_on', v_review, 'note', v_note);
  end if;

  if p_action = 'end' then
    update collection_case
       set record_only_since = null, record_only_review_on = null,
           record_only_reason = null, record_only_set_by = null
     where id = p_case_id;
  else
    update collection_case
       set record_only_since = case when p_action = 'start' then v_today else record_only_since end,
           record_only_review_on = v_review,
           record_only_reason = v_reason,
           record_only_set_by = public.effective_actor_uuid(auth.uid())
     where id = p_case_id;
    update collections_worklist_item set status = 'deferred'
     where collection_case_id = p_case_id and status = 'open';
    get diagnostics v_deferred = row_count;
  end if;

  insert into collection_effort
    (collection_case_id, resident_id, llc_id, payer_alias_id, contact_date,
     contact_method, outcome, amount_collected, notes, performed_by)
  values
    (p_case_id, v_case.resident_id, v_case.llc_id, v_case.payer_alias_id, v_today,
     'other', 'note', 0, v_note, coalesce(v_who, 'Unattributed'));

  return jsonb_build_object('ok', true, 'action', p_action, 'review_on', v_review,
    'queue_items_deferred', v_deferred);
end
$fn$;

revoke all on function public.collection_case_record_only(uuid, text, text, date, boolean) from public, anon;
grant execute on function public.collection_case_record_only(uuid, text, text, date, boolean) to authenticated, service_role;
