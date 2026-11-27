import { createClient } from "npm:@supabase/supabase-js@2";
import { renderLinkEmail } from "../_shared/caregiverEmails.ts";
import {
  catchUpFloor,
  decideIssue,
  isLiveLink,
  linkIdentityMismatch,
  MAX_LINKS_PER_SHIFT,
  todayPT,
} from "../_shared/timesheetLinkGuards.ts";
import { canIssueTimesheetLinks } from "../_shared/timesheetLinkAccess.ts";

const LEAD_HOURS = 15;
// The BASELINE grace this function REQUESTS on the insert: how long a link stays
// valid after the shift ends. Caregivers routinely submit their hours after a
// 24-hour live-in shift ends — real submissions have landed 68 minutes and 7 hours
// late, and the old 15-minute window locked 17 people out entirely.
//
// ⚠️ THIS VALUE IS NOT AUTHORITATIVE, AND NEVER SURVIVES THE INSERT UNCHANGED.
// public.enforce_timesheet_link_grace() — a BEFORE INSERT trigger on timesheet_link,
// live in production — OVERWRITES valid_until on every insert. It is the only rule
// that decides when a link dies. Since 2026-08-13 it stores whichever is LATER:
//
//     • shift_end + 24 h  (this constant), or
//     • the lock_at of the OPEN pay period the shift's service_date falls in.
//
// A closed period, a missing period, or a NULL lock_at falls back to shift_end + 24 h
// exactly as before.
//
// WHY THAT MATTERS HERE: it is what makes the back-dated catch-up sweep in PASS 2
// worth running at all. Under the old unconditional shift_end + 24 h rule, a link
// minted today for a shift that ended five days ago was ISSUED ALREADY EXPIRED, so
// sweeping past shifts would only have minted dead links. Now such a link is valid
// until the period locks and the caregiver can actually submit with it.
//
// Do NOT "fix" this constant to match the trigger — there is nothing to match. The
// trigger reads it as the floor and raises it; changing it here would only change
// the floor. valid_until is read back from the stored row wherever the caller needs
// the real answer.
const GRACE_MINUTES_AFTER_SHIFT_END = 24 * 60; // 1440 min = 24 h

