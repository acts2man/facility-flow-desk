import { createClient } from "npm:@supabase/supabase-js@2";
import { renderReceiptEmail, docNounOf, returnedNoticeCopy } from "../_shared/caregiverEmails.ts";

// ============================================================================
// timesheet-portal — anonymous (verify_jwt=false), service-role edge function
// that backs the caregiver timesheet LINK page ({portal_base_url}/t/{token}).
//
// Caregivers have NO CRM login. The ONLY identity is the link token: every
// action resolves `token → timesheet_link → staff_id` and operates strictly on
// that one staff member's data. This file is vendored into the repo so the
// portal backend is version-controlled.
//
// Actions:
//   fetch, acknowledge, submit, request_link, request_correction  (unchanged)
//   list_time_off, request_time_off                               (added — PTO)
//
// States returned by `fetch`: open, returned, submitted, absent, period_locked,
// expired, not_yet, before_shift_end. "returned" is a REJECTED timecard the
// caregiver may correct and resubmit — see the RETURNED-FOR-CORRECTION block
// below; `submit` UPDATES that row instead of inserting a second one.
//
// The two PTO actions reuse the EXACT same token→staff_id resolution the
// timesheet submission uses. They touch only public.time_off (+ the token's own
// timesheet_link row, already loaded). No login, PIN, or email lookup.
// ============================================================================

const CERT_VERSION = "2026-07-22";
// ⚠️ DUPLICATED SOURCE — SINGLE MEANING. This certification is mirrored in the
// frontend at src/lib/timesheetsData.js (CERTIFICATION_TEXT, keyed by
// CERT_VERSION) so the Timesheets / Timecard Approval preview drawer can show a
// reviewer the exact attestation the caregiver agreed to. The two copies MUST
// change together: whenever you edit CERT_VERSION or CERT_POINTS here, add the
// matching version key + text there in the SAME change. The test
// src/lib/__tests__/certificationText.test.js reads THIS file and FAILS if the
// current version's frontend text does not match CERT_POINTS below.
const CERT_POINTS = [
  "I personally worked at the facility and on the date shown above.",
  "The shift and break times shown are accurate; where they differed, I have edited them.",
  "I received at least five hours of uninterrupted sleep, or I have completed the disclosure above.",
  "I did not share my link with anyone, and no one submitted this timesheet on my behalf.",
  "The information is true and complete, and I have not falsified any entry.",
  "I understand this timesheet is the basis for my pay and may be shown to labor or licensing authorities.",
];
const SLEEP_DISCLOSURE = "If you were unable to get five (5) hours of uninterrupted sleep during this shift, you must submit a written report of the reason why, an incident report, and proof and a log of who this was reported to.";
const STANDARD_BREAKS = [{ out: "11:00", in: "12:00" }, { out: "14:00", in: "15:00" }, { out: "18:00", in: "19:00" }];

// ── PTO request guardrails (added) ──────────────────────────────────────────
// Time-off request categories a caregiver may pick (stored on time_off.scope,
// a NOT NULL column). Kept server-side so a tampered client can't inject junk.
const TIME_OFF_SCOPES = ["vacation", "sick", "personal", "bereavement", "family", "jury_duty", "unpaid", "other"];
// Rate limits, keyed to the staff member the token resolves to (one token = one
// shift = one staff). A leaked link therefore cannot flood the review queue.
const PTO_RATE_WINDOW_MS = 60_000; // no more than N submissions per rolling minute
const PTO_RATE_MAX_IN_WINDOW = 3;
const PTO_MAX_OPEN_PENDING = 20;   // hard cap on outstanding pending requests

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const laDate = (i: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "long", month: "short", day: "numeric", year: "numeric" }).format(new Date(i));
const laTime = (i: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(i));
const laStamp = (i: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(i));
const hhmm = (t: string | null) => { if (!t) return null; const [h, m] = String(t).split(":"); const hr = Number(h); return `${hr % 12 === 0 ? 12 : hr % 12}:${m} ${hr >= 12 ? "PM" : "AM"}`; };
const laInput = (i: string) => { const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(i)); const g = (t: string) => p.find(x => x.type === t)?.value ?? "00"; return `${g("year")}-${g("month")}-${g("day")}T${g("hour") === "24" ? "00" : g("hour")}:${g("minute")}`; };

