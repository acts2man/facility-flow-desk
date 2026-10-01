-- Approval requests: "Ask a question" (Part A) + history mirrored to the
-- linked resident's Notes (Part B).
--
-- PART A — questions
--   • task_comment.kind: 'comment' (default) | 'question' | 'reply'.
--     The UI posts a question as kind='question'. A comment from the REQUESTER
--     (task.assigned_to / assigned_by) while a question is pending is
--     re-labelled 'reply' here, in the database, so every composer path that
--     writes a comment answers the question without knowing about it.
--   • task.question_pending_since: set by the first unanswered question, cleared
--     by the requester's reply. Drives the "Question pending" badge.
--   • A question NEVER touches task.status / approved_by / closed_at — it is not
--     a decision, so the "first decision closes the request" rule never sees it.
--
-- PART B — resident Notes history
--   • resident_note.source_task_id links ONE billing_general note to an
--     approval_request task (unique — never two notes for one task).
--   • public.resident_note_sync_approval_task(task_id) is the single,
--     idempotent writer: it creates the note (author = requester) the first
--     time the task has a resident, moves it if the resident changes, soft-
--     deletes it if the resident is removed, and REBUILDS the task-sourced part
--     of the note's thread from task_comment (every comment, labelled question
--     / reply / comment) and task_event (approved / declined / cancelled /
--     reopened). Entries are keyed by source_ref, so re-running is a no-op.
--   • Triggers on task, task_comment and task_event call it, so it works from
--     any page or function that edits the task.
--
-- No access-rule changes: RLS on task / task_comment / resident_note is
-- untouched. The trigger functions are SECURITY DEFINER only so the mirror
-- write cannot be blocked by the actor's own row visibility; EXECUTE is revoked
-- from API roles so none of them is callable as an RPC.
--
-- Touches no invoice / billing logic. No data backfill here — the 3 existing
-- linked approval requests are backfilled separately after confirmation.

-- ── Columns ──────────────────────────────────────────────────────────────────
ALTER TABLE public.task_comment
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'comment';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'task_comment_kind_check') THEN
    ALTER TABLE public.task_comment
      ADD CONSTRAINT task_comment_kind_check CHECK (kind IN ('comment', 'question', 'reply'));
  END IF;
END $$;

ALTER TABLE public.task
  ADD COLUMN IF NOT EXISTS question_pending_since timestamptz;

