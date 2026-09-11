-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.

create or replace function public.normalize_collection_effort_values()
returns trigger language plpgsql as $fn$
declare n text;
begin
  n := nullif(replace(replace(lower(btrim(coalesce(NEW.contact_method,''))),' ','_'),'-','_'),'');
  NEW.contact_method := case
    when n is null then null
    when n in ('phone','text','email','in_person','mail','other','system') then n
    when n in ('call','called','phone_call','phonecall','voicemail','vm','left_voicemail') then 'phone'
    when n in ('sms','text_message','texted') then 'text'
    when n in ('e_mail','emailed') then 'email'
    when n in ('inperson','face_to_face','visit') then 'in_person'
    when n in ('letter','sent_letter','postal','postal_mail','usps','mailed') then 'mail'
    when n in ('system_generated','automated') then 'system'
    else 'other'
  end;
  n := nullif(replace(replace(lower(btrim(coalesce(NEW.outcome,''))),' ','_'),'-','_'),'');
  NEW.outcome := case
    when n is null then null
    when n in ('no_answer','left_voicemail','spoke_to_rp','payment_promised','payment_received','disputed','refused','escalated','bad_contact','other') then n
    when n in ('no_commitment','spoke','contacted','reached') then 'spoke_to_rp'
    when n in ('ptp','promise_to_pay','promised','ptp_received') then 'payment_promised'
    when n in ('partial_payment','partial','paid_partial','payment','paid','collected') then 'payment_received'
    when n in ('referred','referral') then 'escalated'
    when n in ('voicemail','vm') then 'left_voicemail'
    when n in ('bad_number','wrong_number','disconnected') then 'bad_contact'
    else 'other'
  end;
  return NEW;
end $fn$;

drop trigger if exists trg_normalize_collection_effort on public.collection_effort;
create trigger trg_normalize_collection_effort
  before insert or update of contact_method, outcome on public.collection_effort
  for each row execute function public.normalize_collection_effort_values();
;
