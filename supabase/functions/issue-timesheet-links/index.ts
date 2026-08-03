import { createClient } from "npm:@supabase/supabase-js@2";
import { renderLinkEmail } from "../_shared/caregiverEmails.ts";

const CRON_TOKEN = "tsk_9f3c1a7e42b84d6ea05c8bd371fe2946";
const LEAD_HOURS = 15;
// How long a timesheet link stays valid AFTER the shift ends. Caregivers routinely
// submit their hours after a 24-hour live-in shift ends — real submissions have
// landed 68 minutes and 7 hours late, and the old 15-minute window locked 17 people
// out entirely. 24 hours covers a full extra day of late submission.
// MUST agree with public.enforce_timesheet_link_grace() — a BEFORE INSERT trigger on
// timesheet_link, already live in production, which is the AUTHORITATIVE grace rule.
// If either the trigger's grace or this constant changes, the other must change too.
const GRACE_MINUTES_AFTER_SHIFT_END = 24 * 60; // 1440 min = 24 h

// Resend caps at 10 requests/second and returns HTTP 429 ("rate_limit_exceeded")
// when a burst exceeds it. On a 429 we retry the SAME send — never revoke, never
// mark send_failed — up to RESEND_MAX_ATTEMPTS with growing backoff; only the
// final failed attempt revokes and records the skip. SEND_SPACING_MS paces
// sequential sends so a large batch stays under the cap in the first place.
// Every NON-429 failure keeps its original behaviour (revoke + send_failed)
// exactly. The token format, valid_until, and the idempotency check are untouched.
const RESEND_MAX_ATTEMPTS = 3;
const RESEND_BACKOFF_MS = [1000, 2000]; // waited after the 1st and 2nd failed 429 attempt
const SEND_SPACING_MS = 120; // ~8.3 req/s ceiling — comfortably under Resend's 10/s

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
const laDate = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "long", month: "long", day: "numeric" }).format(new Date(iso));
const laTime = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso));
const shortDate = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric" }).format(new Date(`${d}T12:00:00Z`));