// ── CATCH-UP SWEEP SIZING (see PASS 2) ──────────────────────────────────────
// The catch-up floor is the start of the OPEN pay period, so late in a 14-day
// period the sweep can return the whole period — ~537 rows on 2026-08-13, against
// the ~40 the old `now` floor returned. Two things keep that safe:
//
//   • CATCH_UP_LINK_CHUNK — one bulk timesheet_link read per chunk of candidate
//     shifts prunes everything that already holds a live link BEFORE the per-shift
//     loop runs. On 2026-08-13 that is 240 of 242 rows, pruned in 3 queries instead
//     of 240 × 6 sequential round trips. Chunked because PostgREST puts `in.(...)`
//     in the URL and a few hundred UUIDs would overflow it.
//   • CATCH_UP_SEND_CAP — a hard ceiling on catch-up EMAILS per run, so a bad day
//     (a bulk schedule import, a restored backup) can never turn one cron tick into
//     hundreds of sends. At SEND_SPACING_MS pacing the cap costs ~9 s of run time
//     and stays far under Resend's 10 req/s. The cron runs hourly, so a backlog
//     larger than the cap drains over the next few ticks instead of bursting.
const CATCH_UP_SEND_CAP = 25;
const CATCH_UP_LINK_CHUNK = 100;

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

  // Stamped before anything else so the run log records how long the handler
  // actually took, not how long the last query took.
  const runStartedAt = new Date().toISOString();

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
  // The cron token comes from the CRON_TOKEN function secret, never this file
  // (same as task-reminder-sweep). Unset secret = no cron path; signed-in
  // callers are unaffected.
  const CRON_TOKEN = Deno.env.get("CRON_TOKEN") ?? "";
  const isCron = CRON_TOKEN !== "" && opts?.cron_token === CRON_TOKEN;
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

      // ROLE CHECK. Being signed in is not enough: the caller must be able to open the page that holds
      // this button (Scheduling board / Timesheets; Timecard Approval for correction links). Read with
      // the CALLER's own client, so their profile and role rows come through the tables' policies,
      // never the service role. Any lookup error fails closed. See _shared/timesheetLinkAccess.ts.
      let allowed = false;
      try {
        const { data: profile, error: pe } = await userClient.from("user_profile")
          .select("email, role, is_admin, is_active, tab_access").eq("id", user.id).maybeSingle();
        if (!pe && profile?.email) {
          const { data: rows, error: fe } = await userClient.from("functional_assignment")
            .select("assigned_role").eq("user_email", profile.email);
          allowed = !fe && canIssueTimesheetLinks(profile, rows, opts?.reissue_rejected === true);
        }
      } catch { allowed = false; }
      if (!allowed) return json({ ok: false, error: "forbidden" }, 403);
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

  // ── THE DURABLE RUN LOG ─────────────────────────────────────────────────────
  // Everything this function decides has, until now, existed only in the JSON body
  // of its HTTP response. The hourly caller is pg_cron via net.http_post, and
  // pg_net prunes net._http_response on a rolling window — measured at 6 hours on
  // this database. So "why did the 21:00 sweep issue nothing for that shift?" has
  // never had an answer available the next morning.
  //
  // One row per invocation, written immediately before every return that
  // represents a completed run. See the timesheet_link_run migration.
  //
  // TWO RULES, BOTH LOAD-BEARING:
  //   1. The HTTP RESPONSE BODY IS UNCHANGED, byte for byte. The frontend reads
  //      it; this row is written alongside, never instead.
  //   2. Logging can never fail a run. The insert is swallowed whole — a caregiver
  //      losing a link because the log table was missing would be a worse bug than
  //      the one this exists to diagnose.
  const runMode = reissueRejected ? "reissue_rejected"
    : targetedId ? "targeted"
    : (Array.isArray(opts?.only_shift_ids) && opts.only_shift_ids.length > 0) ? "only_shift_ids"
    : "cron";

  const logRun = async (row: Record<string, unknown>) => {
    try {
      await supabase.from("timesheet_link_run").insert({
        started_at: runStartedAt,
        finished_at: new Date().toISOString(),
        mode: runMode,
        ...row,
      });
    } catch (_) { /* never let the log be the reason a run dies */ }
  };

  const RESEND_KEY = Deno.env.get("RESEND_API_KEY");
  const FALLBACK_URL = Deno.env.get("TIMESHEET_PORTAL_URL") ?? "";

  // Send one email through Resend, retrying ONLY on HTTP 429 (rate_limit_exceeded).
  // A 429 means the caller briefly exceeded Resend's 10 req/s cap; the send is
  // still valid, so we wait and retry the identical request. Any other non-2xx
  // returns immediately so the caller reproduces the original revoke behaviour.
  const sendViaResend = async (body: string) => {
    let status = 0, detail = "";
    for (let attempt = 1; attempt <= RESEND_MAX_ATTEMPTS; attempt++) {
      // A THROWN fetch (DNS, socket, TLS) used to escape this helper, the
      // per-shift loop AND the handler, killing the run for every remaining
      // caregiver and leaving the row it had just inserted stuck at 'issued'.
      // It is now an ordinary terminal failure, handled like any other non-2xx.
      let resp: Response;
      try {
        resp = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
          body,
        });
      } catch (e) {
        return { ok: false as const, status: 0, attempts: attempt,
          detail: `fetch_threw: ${String((e as any)?.message ?? e)}` };
      }
      if (resp.ok) return { ok: true as const, resp, attempts: attempt };
      status = resp.status;
      detail = await resp.text().catch(() => "");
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

  // THE UNATTENDED SWEEP — the hourly cron with no named shifts. This is the
  // only caller that can loop, so it is the only caller the ceiling and the
  // failed-send guard fence in (see decideIssue in ../_shared/timesheetLinkGuards.ts).
  // A human naming a shift — targeted { assignment_id } or only_shift_ids — is
  // the recovery path and stays exactly as permissive as it has always been.
  const isAutomatic = isCron && !onlyShifts;

  const now = new Date();
  const nowIso = now.toISOString();
  const target = new Date(now.getTime() + windowHours * 3600_000);
  const lo = new Date(target.getTime() - 30 * 60_000).toISOString();
  const hi = new Date(target.getTime() + 30 * 60_000).toISOString();

  // ── FAILED SENDS MUST BE VISIBLE WITHOUT A SQL PROMPT ───────────────────────
  // Until now a failed send existed only as the word "send_failed" in this
  // function's HTTP response body. The hourly caller is pg_cron via
  // net.http_post, which drops that body into net._http_response — a table
  // pg_net prunes on a rolling window of a few hours. So nothing durable ever
  // recorded that four caregivers got no link on 08/06–08/07; it was found days
  // later by counting rows by hand.
  //
  // These two helpers give a failure a life outside the timesheet_link table:
  // raise on failure, resolve automatically the moment a link for that shift
  // does go out — including via the targeted path, which is how the 08/10
  // recovery actually happened.
  const alertKey = (assignmentId: string) => `link_send_failed:${assignmentId}`;

  const raiseSendFailureAlert = async (a: {
    assignmentId: string; serviceDate: string; worker: string;
    home: string; facilityId: string | null; llcId: string | null;
    to: string; detail: string; attempts: number; rateLimited: boolean;
  }) => {
    const title = `Timesheet link failed to send — ${a.worker}, ${shortDate(a.serviceDate)}`;
    const description =
      `${a.worker} has no timesheet link for their ${shortDate(a.serviceDate)} shift at ${a.home}. ` +
      `The email to ${a.to} failed after ${a.attempts} attempt${a.attempts === 1 ? "" : "s"}` +
      `${a.rateLimited ? " (Resend rate limit)" : ""}: ${a.detail || "no detail returned"}. ` +
      `The hourly run will NOT try again for this shift — re-send it from the scheduling board ` +
      `("Send link now") once the cause is cleared, and this alert closes itself.`;

    try {
      const { data: existing } = await supabase.from("system_alert")
        .select("id").eq("context_key", alertKey(a.assignmentId)).is("resolved_at", null).limit(1);
      // Refresh in place rather than stacking a row per hour — the same mistake
      // in the alert table that this whole change exists to end in the link table.
      if (Array.isArray(existing) && existing.length > 0) {
        await supabase.from("system_alert")
          .update({ title, description, triggered_at: nowIso, severity: "critical" })
          .eq("id", existing[0].id);
        return;
      }
      await supabase.from("system_alert").insert({
        alert_type: "link_send_failed",
        alert_domain: "workforce",
        severity: "critical",
        notify_roles: ["executive_director"],
        context_key: alertKey(a.assignmentId),
        title,
        description,
        action_url: "/timesheets",
        facility_id: a.facilityId,
        llc_id: a.llcId,
        source_entity_type: "schedule_assignment",
        source_entity_id: a.assignmentId,
        triggered_at: nowIso,
        triggered_by_action: "issue_timesheet_links",
        escalation_status: "none",
      });
    } catch (_) { /* an alert must never be the reason a run dies */ }
  };

  const resolveSendFailureAlert = async (assignmentId: string) => {
    try {
      await supabase.from("system_alert").update({
        resolved_at: nowIso,
        resolved_by: "issue-timesheet-links",
        resolved_notes: "A timesheet link for this shift was sent successfully.",
      }).eq("context_key", alertKey(assignmentId)).is("resolved_at", null);
    } catch (_) { /* never block a successful send */ }
  };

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
  if (shiftErr) {
    await logRun({ ok: false, error: shiftErr.message });
    return json({ ok: false, error: shiftErr.message }, 500);
  }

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
    // Logged too: the dispatch queue settles a row off this exact answer, so
    // "the shift is gone" and "nobody is on it" must survive the run.
    await logRun({ ok: true, considered: 0, catch_up_considered: 0, sent: 0, skipped: 1,
      results: [{ shift: targetedId, skipped: reason }] });
    return json({ ok: true, sent: 0, skipped: 1, reason, sent_by: actorEmail ?? "cron",
      considered: 0, catch_up_considered: 0, results: [{ shift: targetedId, skipped: reason }] });
  }

  // ── PASS 2 — catch-up ───────────────────────────────────────────────────────
  // A shift added to the schedule AFTER its ±30-min window already passed is never
  // looked at again by Pass 1, so the caregiver never gets a link and cannot submit.
  // This second, clearly separated pass sweeps shifts the window missed and lets the
  // shared per-shift loop below issue any that still lack a live link, have no
  // timecard, sit in an OPEN pay period and have a staff email. The Pass 1 window
  // bounds are NOT widened; catch-up rows are tagged `reason: "catch_up"` in the
  // results array so they are auditable. Only the windowed (cron) path runs catch-up
  // — explicit only_shift_ids sends are already exhaustive by definition.
  //
  // ── THE FLOOR, AND WHY IT MOVED ─────────────────────────────────────────────
  // This pass used to run `.gte("shift_start", nowIso)` — it swept only shifts
  // starting between NOW and now + windowHours. A shift added late but still in the
  // FUTURE was caught; a shift whose start had ALREADY PASSED was invisible, forever.
  // Those caregivers got no link ever and became permanent phantom "missing
  // timesheets" on /timesheets (live misses in the 08/08–08/21 period, every one
  // found by hand: Hellen Conteh 08/08 added 08/10, John Conteh 08/08 added 08/10,
  // Apimeleki Niumataiwalu 08/08 and 08/09 added 08/11, Rupeni Nakauciri 08/12
  // added 08/13).
  //
  // The floor was `now` for a real reason: enforce_timesheet_link_grace() used to set
  // valid_until to shift_end + 24 h unconditionally, so a link for a shift that ended
  // days ago was issued already dead and sweeping the past would have minted useless
  // rows. That trigger now takes the LATER of shift_end + 24 h and the open period's
  // lock_at (see GRACE_MINUTES_AFTER_SHIFT_END above), so a back-dated link is
  // genuinely usable and the floor can move back.
  //
  // It moves to the START of the OPEN pay period containing today. The arithmetic —
  // including "no open period → stay at `now`" — lives in catchUpFloor() in
  // ../_shared/timesheetLinkGuards.ts so vitest can exercise it without a Deno
  // runtime. The upper bound is unchanged: now + windowHours.
  let catchUpShifts: any[] = [];
  let catchUpCandidates = 0;
  let catchUpPrunedLive = 0;
  let catchUpFloorIso = nowIso;
  let catchUpFloorSource = "now";
  let catchUpPeriod: { period_start: string; period_end: string } | null = null;
  let catchUpPruneFailed: string | null = null;

  if (!onlyShifts) {
    const seen = new Set(windowShifts.map((s: any) => s.id));
    const catchUpHi = target.toISOString(); // now + windowHours — unchanged

    const today = todayPT(now);
    const { data: openPeriod } = await supabase.from("pay_period")
      .select("period_start, period_end, status")
      .lte("period_start", today).gte("period_end", today).maybeSingle();
    const floor = catchUpFloor(openPeriod, nowIso);
    catchUpFloorIso = floor.floorIso;
    catchUpFloorSource = floor.source;
    catchUpPeriod = floor.period;

    let cq = supabase.from("schedule_assignment")
      .select("id, staff_id, facility_id, service_date, shift_start, shift_end")
      .not("staff_id", "is", null)
      .gte("shift_start", catchUpFloorIso).lte("shift_start", catchUpHi);
    // schedule_assignment has no index on shift_start but does have one on
    // service_date (ix_assign_date). When the floor came from a period, bound
    // service_date too: it is index-backed, and it drops the one hour of the prior
    // period the DST-safe floor deliberately overshoots into.
    if (catchUpPeriod) cq = cq.gte("service_date", catchUpPeriod.period_start);
    if (onlyStaff) cq = cq.in("staff_id", onlyStaff);
    const { data: cData, error: cErr } = await cq;
    if (cErr) {
      await logRun({ ok: false, error: cErr.message, considered: windowShifts.length,
        catch_up_floor: catchUpFloorIso, catch_up_floor_source: catchUpFloorSource });
      return json({ ok: false, error: cErr.message }, 500);
    }

    const candidates = (cData ?? []).filter((s: any) => !seen.has(s.id)); // Pass 1 covers these
    catchUpCandidates = candidates.length;

    // ── BULK PRUNE BEFORE THE PER-SHIFT LOOP ──────────────────────────────────
    // The loop's own guards are correct but not cheap: the link check is the LAST
    // of five sequential lookups per shift (facility, llc_sender, staff, timecard,
    // then timesheet_link), so a shift that already has a link still costs six round
    // trips to reject. At the old `now` floor that was ~40 shifts; at the period
    // floor it is up to a full period — 537 shifts on 2026-08-13, of which 240 of
    // the 242 then in range already held a live link. Six round trips each would
    // have been ~3,200 sequential queries in a single cron tick.
    //
    // One bulk read per chunk answers "does this shift already have a live link?"
    // for every candidate at once. Pruned shifts are counted, not enumerated —
    // they are the normal case, not an incident, and 500 skip rows would bury the
    // handful that matter. Everything the prune does NOT remove falls through to
    // the unchanged per-shift loop, so link_ceiling_reached and
    // send_previously_failed still report per shift exactly as before.
    const live = new Set<string>();
    for (let i = 0; i < candidates.length; i += CATCH_UP_LINK_CHUNK) {
      const ids = candidates.slice(i, i + CATCH_UP_LINK_CHUNK).map((s: any) => s.id);
      const { data: rows, error: pErr } = await supabase.from("timesheet_link")
        .select("schedule_assignment_id, status, sent_at").in("schedule_assignment_id", ids);
      // A failed lookup must NEVER be read as "no links exist" — that misreading is
      // what minted 122 duplicate rows in August. If the prune cannot answer, fall
      // back to the OLD floor for this run: keep only candidates starting at or
      // after `now`, which is the exact set the previous code swept, and say so.
      if (pErr) { catchUpPruneFailed = pErr.message; break; }
      for (const r of rows ?? []) {
        if (isLiveLink(r as any)) live.add((r as any).schedule_assignment_id);
      }
    }

    const kept = catchUpPruneFailed
      ? candidates.filter((s: any) => new Date(s.shift_start).getTime() >= now.getTime())
      : candidates.filter((s: any) => !live.has(s.id));
    // Only a SUCCESSFUL prune is reported as a prune. When it failed, the rows that
    // fell away were dropped by the `now` fallback, not because they had a link, and
    // catch_up_prune_failed in the response says so.
    catchUpPrunedLive = catchUpPruneFailed ? 0 : catchUpCandidates - kept.length;
    catchUpShifts = kept.map((s: any) => ({
      ...s,
      _catch_up: true,
      // Back-dated = the shift start has ALREADY passed. These are precisely the
      // rows the old floor could not see, so they are counted separately: a sudden
      // spike means shifts are being added to the board long after the fact.
      _back_dated: new Date(s.shift_start).getTime() < now.getTime(),
    }));
  }

  const catchUpBackDated = catchUpShifts.filter((s: any) => s._back_dated).length;

  const allShifts = [...windowShifts, ...catchUpShifts];

  const results: any[] = [];
  let sent = 0, skipped = 0, ceilingHits = 0, sendFailures = 0;
  let catchUpSent = 0, catchUpBackDatedSent = 0, catchUpCapHits = 0;

  for (const s of allShifts) {
    const isCatchUp = s._catch_up === true;
    const isBackDated = s._back_dated === true;
    const isTargeted = targetedId === s.id;
    const tag = isCatchUp ? { reason: "catch_up", ...(isBackDated ? { back_dated: true } : {}) } : {};
    const skip = (reason: string, extra: Record<string, unknown> = {}) => {
      skipped++; results.push({ shift: s.id, date: s.service_date, skipped: reason, ...tag, ...extra });
    };
    // Counted at every point a catch-up row is treated as delivered, dry run
    // included, so the cap below models the real run.
    const countSend = () => {
      sent++;
      if (isCatchUp) { catchUpSent++; if (isBackDated) catchUpBackDatedSent++; }
    };

    // ONE SHIFT MUST NEVER TAKE DOWN THE RUN. Every await below can throw, and
    // an escaping throw used to abort the loop for every caregiver still queued
    // behind this one. A shift that blows up is now a skip with a reason, and
    // the run carries on.
    try {

    // The per-run catch-up ceiling. Applies ONLY to catch-up rows: Pass 1, the
    // targeted send and only_shift_ids are never throttled. Nothing is lost when
    // it bites — the cron runs hourly and the remaining shifts are swept next tick.
    if (isCatchUp && catchUpSent >= CATCH_UP_SEND_CAP) {
      catchUpCapHits++;
      skip("catch_up_cap_reached", { cap: CATCH_UP_SEND_CAP });
      continue;
    }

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
      // Read EVERY link row for this shift — not a filtered subset. The old
      // check asked only for status IN ('issued','used') and used maybeSingle(),
      // so a shift already carrying sixteen revoked rows answered "no link here"
      // sixteen times in a row. One query now feeds all three guards; see
      // decideIssue in ../_shared/timesheetLinkGuards.ts for what each decides.
      // valid_until is selected because guard 1 reads it on the human path — a
      // lapsed 'issued' row must stop blocking a targeted resend. Nothing sets
      // status to 'expired' (zero such rows exist), so this column is the ONLY
      // record of whether a link still works. The bulk catch-up prune above
      // deliberately does NOT select it: that path serves the automatic sweep,
      // where isLiveLink semantics are unchanged.
      const { data: priorLinks, error: priorErr } = await supabase.from("timesheet_link")
        .select("id, status, sent_at, valid_until").eq("schedule_assignment_id", s.id);
      // A failed lookup must never be read as "no links exist" — that is the
      // exact misreading that produced the run-away. Skip and say so.
      if (priorErr) { skip("link_lookup_failed", { detail: priorErr.message }); continue; }

      // nowIso is threaded in rather than read inside decideIssue so the guard
      // stays pure and testable. It is the SAME nowIso stamped at the top of the
      // run and written to valid_from, so every decision in one run reads one clock.
      const decision = decideIssue(priorLinks, { automatic: isAutomatic, nowIso });
      if (!decision.ok) {
        if (decision.reason === "link_ceiling_reached") ceilingHits++;
        skip(decision.reason, decision.extra);
        continue;
      }
      if (card) { skip("already_submitted"); continue; }
    }

    const base = (sender.portal_base_url || FALLBACK_URL).replace(/\/+$/, "");
    if (!base) { skip("no_portal_url", { llc: fac.llc_id }); continue; }

    const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
    const url = `${base}/t/${token}`;
    // The REQUESTED grace — 24 h after shift end, so late submissions (routinely
    // 1–7 h after a 24-hour live-in shift) still go through. enforce_timesheet_link_grace()
    // overwrites this on insert with the later of this value and the open period's
    // lock_at, so a back-dated catch-up link lands on the period lock rather than in
    // the past. Anywhere the real answer matters it is read back from the row.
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
      countSend();
      results.push({ shift: s.id, date: s.service_date, would_send_to: recipient,
        from: `${sender.display_name} <${sender.from_address}>`, facility: fac.display_name,
        shift_label: shiftLabel, url, valid_until: validUntil, ...tag });
      continue;
    }

    // ── RE-READ THE BOARD IMMEDIATELY BEFORE THE INSERT ───────────────────────
    // `s` came from the ONE bulk SELECT at the top of the run, not from this
    // iteration. Between that read and this INSERT sit six sequential round trips
    // for this shift (facility, llc_sender, staff, timecard, prior links) plus a
    // full Resend round trip and a SEND_SPACING_MS pause for every shift ahead of
    // it in the batch — on a 4 PM staging run, minutes for the later rows.
    // A scheduler swapping the caregiver inside that window would be snapshotted
    // into a brand-new link that was wrong the moment it was written.
    //
    // This is NOT the cause of the 65 mismatched rows found on 2026-09-19 — every
    // one of those was correct at mint time and went stale later (see
    // linkIdentityMismatch in ../_shared/timesheetLinkGuards.ts). It is the one
    // window in which this function could produce one, so it is closed here rather
    // than left to be discovered.
    //
    // The re-read is the SOURCE OF TRUTH for the three identity columns: they are
    // written from `fresh`, never from the stale `s`. If the board moved, nothing
    // is issued — the reassignment trigger has already queued a dispatch for the
    // person now on the shift, and that is the row that should get the link.
    const { data: fresh, error: freshErr } = await supabase.from("schedule_assignment")
      .select("id, staff_id, facility_id").eq("id", s.id).maybeSingle();
    if (freshErr) { skip("assignment_reread_failed", { detail: freshErr.message }); continue; }
    if (!fresh) { skip("assignment_not_found"); continue; }
    const drift = linkIdentityMismatch(
      { staff_id: s.staff_id, facility_id: s.facility_id },
      { staff_id: fresh.staff_id, facility_id: fresh.facility_id },
    );
    if (drift) {
      skip("assignment_reassigned", {
        changed: drift, was_staff: s.staff_id, now_staff: fresh.staff_id,
        was_facility: s.facility_id, now_facility: fresh.facility_id,
      });
      continue;
    }

    const { data: created, error: linkErr } = await supabase.from("timesheet_link").insert({
      token, schedule_assignment_id: fresh.id, staff_id: fresh.staff_id, facility_id: fresh.facility_id,
      llc_id: fac.llc_id, valid_from: nowIso, valid_until: validUntil, status: "issued",
    }).select("id").single();
    if (linkErr) { skip("link_insert_failed", { detail: linkErr.message }); continue; }

    if (reissueRejected) {
      // Hand the token back to the caller (the reject flow) and stop here — no
      // link email, no thread entry. The rejection email does the delivering.
      // `valid_until` is read back from the row so the caller sees what the
      // enforce_timesheet_link_grace trigger actually stored, not what we asked
      // for: the trigger sets the LATER of shift_end + 24h and the open pay
      // period's lock_at. A correction link for a shift inside the open period is
      // therefore usable until the period locks. A shift in a CLOSED or unknown
      // period still falls back to shift_end + 24h and can be issued already
      // expired — which is exactly why the reject flow shows this value.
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
      // On a 429 sendViaResend has already retried up to the limit. Whether it
      // was rate-limit exhaustion, a plain non-429, or a thrown fetch, the row
      // is marked 'revoked' with sent_at left NULL — the shape the whole
      // codebase already reads as "this reached nobody".
      //
      // WHAT CHANGED: that row is now the END of it for the unattended sweep.
      // It used to mean "a later run re-issues", and a later run did — thirty
      // times, silently. The guard in decideIssue now sees this row, and the
      // alert below is what actually gets the shift fixed.
      sendFailures++;
      const { error: markErr } = await supabase.from("timesheet_link")
        .update({ status: "revoked" }).eq("id", created.id);

      const worker = `${staff.first_name ?? ""} ${staff.last_name ?? ""}`.trim() || String(s.staff_id);
      await raiseSendFailureAlert({
        assignmentId: s.id, serviceDate: s.service_date, worker,
        home: fac.display_name, facilityId: fac.id, llcId: fac.llc_id,
        to: recipient, detail: (send.detail ?? "").slice(0, 200),
        attempts: send.attempts ?? 1, rateLimited: send.status === 429,
      });

      skip("send_failed", {
        detail: (send.detail ?? "").slice(0, 200),
        attempts: send.attempts ?? 1,
        alerted: true,
        ...(send.status === 429 ? { rate_limited: true } : {}),
        // If the revoke itself failed the row is stranded at 'issued'. That is
        // safe (a live row blocks re-insert) but the operator must know the row
        // says "issued" for an email that never went.
        ...(markErr ? { mark_failed_error: markErr.message } : {}),
      });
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

    // A link for this shift went out, so any open "link failed to send" alert
    // for it is answered. This fires on EVERY successful path — including the
    // targeted { assignment_id } send, which is how the 08/06–08/07 shifts were
    // actually recovered — so the operator never closes these by hand.
    await resolveSendFailureAlert(s.id);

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

    countSend();
    results.push({ shift: s.id, date: s.service_date, to: recipient, from: sender.from_address, resend_id: rj?.id ?? null, ...tag });

    } catch (err) {
      skip("unexpected_error", { detail: String((err as any)?.message ?? err).slice(0, 200) });
    }
  }

  // A targeted send additionally reports a single top-level `reason` — the one
  // assignment either went out or it didn't, and the prompt shows that word to the
  // scheduler. The cron/only_shift_ids response shape is unchanged (no `reason` key).
  const targetedReason = targetedId
    ? { reason: sent > 0 ? null : (results[0]?.skipped ?? "not_sent") }
    : {};

  // Loud, top-level counters. `ceiling_hits` and `send_failures` are the two
  // numbers that should never be non-zero quietly: the first means a shift is
  // accumulating rows the guards had to stop, the second means a caregiver has
  // no link right now. Both also exist as system_alert rows / per-shift skip
  // reasons, so this summary is a convenience, not the only record.
  const ceilingShifts = results.filter((r) => r.skipped === "link_ceiling_reached")
    .map((r) => ({ shift: r.shift, date: r.date, existing_rows: r.existing_rows }));

  // The durable copy, written before the response goes out. Same numbers, one
  // row per run, kept for 90 days — see the timesheet_link_run migration. The
  // response object below is NOT built from this and is unchanged.
  await logRun({
    ok: true,
    considered: allShifts.length,
    catch_up_considered: catchUpShifts.length,
    catch_up_candidates: catchUpCandidates,
    catch_up_pruned_existing_link: catchUpPrunedLive,
    catch_up_back_dated_considered: catchUpBackDated,
    catch_up_back_dated_sent: catchUpBackDatedSent,
    catch_up_sent: catchUpSent,
    catch_up_cap_reached: catchUpCapHits,
    catch_up_prune_failed: catchUpPruneFailed,
    catch_up_floor: catchUpFloorIso,
    catch_up_floor_source: catchUpFloorSource,
    sent, skipped, send_failures: sendFailures, ceiling_hits: ceilingHits,
    results,
  });

  return json({ ok: true, dry_run: dryRun, sent_by: actorEmail ?? "cron",
    considered: allShifts.length, catch_up_considered: catchUpShifts.length, sent, skipped,
    send_failures: sendFailures, ceiling_hits: ceilingHits, link_ceiling: MAX_LINKS_PER_SHIFT,
    ...(ceilingShifts.length ? { ceiling_shifts: ceilingShifts } : {}),
    // ── CATCH-UP VISIBILITY ───────────────────────────────────────────────────
    // catch_up_back_dated_sent is the number that should be watched: a link went to
    // a caregiver whose shift had ALREADY STARTED. A handful is the backlog this
    // change exists to clear. A sudden spike means shifts are landing on the board
    // long after the fact, or a period was re-opened — and that is a scheduling
    // problem, not a mail problem. catch_up_candidates vs catch_up_considered shows
    // how much of the period the floor swept and how much the bulk prune removed.
    catch_up_floor: catchUpFloorIso,
    catch_up_floor_source: catchUpFloorSource,
    catch_up_period: catchUpPeriod,
    catch_up_candidates: catchUpCandidates,
    catch_up_pruned_existing_link: catchUpPrunedLive,
    catch_up_back_dated_considered: catchUpBackDated,
    catch_up_back_dated_sent: catchUpBackDatedSent,
    catch_up_sent: catchUpSent,
    catch_up_cap: CATCH_UP_SEND_CAP,
    ...(catchUpCapHits ? { catch_up_cap_reached: catchUpCapHits } : {}),
    ...(catchUpPruneFailed ? { catch_up_prune_failed: catchUpPruneFailed } : {}),
    results, ...targetedReason });
});