// YYYY-MM-DD calendar date validator for PTO request dates.
const isYmd = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

// The submission-receipt email is rendered by the shared, data-driven renderer
// (see ../_shared/caregiverEmails.ts) so it matches the LLC's link-email variant
// and pulls every caregiver-facing phrase from llc_sender.email_copy / doc_noun.

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const RESEND_KEY = Deno.env.get("RESEND_API_KEY");
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;

  let body: any;
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }
  const { action, token } = body ?? {};
  if (!token) return json({ ok: false, error: "missing_token" }, 400);

  const { data: link } = await supabase.from("timesheet_link")
    .select("id, token, schedule_assignment_id, staff_id, facility_id, llc_id, valid_from, valid_until, used_at, status")
    .eq("token", token).maybeSingle();
  if (!link) return json({ ok: false, error: "invalid_link" }, 404);

  const [{ data: sa }, { data: staff }, { data: fac }, { data: sender }] = await Promise.all([
    supabase.from("schedule_assignment").select("id, service_date, shift_start, shift_end, ack_status, ack_at, expected_arrival, absence_reason, break_1_start, break_1_end, break_2_start, break_2_end, break_3_start, break_3_end").eq("id", link.schedule_assignment_id).maybeSingle(),
    supabase.from("staff").select("id, first_name, last_name, contact_email, esign_consent_at").eq("id", link.staff_id).maybeSingle(),
    supabase.from("facility").select("id, display_name, address, break_count").eq("id", link.facility_id).maybeSingle(),
    supabase.from("llc_sender").select("llc_id, display_name, from_address, reply_to, portal_base_url, brand_color, brand_button, brand_font, doc_noun, email_variant, email_copy").eq("llc_id", link.llc_id).maybeSingle(),
  ]);
  if (!sa || !staff || !fac) return json({ ok: false, error: "link_target_missing" }, 404);

  const now = new Date();
  const shiftEnd = new Date(sa.shift_end);
  const beforeEnd = now < shiftEnd;
  const expired = now > new Date(link.valid_until);
  const notYet = now < new Date(link.valid_from);
  const linkRevoked = link.status === "revoked" || link.status === "expired";

  // ── PTO: list this token's OWN time-off requests ───────────────────────────
  // Strictly scoped to the staff_id the token resolves to — a token can never
  // read another staff member's requests. Allowed on any live (non-revoked)
  // token so a caregiver can check status even after the shift window closes.
  if (action === "list_time_off") {
    if (linkRevoked) return json({ ok: false, error: "invalid_link" }, 404);
    const { data: rows, error } = await supabase.from("time_off")
      .select("id, scope, reason, starts_on, ends_on, note, status, requested_at, requested_via, decided_at, decision_note")
      .eq("staff_id", link.staff_id)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) return json({ ok: false, error: "read_failed", detail: error.message }, 500);
    return json({ ok: true, staff_first: staff.first_name, scopes: TIME_OFF_SCOPES, requests: rows ?? [] });
  }

  // ── PTO: submit a new time-off request ─────────────────────────────────────
  // Writes ONLY to public.time_off. created_by stays null (no user account).
  // requested_via='caregiver_link'. submit_ip captured like the timecard submit.
  if (action === "request_time_off") {
    if (linkRevoked) return json({ ok: false, error: "invalid_link" }, 404);
    if (expired) return json({ ok: false, error: "expired", message: "This link has expired. Ask your home for a new link to request time off." }, 409);
    if (notYet) return json({ ok: false, error: "not_yet" }, 409);

    const p = body.payload ?? {};
    const scope = String(p.scope ?? "").trim();
    const startsOn = String(p.starts_on ?? "").trim();
    const endsOn = String(p.ends_on ?? "").trim();
    const reason = p.reason ? String(p.reason).trim().slice(0, 200) : null;
    const note = p.note ? String(p.note).trim().slice(0, 2000) : null;
    if (!TIME_OFF_SCOPES.includes(scope)) return json({ ok: false, error: "bad_scope" }, 400);
    if (!isYmd(startsOn) || !isYmd(endsOn)) return json({ ok: false, error: "dates_required" }, 400);
    if (endsOn < startsOn) return json({ ok: false, error: "bad_range", message: "The end date can't be before the start date." }, 400);

    // Rate limit per token's staff: short-window throttle + outstanding-pending cap.
    const since = new Date(now.getTime() - PTO_RATE_WINDOW_MS).toISOString();
    const { count: recent } = await supabase.from("time_off")
      .select("id", { count: "exact", head: true })
      .eq("staff_id", link.staff_id).eq("requested_via", "caregiver_link").gte("requested_at", since);
    if ((recent ?? 0) >= PTO_RATE_MAX_IN_WINDOW) return json({ ok: false, error: "rate_limited", message: "Too many requests just now. Please wait a minute and try again." }, 429);
    const { count: pendingCount } = await supabase.from("time_off")
      .select("id", { count: "exact", head: true })
      .eq("staff_id", link.staff_id).eq("requested_via", "caregiver_link").eq("status", "pending");
    if ((pendingCount ?? 0) >= PTO_MAX_OPEN_PENDING) return json({ ok: false, error: "too_many_pending", message: "You already have several pending requests. Please wait for those to be reviewed." }, 429);

    const at = now.toISOString();
    const { data: created, error } = await supabase.from("time_off").insert({
      staff_id: link.staff_id,
      scope,
      reason,
      starts_on: startsOn,
      ends_on: endsOn,
      note,
      status: "pending",
      requested_via: "caregiver_link",
      requested_at: at,
      created_by: null,
      submit_ip: ip,
    }).select("id").single();
    if (error) return json({ ok: false, error: "insert_failed", detail: error.message }, 500);
    return json({ ok: true, request_id: created.id, message: "Your time-off request has been sent for approval." });
  }

  // Every column the correction form needs to prefill is selected here: a
  // returned (rejected) timecard is EDITED, not retyped from scratch.
  const { data: card } = await supabase.from("timecard")
    .select("id, status, signed_at, signature_name, clock_in, clock_out, break1_out, break1_in, break2_out, break2_in, break3_out, break3_in, extra_breaks, caregiver_note, sleep_disclosure_ok, sleep_disclosure_reason, sleep_reported_to, rejection_note, rejected_at")
    .eq("staff_id", link.staff_id).eq("facility_id", link.facility_id).eq("work_date", sa.service_date).maybeSingle();
  const { data: period } = await supabase.from("pay_period").select("period_start, period_end, lock_at, status").lte("period_start", sa.service_date).gte("period_end", sa.service_date).maybeSingle();
  const periodLocked = !!period && (period.status !== "open" || now > new Date(period.lock_at));

  // ── RETURNED-FOR-CORRECTION ────────────────────────────────────────────────
  // A reviewer rejecting a timecard emails the caregiver "please correct your
  // <doc> and resubmit it". That is only possible if the link OPENS again: the
  // state machine used to treat the mere existence of a timecard row as
  // "submitted", so a rejected caregiver saw a dead "already submitted" page and
  // could do nothing. `rejected` reopens the link; every other status
  // (pending / approved / paid) still locks it.
  //
  // The reopen is deliberately narrow — it is an office-initiated correction
  // window, NOT a general loosening of link lifetime:
  //   • token generation, valid_from/valid_until and the 15-hour window are
  //     untouched; `expired` still governs every non-returned state.
  //   • a REVOKED link stays dead — the office killed that token on purpose.
  //   • a locked pay period still wins: payroll is closed, correction is not
  //     a portal action any more.
  //   • it closes itself. Resubmitting flips the row back to 'pending', which
  //     locks the link again on the very next fetch, so one rejection buys
  //     exactly one correction.
  // Because the rejection happens well after the shift (and therefore usually
  // after valid_until), `expired` is NOT applied to this state — otherwise the
  // reopen would be dead on arrival for every real rejection.
  const rejected = card?.status === "rejected";
  const reopened = rejected && !periodLocked && !linkRevoked;

  const bc = Math.min(Math.max(fac.break_count ?? 2, 0), 3);
  // Prefill the breaks the caregiver was ACTUALLY assigned on this shift's
  // schedule_assignment row (auto-staggered by slot). `time` comes back
  // "HH:MM:SS" — trim to "HH:MM". Fall back to STANDARD_BREAKS only when the row
  // carries none (e.g. a guarded past day the trigger never staged).
  const hm = (t: string | null) => (t ? String(t).slice(0, 5) : null);
  const assignedBreaks = [
    { out: hm(sa.break_1_start), in: hm(sa.break_1_end) },
    { out: hm(sa.break_2_start), in: hm(sa.break_2_end) },
    { out: hm(sa.break_3_start), in: hm(sa.break_3_end) },
  ].filter((b) => b.out && b.in);

  // What the caregiver ACTUALLY submitted last time, read back off the timecard
  // so a correction starts from their own numbers instead of a blank form.
  // `time` columns come back "HH:MM:SS" (trimmed by hm); extra_breaks is a jsonb
  // array of {out,in} beyond the three break columns.
  const submittedBreaks = card
    ? [
        { out: hm(card.break1_out), in: hm(card.break1_in) },
        { out: hm(card.break2_out), in: hm(card.break2_in) },
        { out: hm(card.break3_out), in: hm(card.break3_in) },
        ...(Array.isArray(card.extra_breaks) ? card.extra_breaks.map((b: any) => ({ out: hm(b?.out), in: hm(b?.in) })) : []),
      ].filter((b) => b.out && b.in)
    : [];
  const prefill = reopened
    ? {
        shift_start: card!.clock_in ?? sa.shift_start,
        shift_end: card!.clock_out ?? sa.shift_end,
        shift_start_input: laInput(card!.clock_in ?? sa.shift_start),
        shift_end_input: laInput(card!.clock_out ?? sa.shift_end),
        breaks: submittedBreaks,
        signature_name: card!.signature_name ?? null,
        caregiver_note: card!.caregiver_note ?? null,
        sleep_disclosure_ok: card!.sleep_disclosure_ok !== false,
        sleep_disclosure_reason: card!.sleep_disclosure_reason ?? null,
        sleep_reported_to: card!.sleep_reported_to ?? null,
      }
    : null;

  const brand = { color: sender?.brand_color ?? "#134C3F", button: sender?.brand_button ?? "#1F6F5C", font: sender?.brand_font ?? "Georgia, serif" };
  const sheet = {
    llc_name: sender?.display_name ?? "", reply_to: sender?.reply_to || sender?.from_address || "", brand,
    // The LLC's own noun for this document ("Service Log", "Time Log", "Work
    // Summary Report", …). The page needs it to title its own headings and
    // buttons; without it the only word it could use is "timesheet", which must
    // never reach a 1099 contractor whose LLC calls the document something else.
    doc_noun: docNounOf(sender ?? {}),
    first_name: staff.first_name, full_name: `${staff.first_name} ${staff.last_name}`.trim(),
    facility_name: fac.display_name, facility_address: fac.address ?? "",
    service_date: sa.service_date, date_label: laDate(sa.shift_start),
    shift_label: `${laTime(sa.shift_start)} – ${laTime(sa.shift_end)}`,
    shift_start: sa.shift_start, shift_end: sa.shift_end,
    // The *_input / breaks fields are what the form binds to. On a returned
    // timecard they carry the caregiver's OWN previous entry so they correct
    // what they wrote; sa.shift_start/_end above stay the schedule of record.
    shift_start_input: prefill?.shift_start_input ?? laInput(sa.shift_start),
    shift_end_input: prefill?.shift_end_input ?? laInput(sa.shift_end),
    shift_end_label: laStamp(sa.shift_end), total_label: "1 day worked",
    breaks: prefill?.breaks?.length ? prefill.breaks : (assignedBreaks.length ? assignedBreaks : STANDARD_BREAKS.slice(0, bc)),
    cert_version: CERT_VERSION, cert_points: CERT_POINTS,
    sleep_disclosure: SLEEP_DISCLOSURE, needs_esign_consent: !staff.esign_consent_at,
    ack_status: sa.ack_status ?? null, expected_arrival: sa.expected_arrival ?? null,
    // Returned-for-correction context. The reviewer's note is the whole point of
    // the round trip — the caregiver cannot fix what they can't read — so it is
    // exposed both here (inside `sheet`, which the page already renders from)
    // and at the top level of the fetch payload.
    returned: !!prefill,
    rejection_note: prefill ? (card!.rejection_note ?? null) : null,
    rejected_at_label: prefill && card!.rejected_at ? laStamp(card!.rejected_at) : null,
    // Wording for the notice the page shows above the form in this state, and
    // for the submit button (which stops saying "submit" and starts saying
    // "resubmit"). Resolved server-side off the LLC's doc_noun so all twelve
    // LLCs stay in their own vocabulary and the page hardcodes no caregiver-
    // facing copy. Null in every other state.
    returned_notice: prefill ? returnedNoticeCopy(sender ?? {}) : null,
    prior_signature_name: prefill?.signature_name ?? null,
    prior_caregiver_note: prefill?.caregiver_note ?? null,
    prior_sleep_disclosure_ok: prefill ? prefill.sleep_disclosure_ok : null,
    prior_sleep_disclosure_reason: prefill?.sleep_disclosure_reason ?? null,
    prior_sleep_reported_to: prefill?.sleep_reported_to ?? null,
  };

  let state: string;
  if (reopened) state = "returned";                       // rejected → editable again
  else if (rejected && periodLocked) state = "period_locked"; // payroll closed; office must fix it
  else if (rejected) state = "expired";                   // link revoked → ask for a new one
  else if (card) state = "submitted";                     // pending / approved / paid → locked
  else if (sa.ack_status === "absent") state = "absent";
  else if (periodLocked) state = "period_locked";
  else if (expired) state = "expired";
  else if (notYet) state = "not_yet";
  else if (beforeEnd) state = "before_shift_end";
  else state = "open";

  const canAck = !card && !periodLocked && !expired && (beforeEnd || state === "absent");

  if (action === "fetch") {
    return json({ ok: true, state, sheet,
      submitted_at: card?.signed_at ?? null,
      submitted_at_label: card?.signed_at ? laStamp(card.signed_at) : null,
      submitted_signature: card?.signature_name ?? null,
      // Top-level mirrors of the returned-for-correction context in `sheet`.
      returned: state === "returned",
      rejection_note: state === "returned" ? (card!.rejection_note ?? null) : null,
      rejected_at_label: state === "returned" && card!.rejected_at ? laStamp(card!.rejected_at) : null,
      returned_notice: state === "returned" ? returnedNoticeCopy(sender ?? {}) : null,
      doc_noun: sheet.doc_noun,
      prefill,
      // A returned timecard signs (resubmits) exactly like an open one.
      can_sign: state === "open" || state === "returned", can_ack: canAck,
      can_request_new_link: state === "expired" && !periodLocked,
      // Nothing to "request a correction" on when the caregiver can just make it.
      can_request_correction: state === "submitted" });
  }

  if (action === "acknowledge") {
    const kind = String(body.ack ?? "").trim();
    if (!["confirmed", "late", "absent"].includes(kind)) return json({ ok: false, error: "bad_ack" }, 400);
    if (card) return json({ ok: false, error: "already_submitted" }, 409);

    const newArrival = kind === "late" ? (body.expected_arrival ?? null) : null;
    const newReason  = kind === "absent" ? (body.reason ?? null) : null;

    // Only notify the office when the answer MATERIALLY changes. Re-tapping the same
    // answer still updates the record, but must not spam the workforce inbox.
    const materiallyChanged =
      sa.ack_status !== kind ||
      (kind === "late"   && (sa.expected_arrival ?? null) !== newArrival) ||
      (kind === "absent" && (sa.absence_reason  ?? null) !== newReason);

    await supabase.from("schedule_assignment").update({
      ack_status: kind, ack_at: now.toISOString(),
      expected_arrival: newArrival, absence_reason: newReason,
    }).eq("id", sa.id);

    if (materiallyChanged) {
      try {
        const threadKey = `timesheets:${staff.id}:${period?.period_start ?? sa.service_date}`;
        const label = kind === "confirmed" ? "confirmed their schedule"
          : kind === "late" ? `will be LATE — expected ${newArrival ?? "unknown"}`
          : `CANNOT come in${newReason ? " — " + newReason : ""}`;
        const msg = `${sheet.full_name} ${label} for ${sheet.date_label} at ${sheet.facility_name}.`;
        const { data: th } = await supabase.from("communication_thread").select("id, message_count").eq("department_key", "workforce").eq("department_inbox_id", link.llc_id).eq("normalized_subject", threadKey).maybeSingle();
        if (th?.id) {
          await supabase.from("communication_message").insert({ thread_id: th.id, channel: "email", direction: "inbound", from_email: staff.contact_email ?? "", from_name: sheet.full_name, to_email: sender?.from_address ?? "", subject: `${kind === "absent" ? "Absence" : kind === "late" ? "Running late" : "Schedule confirmed"} — ${sheet.date_label}`, body_text: msg });
          await supabase.from("communication_thread").update({ last_message_at: now.toISOString(), last_message_preview: msg.slice(0, 140), message_count: (th.message_count ?? 0) + 1, status: "open" }).eq("id", th.id);
        }
      } catch (_) {}
    }

    const reply = kind === "confirmed" ? "Thank you for confirming your schedule."
      : kind === "late" ? "Thank you — we've let the team know you'll be late. If your arrival time changes again, just tap “I'll be late” again."
      : "Thank you for letting us know. We've noted that you're not able to work this shift. If that changes, come back to this page and tap “Confirm schedule”.";
    return json({ ok: true, ack: kind, message: reply, notified: materiallyChanged });
  }

  if (action === "submit") {
    if (state === "before_shift_end") return json({ ok: false, error: "too_early", state, message: `You can complete this ${docNounOf(sender ?? {})} after your shift ends at ${sheet.shift_end_label}.` }, 409);
    if (state === "absent") return json({ ok: false, error: "absent", state, message: "You told us you couldn't work this shift. If that changed, tap “Confirm schedule” first." }, 409);
    // "returned" submits too — it is the correction of a rejected timecard.
    const correcting = state === "returned";
    if (state !== "open" && !correcting) return json({ ok: false, error: state, state }, 409);

    const p = body.payload ?? {};
    const sig = String(p.signature_name ?? "").trim();
    if (!p.agreed || sig.length < 3) return json({ ok: false, error: "signature_required" }, 400);
    const b = (Array.isArray(p.breaks) ? p.breaks : sheet.breaks).filter((x: any) => x && x.out && x.in);
    const sleepOk = p.sleep_disclosure_ok !== false;
    if (!sleepOk && !String(p.sleep_disclosure_reason ?? "").trim()) return json({ ok: false, error: "disclosure_required" }, 400);

    const at = now.toISOString();
    const row: Record<string, unknown> = {
      staff_id: link.staff_id, facility_id: link.facility_id, work_date: sa.service_date,
      schedule_assignment_id: sa.id, scheduled_start: sa.shift_start, scheduled_end: sa.shift_end,
      clock_in: p.shift_start ?? sa.shift_start, clock_out: p.shift_end ?? sa.shift_end,
      status: "pending", pay_code: "regular", is_time_off: false, clock_source: "link", entry_source: "caregiver_self",
      signature_name: sig, signed_at: at, certification_version: CERT_VERSION,
      break1_out: b[0]?.out ?? null, break1_in: b[0]?.in ?? null, break2_out: b[1]?.out ?? null, break2_in: b[1]?.in ?? null, break3_out: b[2]?.out ?? null, break3_in: b[2]?.in ?? null,
      extra_breaks: b.length > 3 ? b.slice(3) : null,
      sleep_disclosure_ok: sleepOk, sleep_disclosure_reason: p.sleep_disclosure_reason ?? null, sleep_reported_to: p.sleep_reported_to ?? null,
      caregiver_note: p.caregiver_note ?? null, submit_ip: ip, is_locked: true, locked_at: at,
    };
    // A correction UPDATES the existing row — it never inserts a second one.
    // The database enforces this too (UNIQUE (staff_id, facility_id, work_date)),
    // and every report, the approval queue and the disbursement export all key on
    // that same triple, so one shift stays one row.
    //
    // `.eq("status", "rejected")` makes the write a compare-and-swap: it only
    // lands while the row is still rejected. A double tap, a second tab, or a
    // reviewer approving in between matches zero rows and gets a 409 rather than
    // overwriting a pending/approved timecard. The status flip to 'pending' is
    // also what re-locks the link: the next fetch sees a non-rejected card and
    // returns "submitted" again, so one rejection buys exactly one correction.
    //
    // rejection_note / rejected_by / rejected_at are deliberately NOT in `row`,
    // so the rejection survives on the row as history.
    let c2: { id: string };
    if (correcting) {
      const { data, error } = await supabase.from("timecard")
        .update({ ...row, status: "pending", approved_by: null, approved_at: null })
        .eq("id", card!.id).eq("status", "rejected").select("id").maybeSingle();
      if (error) return json({ ok: false, error: "update_failed", detail: error.message }, 500);
      if (!data) return json({ ok: false, error: "already_submitted", state: "submitted" }, 409);
      c2 = data;
    } else {
      const { data, error } = await supabase.from("timecard").insert(row).select("id").single();
      if (error) return json({ ok: false, error: "insert_failed", detail: error.message }, 500);
      c2 = data;
    }
    await supabase.from("timesheet_link").update({ used_at: at, status: "used" }).eq("id", link.id);
    if (!staff.esign_consent_at) await supabase.from("staff").update({ esign_consent_at: at }).eq("id", staff.id);

    if (RESEND_KEY && staff.contact_email && sender?.from_address) {
      try {
        const base = (sender.portal_base_url ?? "").replace(/\/+$/, "");
        const receiptBreaks = b.map((x: any) => ({ out: hhmm(x.out) ?? "", in: hhmm(x.in) ?? "" }));
        // Subject + body come from the LLC's email_variant / email_copy / doc_noun
        // via the shared renderer — same variant as the caregiver's link email.
        const { subject, html } = renderReceiptEmail({
          sender, first: staff.first_name, facility: fac.display_name, address: fac.address ?? "",
          dateLabel: sheet.date_label, shiftLabel: `${laTime(row.clock_in as string)} – ${laTime(row.clock_out as string)}`,
          signature: sig, signedAt: laStamp(at), breaks: receiptBreaks, note: p.caregiver_note ?? null,
          sleepOk, correctionUrl: `${base}/t/${link.token}`, replyTo: sheet.reply_to,
        });
        const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ from: `${sheet.llc_name} <${sender.from_address}>`, to: [staff.contact_email], reply_to: sheet.reply_to, subject, html }) });
        if (r.ok) {
          const rj = await r.json().catch(() => ({}));
          await supabase.from("timecard").update({ copy_sent_at: at }).eq("id", c2.id);
          const threadKey = `timesheets:${staff.id}:${period?.period_start ?? sa.service_date}`;
          const { data: th } = await supabase.from("communication_thread").select("id, message_count").eq("department_key", "workforce").eq("department_inbox_id", link.llc_id).eq("normalized_subject", threadKey).maybeSingle();
          if (th?.id) {
            await supabase.from("communication_message").insert({ thread_id: th.id, channel: "email", direction: "outbound", from_email: sender.from_address, from_name: sheet.llc_name, to_email: staff.contact_email, subject, body_html: html, body_text: `${subject} — signed ${sig}`, resend_email_id: rj?.id ?? null, attachment_count: 0 });
            await supabase.from("communication_thread").update({ last_message_at: at, last_message_preview: subject, message_count: (th.message_count ?? 0) + 1 }).eq("id", th.id);
          }
        }
      } catch (_) {}
    }

    // A correction always goes back to a reviewer — that is the point of it.
    const edited = correcting || JSON.stringify(b) !== JSON.stringify(sheet.breaks) || (p.shift_start && p.shift_start !== sa.shift_start) || (p.shift_end && p.shift_end !== sa.shift_end) || !sleepOk;
    return json({ ok: true, timecard_id: c2.id, corrected: correcting, needs_approval: edited, llc_name: sheet.llc_name, submitted_at_label: laStamp(at) });
  }

  if (action === "request_link" || action === "request_correction") {
    const isCorr = action === "request_correction";
    if (isCorr && !card) return json({ ok: false, error: "nothing_to_correct" }, 409);
    if (!isCorr && card) return json({ ok: false, error: "already_submitted" }, 409);
    const subject = isCorr ? `Correction requested — ${sheet.full_name} — ${sa.service_date}` : `New link requested — ${sheet.full_name} — ${sa.service_date}`;
    const note = String(body.message ?? "").slice(0, 4000);
    const preview = (note || subject).slice(0, 140);
    const threadKey = `timesheets:${staff.id}:${period?.period_start ?? sa.service_date}`;
    const { data: th } = await supabase.from("communication_thread").select("id, message_count").eq("department_key", "workforce").eq("department_inbox_id", link.llc_id).eq("normalized_subject", threadKey).maybeSingle();
    let tid = th?.id ?? null;
    if (tid) await supabase.from("communication_thread").update({ last_message_at: now.toISOString(), last_message_preview: preview, message_count: (th!.message_count ?? 0) + 1, status: "open" }).eq("id", tid);
    else { const { data: cr } = await supabase.from("communication_thread").insert({ inbox_type: "team", department_key: "workforce", department_inbox_id: link.llc_id, source_channel: "email", subject, normalized_subject: threadKey, status: "open", from_email: staff.contact_email ?? "", contact_email: staff.contact_email ?? "", to_email: sender?.from_address ?? "", facility_id: link.facility_id, last_message_at: now.toISOString(), last_message_preview: preview, message_count: 1 }).select("id").single(); tid = cr?.id ?? null; }
    if (tid) await supabase.from("communication_message").insert({ thread_id: tid, channel: "email", direction: "inbound", from_email: staff.contact_email ?? "", from_name: sheet.full_name, to_email: sender?.from_address ?? "", subject, body_text: `${note}\n\n— ${sheet.facility_name} — ${sheet.date_label} — ${sheet.shift_label}` });
    return json({ ok: true, thread_id: tid, llc_name: sheet.llc_name });
  }

  return json({ ok: false, error: "unknown_action" }, 400);
});
