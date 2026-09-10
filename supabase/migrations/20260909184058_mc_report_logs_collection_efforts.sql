-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
alter table collection_effort drop constraint if exists collection_effort_outcome_check;
alter table collection_effort add constraint collection_effort_outcome_check
  check (outcome in ('no_answer','left_voicemail','spoke_to_rp','payment_promised',
                     'payment_received','refused','bad_contact','disputed','escalated',
                     'statement_sent','other'));

insert into collections_followup_rule
  (outcome, contact_method, payer_kind, days_until_next, label, notes, sort_order)
values ('statement_sent','email','any',7,'Weekly statement sent',
        'The MasterCare weekly outstanding report. It IS the contact for that lane, so it returns in seven days with the next report rather than the next morning.',75)
on conflict (outcome, contact_method, payer_kind) do nothing;

-- SENDING THE WEEKLY REPORT IS THE CONTACT.
-- MasterCare is not chased case by case; one report to billing@mastercareplan.com
-- covers every outstanding invoice. Until now that send recorded nothing, so 38
-- cases read "never contacted" after three statements had gone out. The people
-- doing the work got no credit and the record was wrong.
create or replace function log_mastercare_report_as_efforts()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_n int := 0; v_who text; v_when date;
begin
  if new.status <> 'sent' or coalesce(old.status,'') = 'sent' then return new; end if;
  if coalesce(new.is_test_send,false) then return new; end if;  -- a test is not a contact

  v_who  := coalesce(nullif(btrim(new.sent_by_name),''), new.sent_by_email, 'Weekly report');
  v_when := coalesce(new.sent_at, now())::date;

  insert into collection_effort
    (collection_case_id, contact_date, contact_method, outcome, performed_by, notes)
  select cc.id, v_when, 'email', 'statement_sent', v_who,
         'MasterCare weekly outstanding report sent to '
         || coalesce(new.recipient_email,'billing@mastercareplan.com')
         || ' for week of ' || to_char(new.week_of,'Mon DD YYYY')
         || '. Total outstanding on the report $'
         || to_char(coalesce(new.total_owing,0),'FM999,999,990.00')
         || '. This report is the contact for every MasterCare balance it covers.'
  from collection_case cc
  join payer_alias pa on pa.id = cc.payer_alias_id
  where cc.status <> 'closed'
    and pa.collections_track = 'mastercare'
    and coalesce(cc.balance_due,0) > 0
    -- Not twice for the same week, if a dispatch is re-sent.
    and not exists (
      select 1 from collection_effort e2
      where e2.collection_case_id = cc.id
        and e2.outcome = 'statement_sent'
        and e2.contact_date = v_when);

  GET DIAGNOSTICS v_n = ROW_COUNT;

  -- The per-case attempt counter lives in log_collection_effort(), which this
  -- path does not go through, so it is bumped here.
  update collection_case cc set attempt_count = coalesce(cc.attempt_count,0) + 1
  from payer_alias pa
  where pa.id = cc.payer_alias_id and cc.status <> 'closed'
    and pa.collections_track = 'mastercare' and coalesce(cc.balance_due,0) > 0;

  update mastercare_report_dispatch
     set notes = coalesce(notes||' | ','')||'Logged as a collections contact on '||v_n||' open MasterCare cases.'
   where id = new.id;

  return new;
end $$;

drop trigger if exists trg_mc_report_efforts on mastercare_report_dispatch;
create trigger trg_mc_report_efforts
  after update of status on mastercare_report_dispatch
  for each row execute function log_mastercare_report_as_efforts();