// All caregiver-facing email markup and copy now live in the shared,
// data-driven renderer (see ../_shared/caregiverEmails.ts). This function
// only assembles the structured facts and hands them off.
//
// THE UNAVAILABILITY LINE lives there too, in renderLinkEmail — styled per
// variant so it reads as part of each of the twelve layouts rather than a block
// bolted on the end. It is on the DAILY LINK EMAIL deliberately: that is the one
// surface caregivers open every day, and its absence is why the portal's
// unavailability actions have never been used once. It deep-links to the SAME
// /t/{token} page this email already points at (?a=unavailable), so no new
// token, route or link lifetime is involved.
//
// ⚠️ STILL REQUIRED OUTSIDE THIS REPO: the twelve portal sites must handle
// ?a=unavailable and call the timesheet-portal actions `list_unavailability` /
// `submit_unavailability`. Until they do, this line points at a page that does
// not yet render the form.

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  let opts: any = {};
  try { opts = await req.json(); } catch { /* cron sends no body */ }

  // Three ways in:
  //   1. cron_token  — the scheduled hourly run (server to server).
  //   2. a signed-in CRM user — used by the "send the link now" prompt when a shift is
  //      added inside the 15-hour window. Restricted to explicitly named shifts so a browser
  //      can never trigger a mass send. See TARGETED SEND below.
  //   3. a signed-in CRM user re-issuing a correction link for an ALREADY-REJECTED
  //      timecard. Different guards from 2, and it sends no email — see REJECTION
  //      RE-ISSUE MODE below.
  const isCron = opts?.cron_token === CRON_TOKEN;
  let actorEmail: string | null = null;

  // TARGETED SEND (one assignment, named by id). This is what the scheduling board's
  // "Send <doc noun> link now?" prompt calls when a caregiver is added to the board
  // after the ~16:00 staging run has already passed for their shift — without it they
  // get no link, no portal page and no signed timecard, silently. It deliberately
  // reuses the SAME per-shift loop below (same idempotency check, same timesheet_link
  // insert, same shared renderer, same llc_sender email_copy / doc_noun) rather than
  // duplicating any of it; the only added rule is the pay-period gate (see isTargeted
  // at the top of the loop). The cron path never sets this and is unaffected.
  const targetedId: string | null =
    typeof opts?.assignment_id === "string" && opts.assignment_id.trim() ? opts.assignment_id.trim() : null;

  if (!isCron) {
    const authHeader = req.headers.get("Authorization") ?? "";
    if (!authHeader.startsWith("Bearer ")) return json({ ok: false, error: "unauthorized" }, 401);
    try {
      const userClient = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_ANON_KEY")!,
        { global: { headers: { Authorization: authHeader } } },
      );
      const { data: { user } } = await userClient.auth.getUser();
      if (!user) return json({ ok: false, error: "unauthorized" }, 401);
      actorEmail = user.email ?? null;
    } catch {
      return json({ ok: false, error: "unauthorized" }, 401);
    }
    // A signed-in user may only send for shifts they name explicitly — either ONE
    // `assignment_id` (the board prompt) or an explicit `only_shift_ids` list (the
    // original path, unchanged). Neither can ever trigger a mass send.
    if (!targetedId) {
      if (!Array.isArray(opts?.only_shift_ids) || opts.only_shift_ids.length === 0)
        return json({ ok: false, error: "only_shift_ids_required" }, 400);
      if (opts.only_shift_ids.length > 10)
        return json({ ok: false, error: "too_many_shifts" }, 400);
    }
    if (opts?.override_to) return json({ ok: false, error: "override_not_permitted" }, 403);
  }

  // ── REJECTION RE-ISSUE MODE ────────────────────────────────────────────────
  // A rejected caregiver is told to "correct and resubmit", and the rejection
  // email carries the link. By definition BOTH of the normal idempotency guards
  // are true for that shift — a link already exists (link_exists) and a timecard
  // already exists (already_submitted) — so the ordinary path skips it and the
  // caregiver gets nothing. This flag relaxes exactly those two guards and
  // nothing else.
  //
  // It is narrow on purpose:
  //   • only_shift_ids is still required (enforced above for user calls), so it
  //     is never a mass send;
  //   • the timecard for the shift must ACTUALLY be status='rejected' — verified
  //     server-side below, so a browser cannot mint a link for any other shift;
  //   • no email is sent — the rejection email is the delivery vehicle, and a
  //     second "your timesheet is ready" note would contradict it. The token is
  //     returned to the caller instead;
  //   • token generation and valid_until are untouched: the same crypto token
  //     and the same enforce_timesheet_link_grace trigger apply.
  const reissueRejected = opts?.reissue_rejected === true;
  if (reissueRejected && (!Array.isArray(opts?.only_shift_ids) || opts.only_shift_ids.length === 0))
    return json({ ok: false, error: "only_shift_ids_required" }, 400);

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const RESEND_KEY = Deno.env.get("RESEND_API_KEY");
  const FALLBACK_URL = Deno.env.get("TIMESHEET_PORTAL_URL") ?? "";

  // Send one email through Resend, retrying ONLY on HTTP 429 (rate_limit_exceeded).
  // A 429 means the caller briefly exceeded Resend's 10 req/s cap; the send is
  // still valid, so we wait and retry the identical request. Any other non-2xx
  // returns immediately so the caller reproduces the original revoke behaviour.
  const sendViaResend = async (body: string) => {
    let status = 0, detail = "";
    for (let attempt = 1; attempt <= RESEND_MAX_ATTEMPTS; attempt++) {
      const resp = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
        body,
      });
      if (resp.ok) return { ok: true as const, resp, attempts: attempt };
      status = resp.status;
      detail = await resp.text();
      if (status !== 429) return { ok: false as const, status, detail, attempts: attempt };
      if (attempt < RESEND_MAX_ATTEMPTS) await sleep(RESEND_BACKOFF_MS[attempt - 1]);
    }
    return { ok: false as const, status, detail, attempts: RESEND_MAX_ATTEMPTS };
  };

  const dryRun = opts?.dry_run === true;
  const onlyStaff: string[] | null = Array.isArray(opts?.only_staff_ids) ? opts.only_staff_ids : null;
  // A targeted send resolves through the SAME explicit-ids path as only_shift_ids,
  // so Pass 1 below fetches exactly that one assignment and Pass 2 (catch-up) is
  // skipped — a named send is already exhaustive by definition.
  const onlyShifts: string[] | null = targetedId
    ? [targetedId]
    : (Array.isArray(opts?.only_shift_ids) ? opts.only_shift_ids : null);
  const overrideTo: string | null = isCron && typeof opts?.override_to === "string" ? opts.override_to : null;
  const windowHours = Number(opts?.lead_hours ?? LEAD_HOURS);

  const now = new Date();
  const nowIso = now.toISOString();
  const target = new Date(now.getTime() + windowHours * 3600_000);
  const lo = new Date(target.getTime() - 30 * 60_000).toISOString();
  const hi = new Date(target.getTime() + 30 * 60_000).toISOString();

  // ── PASS 1 — the normal ±30-min window (UNCHANGED) ──────────────────────────
  // Shifts whose start is ~`windowHours` out. This path is untouched: same query,
  // same lo/hi bounds. Explicit only_shift_ids sends resolve here too.
  let q = supabase.from("schedule_assignment")
    .select("id, staff_id, facility_id, service_date, shift_start, shift_end")
    .not("staff_id", "is", null);
  if (onlyShifts) q = q.in("id", onlyShifts);
  else q = q.gte("shift_start", lo).lte("shift_start", hi);
  if (onlyStaff) q = q.in("staff_id", onlyStaff);
  const { data: shifts, error: shiftErr } = await q;
  if (shiftErr) return json({ ok: false, error: shiftErr.message }, 500);

  const windowShifts = (shifts ?? []).map((s: any) => ({ ...s, _catch_up: false }));

  // A targeted send names ONE assignment, so "nothing came back" is a real answer the
  // scheduler needs worded precisely: the row may not exist at all, or it may exist but
  // hold no caregiver (an unlinked spreadsheet name has nobody to email). The Pass 1
  // query filters out null staff_id, so both land here — one extra lookup tells them
  // apart instead of reporting a vague miss.
  if (targetedId && windowShifts.length === 0) {
    const { data: bare } = await supabase.from("schedule_assignment")
      .select("id, staff_id").eq("id", targetedId).maybeSingle();
    const reason = !bare ? "assignment_not_found" : "no_caregiver_linked";
    return json({ ok: true, sent: 0, skipped: 1, reason, sent_by: actorEmail ?? "cron",
      considered: 0, catch_up_considered: 0, results: [{ shift: targetedId, skipped: reason }] });
  }

  // ── PASS 2 — catch-up (NEW) ─────────────────────────────────────────────────
  // A shift added to the schedule AFTER its ±30-min window already passed is never
  // looked at again by Pass 1, so the caregiver never gets a link and cannot submit
  // (live misses: Jone Tunidau Jul 28/29, Misivono Qadroka Jul 29, Filipe Naikaso
  // Jul 25). This second, clearly separated pass sweeps every shift starting within
  // the next `windowHours` hours and lets the shared per-shift loop below re-issue
  // any that still lack an issued/used link, have no timecard, sit in an OPEN pay
  // period and have a staff email. The main window bounds are NOT widened; catch-up
  // rows are tagged `reason: "catch_up"` in the results array so they are auditable.
  // Only the windowed (cron) path runs catch-up — explicit only_shift_ids sends are
  // already exhaustive by definition.
  let catchUpShifts: any[] = [];
  if (!onlyShifts) {
    const seen = new Set(windowShifts.map((s: any) => s.id));
    const catchUpHi = target.toISOString(); // now + windowHours — "the next 15 hours"
    let cq = supabase.from("schedule_assignment")
      .select("id, staff_id, facility_id, service_date, shift_start, shift_end")
      .not("staff_id", "is", null)
      .gte("shift_start", nowIso).lte("shift_start", catchUpHi);
    if (onlyStaff) cq = cq.in("staff_id", onlyStaff);
    const { data: cData, error: cErr } = await cq;
    if (cErr) return json({ ok: false, error: cErr.message }, 500);
    catchUpShifts = (cData ?? [])
      .filter((s: any) => !seen.has(s.id)) // Pass 1 already covers these
      .map((s: any) => ({ ...s, _catch_up: true }));
  }

  const allShifts = [...windowShifts, ...catchUpShifts];

  const results: any[] = [];
  let sent = 0, skipped = 0;

  for (const s of allShifts) {
    const isCatchUp = s._catch_up === true;
    const isTargeted = targetedId === s.id;
    const tag = isCatchUp ? { reason: "catch_up" } : {};
    const skip = (reason: string, extra: Record<string, unknown> = {}) => {
      skipped++; results.push({ shift: s.id, date: s.service_date, skipped: reason, ...tag, ...extra });
    };

    // Catch-up and targeted sends only issue inside an OPEN pay period — a
    // locked/finalized period must never be re-opened by a late link. The windowed
    // cron path and the original only_shift_ids path keep their original behaviour
    // (no pay-period gate) so those are byte-for-byte unchanged.
    if (isCatchUp || isTargeted) {
      const { data: pp } = await supabase.from("pay_period")
        .select("status").lte("period_start", s.service_date).gte("period_end", s.service_date).maybeSingle();
      if (pp && (pp.status ?? "open") !== "open") { skip("period_closed"); continue; }
    }

    const { data: fac } = await supabase.from("facility")
      .select("id, display_name, address, llc_id, facility_type, status").eq("id", s.facility_id).maybeSingle();
    if (!fac || fac.status !== "active" || fac.facility_type !== "main") { skip("not_a_care_home"); continue; }

    const { data: sender } = await supabase.from("llc_sender")
      .select("llc_id, display_name, from_address, reply_to, domain_verified, is_active, portal_base_url, brand_color, brand_button, brand_font, doc_noun, email_variant, email_copy")
      .eq("llc_id", fac.llc_id).maybeSingle();
    if (!sender || !sender.is_active) { skip("no_sender", { llc: fac.llc_id }); continue; }
    if (!sender.domain_verified) { skip("domain_not_verified", { llc: fac.llc_id }); continue; }

    const { data: staff } = await supabase.from("staff")
      .select("id, first_name, last_name, contact_email, email_bounced_at, email_bounce_reason")
      .eq("id", s.staff_id).maybeSingle();
    const recipient = overrideTo ?? staff?.contact_email;
    if (!staff || !recipient) { skip("no_email", { staff: s.staff_id }); continue; }

    // ── KNOWN-BOUNCING ADDRESS ────────────────────────────────────────────────
    // staff.email_bounced_at is set by the resend-inbound webhook on a hard
    // bounce or a spam complaint (see the record_email_delivery_event RPC). Mail
    // is demonstrably not reaching this person, so sending again would burn a
    // send, stamp a sent_at that means nothing, and — worst of all — mint a
    // timesheet_link that makes the board read "they have a link and aren't using
    // it". That is the exact failure this whole change exists to end.
    //
    // We skip BEFORE inserting the link, mirroring how `no_email` behaves: no
    // link row, no email, an auditable skip reason in the results array. The
    // shift does NOT vanish — the scheduling board treats a bouncing address the
    // same as no email at all, so it surfaces under NO EMAIL until the address is
    // fixed. Editing contact_email clears the flag (DB trigger) and the next run
    // sends normally.
    //
    // A cron override_to send is exempt: it is a test redirect to a different
    // mailbox, so the caregiver's own address is irrelevant to whether it lands.
    if (!overrideTo && staff.email_bounced_at) {
      skip("email_bouncing", {
        staff: s.staff_id,
        to: staff.contact_email,
        reason: staff.email_bounce_reason ?? "hard_bounce",
        bouncing_since: staff.email_bounced_at,
      });
      continue;
    }

    const { data: card } = await supabase.from("timecard")
      .select("id, status").eq("staff_id", s.staff_id).eq("facility_id", s.facility_id).eq("work_date", s.service_date).maybeSingle();

    if (reissueRejected) {
      // The ONLY thing this mode may act on: a timecard that is genuinely
      // rejected. Verified here, server-side, against the caller's claim.
      if (!card) { skip("nothing_to_correct"); continue; }
      if (card.status !== "rejected") { skip("not_rejected", { status: card.status }); continue; }
      // link_exists / already_submitted are deliberately NOT applied — both are
      // true by definition after a rejection.
    } else {
      const { data: already } = await supabase.from("timesheet_link")
        .select("id").eq("schedule_assignment_id", s.id).in("status", ["issued", "used"]).maybeSingle();
      if (already) { skip("link_exists"); continue; }
      if (card) { skip("already_submitted"); continue; }
    }

    const base = (sender.portal_base_url || FALLBACK_URL).replace(/\/+$/, "");
    if (!base) { skip("no_portal_url", { llc: fac.llc_id }); continue; }

    const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
    const url = `${base}/t/${token}`;
    // Valid until 24 h after shift end so late submissions (routinely 1–7 h after a
    // 24-hour live-in shift) still go through; must match enforce_timesheet_link_grace().
    const validUntil = new Date(new Date(s.shift_end).getTime() + GRACE_MINUTES_AFTER_SHIFT_END * 60_000).toISOString();

    const dateLabel = laDate(s.shift_start);
    const shiftLabel = `${laTime(s.shift_start)} \u2013 ${laTime(s.shift_end)}`;
    const replyTo = sender.reply_to || sender.from_address;
    // Subject + body come entirely from the LLC's email_variant / email_copy /
    // doc_noun via the shared data-driven renderer.
    const { subject, html } = renderLinkEmail({
      sender, first: staff.first_name, facility: fac.display_name,
      address: fac.address ?? "", dateLabel, shiftLabel, url, replyTo,
    });

    if (dryRun) {
      sent++;
      results.push({ shift: s.id, date: s.service_date, would_send_to: recipient,
        from: `${sender.display_name} <${sender.from_address}>`, facility: fac.display_name,
        shift_label: shiftLabel, url, valid_until: validUntil, ...tag });
      continue;
    }

    const { data: created, error: linkErr } = await supabase.from("timesheet_link").insert({
      token, schedule_assignment_id: s.id, staff_id: s.staff_id, facility_id: s.facility_id,
      llc_id: fac.llc_id, valid_from: nowIso, valid_until: validUntil, status: "issued",
    }).select("id").single();
    if (linkErr) { skip("link_insert_failed", { detail: linkErr.message }); continue; }

    if (reissueRejected) {
      // Hand the token back to the caller (the reject flow) and stop here — no
      // link email, no thread entry. The rejection email does the delivering.
      // `valid_until` is read back from the row so the caller sees what the
      // enforce_timesheet_link_grace trigger actually stored, not what we asked
      // for: the trigger unconditionally sets shift_end + 24h, so a link minted
      // for a shift that ended more than 24h ago is issued ALREADY EXPIRED.
      const { data: stored } = await supabase.from("timesheet_link")
        .select("valid_until").eq("id", created.id).maybeSingle();
      sent++;
      results.push({ shift: s.id, date: s.service_date, token, url,
        valid_until: stored?.valid_until ?? validUntil, reissued: true, ...tag });
      continue;
    }

    if (!RESEND_KEY) { skip("no_resend_key"); continue; }

    // Pace sequential sends so a large batch cannot exceed Resend's 10 req/s cap.
    await sleep(SEND_SPACING_MS);

    const emailBody = JSON.stringify({
      from: `${sender.display_name} <${sender.from_address}>`,
      to: [recipient], reply_to: sender.reply_to || sender.from_address,
      subject, html,
    });
    const send = await sendViaResend(emailBody);

    if (!send.ok) {
      // On a 429 sendViaResend has already retried up to the limit. Whether it was
      // a rate-limit exhaustion or a plain non-429 failure, the terminal outcome is
      // the SAME as before: revoke the just-issued link and record send_failed so a
      // later run re-issues. (429 exhaustion additionally flags rate_limited.)
      await supabase.from("timesheet_link").update({ status: "revoked" }).eq("id", created.id);
      skip("send_failed", { detail: (send.detail ?? "").slice(0, 200), ...(send.status === 429 ? { rate_limited: true } : {}) });
      continue;
    }
    const r = send.resp;
    const rj = await r.json().catch(() => ({}));
    // resend_email_id is the join key a later bounce event uses to name the exact
    // shift whose link never arrived. Until now the id was only ever written to
    // communication_message inside the try/catch below — which is best-effort and
    // can be skipped entirely — so a bounce could not be traced back to a shift.
    await supabase.from("timesheet_link")
      .update({ sent_at: nowIso, resend_email_id: rj?.id ?? null }).eq("id", created.id);

    try {
      const { data: period } = await supabase.from("pay_period")
        .select("period_start, period_end")
        .lte("period_start", s.service_date).gte("period_end", s.service_date).maybeSingle();
      const pStart = period?.period_start ?? s.service_date;
      const pEnd = period?.period_end ?? s.service_date;
      const threadKey = `timesheets:${staff.id}:${pStart}`;
      const threadSubject = `Timesheets \u2014 ${shortDate(pStart)} \u2013 ${shortDate(pEnd)}`;
      const preview = `Timesheet sent for ${laDate(s.shift_start)}${actorEmail ? " (sent manually)" : ""}`;

      const { data: existing } = await supabase.from("communication_thread")
        .select("id, message_count")
        .eq("department_key", "workforce").eq("department_inbox_id", fac.llc_id)
        .eq("normalized_subject", threadKey).maybeSingle();

      let threadId = existing?.id ?? null;
      if (threadId) {
        await supabase.from("communication_thread").update({
          last_message_at: nowIso, last_message_preview: preview,
          message_count: (existing!.message_count ?? 0) + 1,
        }).eq("id", threadId);
      } else {
        const { data: t } = await supabase.from("communication_thread").insert({
          inbox_type: "team", department_key: "workforce", department_inbox_id: fac.llc_id,
          source_channel: "email", subject: threadSubject, normalized_subject: threadKey,
          status: "open", from_email: recipient, contact_email: recipient,
          to_email: sender.from_address, facility_id: fac.id,
          last_message_at: nowIso, last_message_preview: preview, message_count: 1,
        }).select("id").single();
        threadId = t?.id ?? null;
      }

      if (threadId) {
        await supabase.from("communication_message").insert({
          thread_id: threadId, channel: "email", direction: "outbound",
          from_email: sender.from_address, from_name: sender.display_name,
          to_email: recipient, subject, body_html: html,
          body_text: `${preview} \u2014 ${fac.display_name} \u2014 ${shiftLabel}`,
          resend_email_id: rj?.id ?? null, attachment_count: 0,
        });
      }
    } catch (_) { /* logging must never block the send */ }

    sent++;
    results.push({ shift: s.id, date: s.service_date, to: recipient, from: sender.from_address, resend_id: rj?.id ?? null, ...tag });
  }

  // A targeted send additionally reports a single top-level `reason` — the one
  // assignment either went out or it didn't, and the prompt shows that word to the
  // scheduler. The cron/only_shift_ids response shape is unchanged (no `reason` key).
  const targetedReason = targetedId
    ? { reason: sent > 0 ? null : (results[0]?.skipped ?? "not_sent") }
    : {};

  return json({ ok: true, dry_run: dryRun, sent_by: actorEmail ?? "cron",
    considered: allShifts.length, catch_up_considered: catchUpShifts.length, sent, skipped, results,
    ...targetedReason });
});