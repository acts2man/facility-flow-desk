-- Outbound email deliverability — bounce / complaint / delay capture
-- ─────────────────────────────────────────────────────────────────────────────
-- THE PROBLEM THIS FIXES (verified in production, 2026-08-03):
--   Apimeleki Niumataiwalu (apiniu737@yahoo.com) is on Resend's suppression list
--   for repeated hard bounces. Eight timesheet links were "sent" to him. He
--   received none. His last submission is 2026-07-24 — the day before the
--   electronic rollout — and he has 8 unsubmitted days.
--
--   timesheet_link.sent_at is stamped when Resend ACCEPTS the POST, not when it
--   DELIVERS. The deployed `resend-inbound` webhook drops every event whose type
--   is not 'email.received', so nothing in the CRM ever learns an address bounced
--   or is suppressed. A Home Director chasing him has no way to know the problem
--   is the address, not the person.
--
-- WHAT THIS MIGRATION ADDS
--   1. Six additive columns on `staff` — the durable "email is not reaching this
--      person" state, with the reason and when it started.
--   2. `email_delivery_event` — an append-only ledger of every outbound delivery
--      event Resend reports, so the state above is always explainable.
--   3. `record_email_delivery_event()` — the single, idempotent entry point the
--      webhook calls. All classification lives here, not in the edge function.
--   4. A BEFORE UPDATE trigger on `staff` that clears the bouncing state the
--      moment someone edits the address, so the new address is simply tried.
--
-- ADDITIVE + IDEMPOTENT. Safe to re-run and safe on a fresh build. It creates no
-- constraint that can reject an existing row, changes no existing column, and
-- backfills every staff row to "not bouncing" — so behaviour for everyone
-- already on file is byte-identical to today until a real bounce event arrives.
--
-- APPLY THIS MANUALLY in the Supabase SQL editor before publishing the frontend
-- (Postgres objects are NOT auto-applied from the repo — same convention as
-- 20260728000000_staff_do_not_rehire.sql). $fix$ dollar-quoting per repo
-- convention ($function$ breaks the Supabase editor).


