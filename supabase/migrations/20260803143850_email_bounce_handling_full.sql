-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS email_bounced_at timestamptz;
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS email_bounce_reason text;
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS email_bounce_detail text;
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS email_bounce_count integer NOT NULL DEFAULT 0;
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS email_last_bounce_at timestamptz;
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS email_delivery_delayed_at timestamptz;
UPDATE public.staff SET email_bounce_count = 0 WHERE email_bounce_count IS NULL;

CREATE INDEX IF NOT EXISTS idx_staff_lower_contact_email ON public.staff (lower(contact_email));
CREATE INDEX IF NOT EXISTS idx_staff_email_bouncing ON public.staff (id) WHERE email_bounced_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.email_delivery_event (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  svix_id          text,
  resend_email_id  text,
  event_type       text NOT NULL,
  recipient_email  text,
  staff_id         uuid REFERENCES public.staff(id),
  bounce_type      text,
  bounce_subtype   text,
  diagnostic       text,
  blocking         boolean NOT NULL DEFAULT false,
  occurred_at      timestamptz,
  payload          jsonb,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_email_delivery_event_svix
  ON public.email_delivery_event (svix_id) WHERE svix_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_email_delivery_event_staff
  ON public.email_delivery_event (staff_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_delivery_event_recipient
  ON public.email_delivery_event (recipient_email, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_delivery_event_resend_id
  ON public.email_delivery_event (resend_email_id);
ALTER TABLE public.email_delivery_event ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.timesheet_link ADD COLUMN IF NOT EXISTS resend_email_id text;
CREATE INDEX IF NOT EXISTS idx_timesheet_link_resend_email_id
  ON public.timesheet_link (resend_email_id) WHERE resend_email_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.record_email_delivery_event(
  p_event_type text, p_recipient text, p_resend_email_id text DEFAULT NULL,
  p_svix_id text DEFAULT NULL, p_bounce_type text DEFAULT NULL,
  p_bounce_subtype text DEFAULT NULL, p_diagnostic text DEFAULT NULL,
  p_occurred_at timestamptz DEFAULT NULL, p_payload jsonb DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fix$
declare
  v_recipient text; v_staff_id uuid; v_occurred timestamptz;
  v_blocking boolean := false; v_reason text; v_type text; v_subtype text;
begin
  if p_event_type is null or btrim(p_event_type) = '' then
    return jsonb_build_object('ok', false, 'error', 'event_type_required');
  end if;

  v_recipient := nullif(lower(btrim(coalesce(p_recipient, ''))), '');
  v_occurred  := coalesce(p_occurred_at, now());
  v_type      := lower(btrim(coalesce(p_bounce_type, '')));
  v_subtype   := lower(btrim(coalesce(p_bounce_subtype, '')));

  if p_svix_id is not null and exists (
    select 1 from public.email_delivery_event e where e.svix_id = p_svix_id
  ) then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;

  if p_resend_email_id is not null then
    select tl.staff_id into v_staff_id
      from public.timesheet_link tl
     where tl.resend_email_id = p_resend_email_id and tl.staff_id is not null
     order by tl.created_at desc limit 1;
  end if;

  if v_staff_id is null and v_recipient is not null then
    select s.id into v_staff_id from public.staff s
     where lower(s.contact_email) = v_recipient
     order by (s.status = 'active') desc, s.updated_at desc limit 1;
  end if;

  if p_event_type = 'email.complained' then
    v_blocking := true; v_reason := 'complaint';
  elsif p_event_type = 'email.bounced' then
    if v_type in ('permanent', 'hard')
       or v_subtype in ('suppressed', 'onaccountsuppressionlist', 'onsuppressionlist') then
      v_blocking := true; v_reason := 'hard_bounce';
    end if;
  end if;

  insert into public.email_delivery_event (
    svix_id, resend_email_id, event_type, recipient_email, staff_id,
    bounce_type, bounce_subtype, diagnostic, blocking, occurred_at, payload
  ) values (
    p_svix_id, p_resend_email_id, p_event_type, v_recipient, v_staff_id,
    nullif(p_bounce_type, ''), nullif(p_bounce_subtype, ''), nullif(p_diagnostic, ''),
    v_blocking, v_occurred, p_payload
  );

  if v_staff_id is not null then
    if v_blocking then
      update public.staff s
         set email_bounced_at     = coalesce(s.email_bounced_at, v_occurred),
             email_bounce_reason  = v_reason,
             email_bounce_detail  = coalesce(nullif(p_diagnostic, ''), s.email_bounce_detail),
             email_bounce_count   = coalesce(s.email_bounce_count, 0) + 1,
             email_last_bounce_at = v_occurred
       where s.id = v_staff_id;
    elsif p_event_type = 'email.delivery_delayed' then
      update public.staff s set email_delivery_delayed_at = v_occurred where s.id = v_staff_id;
    end if;
  end if;

  return jsonb_build_object('ok', true, 'duplicate', false, 'staff_id', v_staff_id,
    'blocking', v_blocking, 'reason', v_reason, 'recipient', v_recipient);
end; $fix$;

REVOKE ALL ON FUNCTION public.record_email_delivery_event(text, text, text, text, text, text, text, timestamptz, jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.clear_staff_email_bounce_on_email_change()
 RETURNS trigger LANGUAGE plpgsql AS $fix$
begin
  if NEW.contact_email is distinct from OLD.contact_email then
    NEW.email_bounced_at          := null;
    NEW.email_bounce_reason       := null;
    NEW.email_bounce_detail       := null;
    NEW.email_bounce_count        := 0;
    NEW.email_last_bounce_at      := null;
    NEW.email_delivery_delayed_at := null;
  end if;
  return NEW;
end; $fix$;

drop trigger if exists trg_clear_staff_email_bounce on public.staff;
CREATE TRIGGER trg_clear_staff_email_bounce
  BEFORE UPDATE ON public.staff
  FOR EACH ROW EXECUTE FUNCTION public.clear_staff_email_bounce_on_email_change();

-- Remove the hand-rolled duplicate I added during the outage fix.
DROP TRIGGER IF EXISTS trg_staff_clear_email_bounce ON public.staff;
DROP FUNCTION IF EXISTS public.staff_clear_email_bounce_on_change();