ALTER TABLE public.resident_note
  ADD COLUMN IF NOT EXISTS source_task_id uuid REFERENCES public.task(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS resident_note_source_task_id_key
  ON public.resident_note (source_task_id)
  WHERE source_task_id IS NOT NULL;

-- ── Helpers ──────────────────────────────────────────────────────────────────
-- Display name for a user_profile id (same precedence the UI uses).
CREATE OR REPLACE FUNCTION public.approval_note_user_name(p_user uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(
           nullif(trim(up.display_name), ''),
           nullif(trim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
           up.email,
           'Unknown user')
    FROM public.user_profile up
   WHERE up.id = p_user;
$$;

-- Functional role snapshot for a user (what resident_note.author_role stores).
CREATE OR REPLACE FUNCTION public.approval_note_user_role(p_user uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(
           (SELECT fa.assigned_role
              FROM public.functional_assignment fa
             WHERE lower(fa.user_email) = lower(up.email)
             ORDER BY fa.updated_at DESC NULLS LAST
             LIMIT 1),
           up.role)
    FROM public.user_profile up
   WHERE up.id = p_user;
$$;

-- LLC for a resident, derived Assignment → Bed → Room → Facility → llc_id
-- (CLAUDE.md §3 rule 3 — never resident.llc_id). Current open assignment first,
-- else the most recent one. NULL when the chain is incomplete.
CREATE OR REPLACE FUNCTION public.approval_note_resident_llc(p_resident uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT f.llc_id
    FROM public.assignment a
    JOIN public.bed b      ON b.id = a.bed_id
    JOIN public.room r     ON r.id = b.room_id
    JOIN public.facility f ON f.id = r.facility_id
   WHERE a.resident_id = p_resident
   ORDER BY (a.end_date IS NULL) DESC, a.start_date DESC NULLS LAST, a.created_at DESC
   LIMIT 1;
$$;

-- Note body = what was requested. Category labels mirror APPROVAL_CATEGORIES in
-- src/lib/taskApprovals.js.
CREATE OR REPLACE FUNCTION public.approval_note_body(t public.task)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT concat_ws(E'\n',
    'Approval request: ' || coalesce(nullif(trim(t.title), ''), '(untitled)'),
    'Category: ' || CASE t.approval_category
        WHEN 'payment_plan'     THEN 'Payment plan'
        WHEN 'write_off'        THEN 'Write-off'
        WHEN 'fee_waiver'       THEN 'Fee waiver'
        WHEN 'refund'           THEN 'Refund'
        WHEN 'ap_disbursement'  THEN 'AP disbursement'
        WHEN 'rate_exception'   THEN 'Rate exception'
        WHEN 'subscription'     THEN 'Subscription / membership'
        WHEN 'software'         THEN 'Software / license'
        WHEN 'equipment'        THEN 'Equipment / furniture'
        WHEN 'supplies'         THEN 'Supplies / bulk order'
        WHEN 'vendor_contract'  THEN 'New vendor or contract'
        WHEN 'repair'           THEN 'Repair / maintenance'
        WHEN 'marketing'        THEN 'Marketing / advertising'
        WHEN 'travel'           THEN 'Travel'
        WHEN 'hiring'           THEN 'Hiring / new contractor'
        WHEN 'contractor_rate'  THEN 'Contractor pay rate change'
        WHEN 'bonus'            THEN 'Bonus / incentive pay'
        WHEN 'policy_exception' THEN 'Policy exception'
        WHEN 'other'            THEN 'Other'
        ELSE coalesce(t.approval_category, '—')
      END,
    'Amount: ' || CASE
        WHEN t.approval_amount IS NULL THEN '—'
        ELSE trim(to_char(t.approval_amount, 'FM$999,999,999,990.00'))
          || CASE t.approval_recurrence
               WHEN 'monthly'   THEN ' / month'
               WHEN 'quarterly' THEN ' / quarter'
               WHEN 'annual'    THEN ' / year'
               ELSE ''
             END
      END,
    'Done when: ' || coalesce(nullif(trim(t.acceptance_criteria), ''), '—'),
    -- Details only when they add something (some requests repeat "Done when").
    CASE WHEN nullif(trim(t.description), '') IS NOT NULL
              AND trim(t.description) IS DISTINCT FROM trim(t.acceptance_criteria)
         THEN 'Details: ' || trim(t.description) END,
    'Requested by: ' || coalesce(public.approval_note_user_name(coalesce(t.assigned_by, t.assigned_to)), '—'),
    'Due: ' || coalesce(to_char(t.due_date, 'Mon FMDD, YYYY'), '—')
  );
$$;

-- ── The one writer ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.resident_note_sync_approval_task(p_task_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  t       public.task;
  n       public.resident_note;
  v_found boolean;
  v_gen   jsonb;
  v_keep  jsonb;
  v_thread jsonb;
  v_requester uuid;
BEGIN
  SELECT * INTO t FROM public.task WHERE id = p_task_id;
  IF NOT FOUND OR t.task_type IS DISTINCT FROM 'approval_request' THEN
    RETURN NULL;
  END IF;

  SELECT * INTO n FROM public.resident_note WHERE source_task_id = t.id;
  v_found := FOUND;

  -- Resident removed from the task → hide the note (soft delete, never hard).
  IF t.resident_id IS NULL THEN
    IF v_found AND n.deleted_at IS NULL THEN
      UPDATE public.resident_note
         SET deleted_at = now(), updated_at = now()
       WHERE id = n.id;
    END IF;
    RETURN CASE WHEN v_found THEN n.id END;
  END IF;

  v_requester := coalesce(t.assigned_by, t.assigned_to);

  -- Task-sourced thread entries: every comment + the decision-type events.
  SELECT coalesce(jsonb_agg(e ORDER BY (e->>'created_at')::timestamptz, e->>'source_ref'), '[]'::jsonb)
    INTO v_gen
    FROM (
      SELECT jsonb_build_object(
               'kind',           c.kind,
               'body',           c.body,
               'created_at',     c.created_at,
               'author_user_id', c.author_id,
               'author_role',    public.approval_note_user_role(c.author_id),
               'source_ref',     'task_comment:' || c.id,
               'task_id',        t.id) AS e
        FROM public.task_comment c
       WHERE c.task_id = t.id
      UNION ALL
      SELECT jsonb_build_object(
               'kind',           'decision',
               'decision',       ev.event,
               'body',           CASE ev.event
                   WHEN 'approved' THEN
                     'Approved by ' || coalesce(public.approval_note_user_name(ev.actor_id), 'an executive')
                     || CASE WHEN nullif(trim(ev.detail), '') IS NOT NULL
                                  AND ev.detail <> 'approval granted'
                             THEN E'\nNote: ' || trim(ev.detail) ELSE '' END
                   WHEN 'declined' THEN
                     'Declined by ' || coalesce(public.approval_note_user_name(ev.actor_id), 'an executive')
                     || CASE WHEN nullif(trim(ev.detail), '') IS NOT NULL
                             THEN E'\nReason: ' || trim(ev.detail) ELSE '' END
                   WHEN 'cancelled' THEN
                     'Request cancelled by ' || coalesce(public.approval_note_user_name(ev.actor_id), 'a user')
                     || CASE WHEN nullif(trim(ev.detail), '') IS NOT NULL
                             THEN E'\nReason: ' || trim(ev.detail) ELSE '' END
                   WHEN 'reopened' THEN
                     'Request reopened by ' || coalesce(public.approval_note_user_name(ev.actor_id), 'a user')
                 END,
               'created_at',     ev.created_at,
               'author_user_id', ev.actor_id,
               'author_role',    public.approval_note_user_role(ev.actor_id),
               'source_ref',     'task_event:' || ev.id,
               'task_id',        t.id) AS e
        FROM public.task_event ev
       WHERE ev.task_id = t.id
         AND ev.event IN ('approved', 'declined', 'cancelled', 'reopened')
    ) s;

  IF NOT v_found THEN
    INSERT INTO public.resident_note (
      resident_id, llc_id, note_type, body, author_user_id, author_role,
      pinned, attachments, thread, source_task_id, created_at, updated_at)
    VALUES (
      t.resident_id,
      public.approval_note_resident_llc(t.resident_id),
      'billing_general',
      public.approval_note_body(t),
      v_requester,
      public.approval_note_user_role(v_requester),
      false, '[]'::jsonb, v_gen, t.id,
      coalesce(t.created_at, now()), now())
    RETURNING * INTO n;
    RETURN n.id;
  END IF;

  -- Keep any entries that did NOT come from this task (e.g. a follow-up
  -- completion someone added to the note), then lay the task entries back in.
  SELECT coalesce(jsonb_agg(e), '[]'::jsonb)
    INTO v_keep
    FROM jsonb_array_elements(coalesce(n.thread, '[]'::jsonb)) e
   WHERE coalesce(e->>'source_ref', '') NOT LIKE 'task\_comment:%'
     AND coalesce(e->>'source_ref', '') NOT LIKE 'task\_event:%';

  SELECT coalesce(jsonb_agg(e ORDER BY (e->>'created_at')::timestamptz NULLS FIRST), '[]'::jsonb)
    INTO v_thread
    FROM jsonb_array_elements(v_keep || v_gen) e;

  UPDATE public.resident_note
     SET thread      = v_thread,
         -- Resident changed on the task → the note follows it (and is restored
         -- if a previous unlink had hidden it).
         resident_id = t.resident_id,
         llc_id      = CASE WHEN n.resident_id IS DISTINCT FROM t.resident_id
                            THEN public.approval_note_resident_llc(t.resident_id)
                            ELSE n.llc_id END,
         deleted_at  = CASE WHEN n.resident_id IS DISTINCT FROM t.resident_id
                            THEN NULL ELSE n.deleted_at END,
         -- Keep the summary current with the task until a person edits it.
         body        = CASE WHEN n.edited_at IS NULL
                            THEN public.approval_note_body(t) ELSE n.body END,
         updated_at  = now()
   WHERE id = n.id
     AND (thread IS DISTINCT FROM v_thread
          OR resident_id IS DISTINCT FROM t.resident_id
          OR (n.edited_at IS NULL AND body IS DISTINCT FROM public.approval_note_body(t)));

  RETURN n.id;
END;
$$;

-- ── Triggers ─────────────────────────────────────────────────────────────────
-- task_comment BEFORE INSERT: a plain comment from the requester while a
-- question is pending is the reply.
CREATE OR REPLACE FUNCTION public.trg_task_comment_approval_kind()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  t public.task;
BEGIN
  IF NEW.kind IS DISTINCT FROM 'comment' THEN
    RETURN NEW;
  END IF;
  SELECT * INTO t FROM public.task WHERE id = NEW.task_id;
  IF FOUND
     AND t.task_type = 'approval_request'
     AND t.question_pending_since IS NOT NULL
     AND NEW.author_id IS NOT NULL
     AND NEW.author_id IN (t.assigned_to, t.assigned_by) THEN
    NEW.kind := 'reply';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_task_comment_approval_kind ON public.task_comment;
CREATE TRIGGER trg_task_comment_approval_kind
  BEFORE INSERT ON public.task_comment
  FOR EACH ROW EXECUTE FUNCTION public.trg_task_comment_approval_kind();

-- task_comment AFTER INSERT/UPDATE: maintain the pending flag, mirror to Notes.
CREATE OR REPLACE FUNCTION public.trg_task_comment_approval_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_type text;
BEGIN
  SELECT task_type INTO v_type FROM public.task WHERE id = NEW.task_id;
  IF v_type IS DISTINCT FROM 'approval_request' THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.kind = 'question' THEN
      UPDATE public.task
         SET question_pending_since = coalesce(question_pending_since, NEW.created_at)
       WHERE id = NEW.task_id;
    ELSIF NEW.kind = 'reply' THEN
      UPDATE public.task
         SET question_pending_since = NULL
       WHERE id = NEW.task_id
         AND question_pending_since IS NOT NULL;
    END IF;
  END IF;

  PERFORM public.resident_note_sync_approval_task(NEW.task_id);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_task_comment_approval_sync ON public.task_comment;
CREATE TRIGGER trg_task_comment_approval_sync
  AFTER INSERT OR UPDATE OF body, kind ON public.task_comment
  FOR EACH ROW EXECUTE FUNCTION public.trg_task_comment_approval_sync();

-- task_event AFTER INSERT: decisions flow into the note.
CREATE OR REPLACE FUNCTION public.trg_task_event_approval_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.event IN ('approved', 'declined', 'cancelled', 'reopened') THEN
    PERFORM public.resident_note_sync_approval_task(NEW.task_id);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_task_event_approval_sync ON public.task_event;
CREATE TRIGGER trg_task_event_approval_sync
  AFTER INSERT ON public.task_event
  FOR EACH ROW EXECUTE FUNCTION public.trg_task_event_approval_sync();

-- task AFTER INSERT/UPDATE: create / move / refresh the note when the resident
-- (or what was requested) changes, wherever the task is edited.
CREATE OR REPLACE FUNCTION public.trg_task_approval_note_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.task_type = 'approval_request'
     AND (NEW.resident_id IS NOT NULL
          OR EXISTS (SELECT 1 FROM public.resident_note WHERE source_task_id = NEW.id)) THEN
    PERFORM public.resident_note_sync_approval_task(NEW.id);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_task_approval_note_sync ON public.task;
CREATE TRIGGER trg_task_approval_note_sync
  AFTER INSERT OR UPDATE OF resident_id, task_type, title, description, acceptance_criteria,
                            approval_category, approval_amount, approval_recurrence,
                            due_date, assigned_by
  ON public.task
  FOR EACH ROW EXECUTE FUNCTION public.trg_task_approval_note_sync();

-- None of these are RPCs.
REVOKE ALL ON FUNCTION public.approval_note_user_name(uuid)            FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.approval_note_user_role(uuid)            FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.approval_note_resident_llc(uuid)         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.approval_note_body(public.task)          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resident_note_sync_approval_task(uuid)   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_task_comment_approval_kind()         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_task_comment_approval_sync()         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_task_event_approval_sync()           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trg_task_approval_note_sync()            FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