-- ── 1. Additive columns on staff ─────────────────────────────────────────────
-- WHY THESE COLUMNS, AND WHY NOT A SINGLE ENUM
--
-- Three different surfaces need three different facts out of one event stream:
--   • the scheduling board needs a BOOLEAN ("can this person be reached?"),
--   • the staff profile banner needs a REASON and a DATE ("hard bounce, since
--     Jul 25"), and
--   • a transient delivery delay must be RECORDED WITHOUT BLOCKING anything.
-- A single status enum would either lose the timestamp or force delays into the
-- same field as hard failures, and the whole point of this work is that a
-- Home Director can tell "the address is dead" from "they're ignoring it".
--
-- THE PREDICATE IS `email_bounced_at IS NOT NULL`. That one column defines the
-- bouncing state everywhere — the board, Staff Data Health, the profile banner
-- and the send guards all read it. The others are provenance.

-- When the bouncing state STARTED. Set once, from the first blocking event, and
-- deliberately NOT advanced by later bounces (coalesce, not overwrite) — the
-- banner has to say "since Jul 25", not "since the last retry".
ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS email_bounced_at timestamptz;

-- 'hard_bounce' | 'complaint'. The two states that mean STOP SENDING. A soft /
-- transient bounce is logged in email_delivery_event but never lands here.
ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS email_bounce_reason text;

-- Resend's own words ("Suppressed", "550 5.1.1 unknown user", …). Shown on the
-- profile banner so the fix is obvious — a typo'd address reads differently from
-- a full mailbox.
ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS email_bounce_detail text;

-- How many blocking events since the state began. Purely informational; nothing
-- keys off the count. Answers "is this still happening?" at a glance.
ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS email_bounce_count integer NOT NULL DEFAULT 0;

-- Most recent blocking event (vs. email_bounced_at = the first one).
ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS email_last_bounce_at timestamptz;

-- Most recent email.delivery_delayed. A delay is NOT a failure — the mail may
-- still land — so this column NEVER blocks a send. It exists so a slow mailbox
-- is visible before it turns into a bounce.
ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS email_delivery_delayed_at timestamptz;

-- Make the backfill intent unmistakable (harmless no-op on a fresh apply — the
-- NOT NULL DEFAULT already stamped 0 onto existing rows).
UPDATE public.staff SET email_bounce_count = 0 WHERE email_bounce_count IS NULL;

COMMENT ON COLUMN public.staff.email_bounced_at IS
  'When this address STARTED bouncing (first hard bounce or complaint). NOT NULL = mail is not reaching this person; every send guard, the scheduling board and Staff Data Health read exactly this column. Cleared automatically when contact_email is edited.';
COMMENT ON COLUMN public.staff.email_bounce_reason IS
  'Why mail stopped reaching them: hard_bounce | complaint. Soft/transient bounces never set this.';
COMMENT ON COLUMN public.staff.email_delivery_delayed_at IS
  'Most recent email.delivery_delayed from Resend. Informational only — a delay NEVER blocks a send.';

-- Resolving a bounce back to a person is a case-insensitive email match, so the
-- lookup needs a matching functional index or every webhook event seq-scans staff.
CREATE INDEX IF NOT EXISTS idx_staff_lower_contact_email
  ON public.staff (lower(contact_email));

-- Partial index for "list everyone who is bouncing" (Staff Data Health summary,
-- the verification query). Only the few affected rows are indexed.
CREATE INDEX IF NOT EXISTS idx_staff_email_bouncing
  ON public.staff (id) WHERE email_bounced_at IS NOT NULL;


-- ── 2. email_delivery_event — the append-only ledger ─────────────────────────
-- One row per outbound delivery event Resend reports. Never updated, never
-- deleted. The staff columns above are a rollup OF this table; when someone
-- asks "why is this address flagged?", this is the answer.
--
-- Written exclusively by the service-role client inside the resend-inbound edge
-- function (via the RPC below). RLS is enabled with NO policies, so anon and
-- authenticated clients can neither read nor write it; the service role bypasses
-- RLS. Same posture as invoice_delivery_log.
CREATE TABLE IF NOT EXISTS public.email_delivery_event (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Svix's per-message id from the webhook headers. THE idempotency key: Svix
  -- retries a failed delivery with the same id, so a retry must not double-count
  -- a bounce.
  svix_id          text,
  -- Resend's message id for the ORIGINAL outbound email. The join key back to
  -- what we sent — timesheet_link.resend_email_id, timesheet_recap.resend_id,
  -- communication_message.resend_email_id.
  resend_email_id  text,
  event_type       text NOT NULL,          -- email.bounced | email.complained | email.delivery_delayed
  recipient_email  text,                   -- lowercased at write time
  staff_id         uuid REFERENCES public.staff(id),
  -- Resend's bounce classification: type = Permanent | Transient | Undetermined,
  -- subType = Suppressed | General | MailboxFull | …
  bounce_type      text,
  bounce_subtype   text,
  diagnostic       text,
  -- TRUE when this event put (or kept) the recipient in the bouncing state.
  -- Stored rather than re-derived so the classification rule at the time of the
  -- event is auditable even if the rule later changes.
  blocking         boolean NOT NULL DEFAULT false,
  occurred_at      timestamptz,            -- Resend's timestamp, not ours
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

COMMENT ON TABLE public.email_delivery_event IS
  'Append-only ledger of every OUTBOUND delivery event Resend reports (bounced / complained / delivery_delayed). The evidence behind staff.email_bounced_at. Service-role only (RLS on, no policies). Idempotent on svix_id.';


-- ── 3. timesheet_link.resend_email_id — the missing join key ─────────────────
-- Today NOTHING on timesheet_link records which Resend message carried the link:
-- issue-timesheet-links stamps sent_at and drops the id (it only survives on
-- communication_message.resend_email_id, which is written inside a try/catch and
-- is not guaranteed). Without it a bounce event cannot be traced to the shift it
-- silently killed. Additive and nullable — every existing row stays valid, and
-- rows written before this migration simply have no id.
ALTER TABLE public.timesheet_link
  ADD COLUMN IF NOT EXISTS resend_email_id text;

CREATE INDEX IF NOT EXISTS idx_timesheet_link_resend_email_id
  ON public.timesheet_link (resend_email_id) WHERE resend_email_id IS NOT NULL;

COMMENT ON COLUMN public.timesheet_link.resend_email_id IS
  'Resend message id of the MOST RECENT email that carried this link (the original issue, then each reminder overwrites it). The join key from an inbound bounce event back to the exact shift whose link never arrived.';


-- ── 4. record_email_delivery_event() — the single entry point ────────────────
-- The resend-inbound edge function calls ONLY this. Every classification rule
-- lives here so it is testable from SQL, re-runnable, and identical no matter
-- which client reports the event.
--
-- IDEMPOTENT. Svix retries the same event (same svix_id) after any non-2xx, so a
-- second call for an already-recorded event is a no-op that returns
-- { ok: true, duplicate: true } — it does NOT bump email_bounce_count again.
--
-- CLASSIFICATION — which events STOP future sends:
--   BLOCKING   email.complained            (any complaint: they marked it spam)
--              email.bounced, Permanent    (the mailbox does not exist / refuses)
--              email.bounced, subType Suppressed / OnAccountSuppressionList /
--                             OnSuppressionList  — Resend will not even attempt
--                             delivery, whatever the type field says. This is
--                             Apimeleki's exact case.
--   NOT BLOCKING
--              email.bounced, Transient    (mailbox full, greylisted — may land)
--              email.bounced, Undetermined (ambiguous — never cut off a possibly
--                                           working address on a guess)
--              email.delivery_delayed      (still in flight)
-- Non-blocking events are still recorded in full; they just don't set the flag.
--
-- SECURITY DEFINER so the webhook can write through it, with search_path pinned.
CREATE OR REPLACE FUNCTION public.record_email_delivery_event(
  p_event_type      text,
  p_recipient       text,
  p_resend_email_id text        DEFAULT NULL,
  p_svix_id         text        DEFAULT NULL,
  p_bounce_type     text        DEFAULT NULL,
  p_bounce_subtype  text        DEFAULT NULL,
  p_diagnostic      text        DEFAULT NULL,
  p_occurred_at     timestamptz DEFAULT NULL,
  p_payload         jsonb       DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $fix$
declare
  v_recipient text;
  v_staff_id  uuid;
  v_occurred  timestamptz;
  v_blocking  boolean := false;
  v_reason    text;
  v_type      text;
  v_subtype   text;
begin
  if p_event_type is null or btrim(p_event_type) = '' then
    return jsonb_build_object('ok', false, 'error', 'event_type_required');
  end if;

  v_recipient := nullif(lower(btrim(coalesce(p_recipient, ''))), '');
  v_occurred  := coalesce(p_occurred_at, now());
  v_type      := lower(btrim(coalesce(p_bounce_type, '')));
  v_subtype   := lower(btrim(coalesce(p_bounce_subtype, '')));

  -- Idempotency: a Svix retry carries the same svix_id. Bail BEFORE touching any
  -- counter so a retried bounce is not counted twice.
  if p_svix_id is not null and exists (
    select 1 from public.email_delivery_event e where e.svix_id = p_svix_id
  ) then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;

  -- ── Resolve the event back to a person ────────────────────────────────────
  -- 1. The precise route: the Resend message id we stamped on the timesheet link
  --    we sent. Exact, and survives an address that was edited after the send.
  -- 2. The general route: a case-insensitive match on the address itself. This
  --    is the one that works for EVERY sender (recaps, portal receipts,
  --    crm-send-messages), so it is the fallback rather than the primary.
  --    An active record wins a stale duplicate.
  if p_resend_email_id is not null then
    select tl.staff_id into v_staff_id
      from public.timesheet_link tl
     where tl.resend_email_id = p_resend_email_id
       and tl.staff_id is not null
     order by tl.created_at desc
     limit 1;
  end if;

  if v_staff_id is null and v_recipient is not null then
    select s.id into v_staff_id
      from public.staff s
     where lower(s.contact_email) = v_recipient
     order by (s.status = 'active') desc, s.updated_at desc
     limit 1;
  end if;

  -- ── Classify ──────────────────────────────────────────────────────────────
  if p_event_type = 'email.complained' then
    v_blocking := true;
    v_reason   := 'complaint';
  elsif p_event_type = 'email.bounced' then
    if v_type in ('permanent', 'hard')
       or v_subtype in ('suppressed', 'onaccountsuppressionlist', 'onsuppressionlist') then
      v_blocking := true;
      v_reason   := 'hard_bounce';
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

  -- ── Roll up onto the staff record ─────────────────────────────────────────
  -- Nothing to roll up when the recipient is not a caregiver (a payer bounce, an
  -- internal address): the ledger row above is still written, so the event is
  -- never lost, it just doesn't flag anybody.
  if v_staff_id is not null then
    if v_blocking then
      update public.staff s
         set -- coalesce, NOT overwrite: this is when it STARTED.
             email_bounced_at     = coalesce(s.email_bounced_at, v_occurred),
             email_bounce_reason  = v_reason,
             email_bounce_detail  = coalesce(nullif(p_diagnostic, ''), s.email_bounce_detail),
             email_bounce_count   = coalesce(s.email_bounce_count, 0) + 1,
             email_last_bounce_at = v_occurred
       where s.id = v_staff_id;
    elsif p_event_type = 'email.delivery_delayed' then
      -- Recorded, never blocking. A delayed message may still be delivered.
      update public.staff s
         set email_delivery_delayed_at = v_occurred
       where s.id = v_staff_id;
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'staff_id', v_staff_id,
    'blocking', v_blocking,
    'reason', v_reason,
    'recipient', v_recipient
  );
end;
$fix$;

COMMENT ON FUNCTION public.record_email_delivery_event(text, text, text, text, text, text, text, timestamptz, jsonb) IS
  'Single idempotent entry point for outbound Resend delivery events. Records the event in email_delivery_event and, for a hard bounce or complaint, marks staff.email_bounced_at. Called by the resend-inbound edge function; safe to replay (idempotent on svix_id).';

-- Deliberately NOT granted to anon/authenticated: only the service-role webhook
-- may write delivery state. A browser must never be able to flag an address.
REVOKE ALL ON FUNCTION public.record_email_delivery_event(text, text, text, text, text, text, text, timestamptz, jsonb) FROM PUBLIC;


-- ── 5. Clearing the state when the address is edited ─────────────────────────
-- REQUIREMENT: when an admin fixes a caregiver's email, the new address must be
-- tried — with no separate "un-flag" action to remember.
--
-- WHY A TRIGGER AND NOT UI CODE: the flag would otherwise survive any write path
-- that isn't StaffFormDialog — the out-of-repo importStaff function, a direct
-- PostgREST call, a SQL fix. The bouncing state belongs to the ADDRESS, so it
-- must die with the address, whoever changes it.
--
-- Fires ONLY when contact_email actually changes (IS DISTINCT FROM handles NULL
-- on both sides). Every other staff update — status, pay, role, DO NOT REHIRE —
-- passes through completely untouched.
CREATE OR REPLACE FUNCTION public.clear_staff_email_bounce_on_email_change()
 RETURNS trigger
 LANGUAGE plpgsql
AS $fix$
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
end;
$fix$;

drop trigger if exists trg_clear_staff_email_bounce on public.staff;
CREATE TRIGGER trg_clear_staff_email_bounce
  BEFORE UPDATE ON public.staff
  FOR EACH ROW EXECUTE FUNCTION public.clear_staff_email_bounce_on_email_change();
