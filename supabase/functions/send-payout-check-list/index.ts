// "Checks to cut" — the day-before-payout live-check prep list for Accounting.
//
// WHAT IT DOES
// For a pay period it reads public.payout_check_list (which reads
// get_period_payout_preview — the one source of who is owed), formats a clean
// CSV of the live checks to cut, emails it to the accounting seat, and creates a
// task so the work is visible in the app, not only in the inbox. It READS and
// FORMATS; it never computes or records a payout.
//
// TWO WAYS IN
//   • SCHEDULED  — pg_cron 'payout-check-list-daily' (18:00 and 19:00 UTC) posts
//     { mode:'scheduled', cron_token }. At 11 AM Pacific only, the function finds
//     every pay_period whose send day is today (the Wednesday of payout week,
//     sendDateFor in _shared/payoutCheckListRules.ts) and sends each one's list
//     to the accounting seat. Idempotent: the
//     dispatch log's partial unique index means a period's scheduled send fires
//     at most once, so the daily job is safe to run every day.
//   • MANUAL     — the payroll-gated "Send now" button posts
//     { mode:'manual', period_start, period_end, recipient, force_real?, dry_run? }
//     with the operator's JWT. Works for ANY period, including one whose
//     scheduled time is already past (tomorrow's live test). recipient:'self'
//     sends to the operator's own inbox for a safe test; 'accounting' sends to
//     the seat.
//
// AUTH
//   • a valid cron_token authorises the scheduled path;
//   • otherwise the caller's JWT must resolve to a user for whom
//     can_run_payout() is true (app_manager / executive_director / office_manager),
//     and the list is read with the caller's token (see asCaller below).
//   verify_jwt is ON in supabase/config.toml (declared 2026-12-30): the button
//   sends the user's session. The scheduled path is refused for now.
//
// EMAIL — Resend directly with the CSV attached, mirroring send-invoices,
// INCLUDING its sandbox guard: while app_config.email_sandbox is not 'off', a
// send to the accounting seat is redirected to the sandbox inboxes and the
// subject is tagged [SANDBOX], unless the operator passes force_real. A
// recipient:'self' send always goes to the operator (their own inbox is safe).
//
// NOTHING TO SEND — a period with no live checks sends no email, writes no task,
// logs nothing (per spec: send nothing rather than an empty file).

import { createClient } from "npm:@supabase/supabase-js@2";
import { addDaysISO, checkNote, laDate, laHour, sendDateFor, SEND_HOUR_PT } from "../_shared/payoutCheckListRules.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const FROM_ADDRESS = "billing@sacseniorcarecrm.com";
const FROM_NAME = "Sacramento Senior Care — Payroll";
const REPLY_TO = "support@inbox.sacseniorcarecrm.com";
// The sandbox catch inboxes, identical to send-invoices, so a redirected send
// lands where every other sandboxed email does.
const SANDBOX_INBOX = ["ninaj1984@gmail.com", "reputationanalysts@gmail.com"];

// Friendly date for humans, e.g. "Fri, Sep 11, 2026". Noon-PT anchor so the
// wall-calendar day never slips across the date line.
function humanDate(iso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", year: "numeric",
  }).format(new Date(`${iso}T12:00:00-07:00`));
}

const esc = (s: unknown) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// One CSV cell. Quote only when the value contains a comma, quote, or newline —
// so numeric columns stay bare ("imports anywhere"), text is quoted only when
// it must be.
function csvCell(v: unknown): string {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function csvRow(cells: unknown[]): string {
  return cells.map(csvCell).join(",");
}

type ListRow = {
  category: string; seq: number; paying_llc: string; llc_label: string; worker: string;
  gross: number; deduction: number; adjustments: number; net_check: number; memo: string;
  checks_for_worker: number; check_index: number; multi: boolean; other_llcs: string | null;
  note: string | null;
};

// OWNER RULE (2026-12-30): the accountant does not see pay. The list shows WHO,
// the CHECK AMOUNT and WHICH LLC writes the check, nothing else: no rate, no
// days, no gross, no deduction, no adjustment detail. checkNote() keeps only
// the paperclip line from the database's note. Pinned by
// src/lib/__tests__/payoutCheckListNoPay.test.js.
const CSV_HEADER = [
  "#", "Write check from (LLC)", "Name", "Check Amount",
  "Pay Period Start", "Pay Period End", "Memo", "Check #", "Date Issued", "Notes",
];

function buildCsv(
  rows: ListRow[], periodStart: string, periodEnd: string, payDate: string, holiday: string | null,
): string {
  const checks = rows.filter((r) => r.category === "check");
  const unset = rows.filter((r) => r.category === "method_unset");
  const lines: string[] = [];

  // A holiday-collision warning leads the file so it cannot be missed. Only
  // present on the rare colliding payout, so the normal file stays header-first.
  if (holiday) {
    lines.push(csvRow([
      `WARNING: payout date ${payDate} is a US federal banking holiday (${holiday}). ` +
      `Live checks cannot be cashed and ACH will not settle. Confirm the date with the owner before preparing checks.`,
    ]));
    lines.push("");
  }

  lines.push(csvRow(CSV_HEADER));
  checks.forEach((r, i) => {
    lines.push(csvRow([
      i + 1, r.llc_label, r.worker, Number(r.net_check).toFixed(2),
      periodStart, periodEnd, r.memo, "", "", checkNote(r),
    ]));
  });

  // The tail section — owed, no payment method set. A blank line, a heading, then
  // name/LLC/amount only. Explicitly NOT checks to cut.
  if (unset.length) {
    lines.push("");
    lines.push(csvRow(["PAYMENT METHOD NOT SET — DO NOT WRITE CHECKS FOR THESE. Confirm with Leadership first."]));
    lines.push(csvRow(CSV_HEADER));
    unset.forEach((r, i) => {
      lines.push(csvRow([
        i + 1, r.llc_label, r.worker, Number(r.net_check).toFixed(2),
        periodStart, periodEnd, "", "", "", "Payment method not set",
      ]));
    });
  }
  return lines.join("\r\n");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  let body: any = {};
  try { body = await req.json(); } catch { /* bare call */ }

  const SUPA_URL = Deno.env.get("SUPABASE_URL")!;
  const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const RESEND = Deno.env.get("RESEND_API_KEY") ?? Deno.env.get("RESEND");
  const supa = createClient(SUPA_URL, SVC, { auth: { persistSession: false } });

  const mode = body?.mode === "scheduled" ? "scheduled" : "manual";
  const dryRun = body?.dry_run === true;

  // ── AUTH ───────────────────────────────────────────────────────────────────
  const CRON_TOKEN = Deno.env.get("CRON_TOKEN") ?? Deno.env.get("TIMESHEET_CRON_TOKEN") ?? "";
  const cronAuthed = typeof body?.cron_token === "string" && CRON_TOKEN && body.cron_token === CRON_TOKEN;

  let actorId: string | null = null;
  let actorEmail: string | null = null;
  // The list is read AS THE CALLER. payout_check_list reads
  // get_period_payout_preview, which returns zero rows unless can_run_payout()
  // is true for auth.uid(); the service client has no auth.uid(), so reading the
  // list with it always came back empty ("no live checks") even when checks
  // were owed. (Found 2026-12-30.)
  let asCaller: any = null;
  if (!cronAuthed) {
    // Manual path: require a payroll-role user (the can_run_payout set).
    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    if (!jwt || jwt === SVC) return json({ ok: false, error: "unauthorized" }, 401);
    let user: any = null;
    try { const { data } = await supa.auth.getUser(jwt); user = data?.user ?? null; } catch { /* fallthrough */ }
    if (!user?.email) return json({ ok: false, error: "unauthorized" }, 401);
    asCaller = createClient(SUPA_URL, Deno.env.get("SUPABASE_ANON_KEY")!, {
      auth: { persistSession: false },
      global: { headers: { Authorization: `Bearer ${jwt}` } },
    });
    // Same rule the database uses for the payout preview (primary or additional role).
    const { data: allowed, error: gateErr } = await asCaller.rpc("can_run_payout");
    if (gateErr || allowed !== true) return json({ ok: false, error: "forbidden: payroll access required" }, 403);
    actorId = user.id;
    actorEmail = user.email;
    if (mode === "scheduled") return json({ ok: false, error: "scheduled mode requires the cron token" }, 401);
  } else if (mode !== "scheduled") {
    // The cron token only runs the schedule; a manual send needs a person.
    return json({ ok: false, error: "manual mode requires a signed-in payroll user" }, 401);
  }
  // The scheduled path reads the list with the service client. Since migration
  // 20261231143500 the payout preview answers the service role (it returned
  // nothing to it before, so the list always looked empty).

  // ── Which periods to send ────────────────────────────────────────────────────
  let periods: Array<{ id: string; period_start: string; period_end: string; pay_date: string }> = [];
  if (mode === "scheduled") {
    // OWNER RULE (2026-12-30): the list goes to the accountant at 11 AM Pacific
    // on the Wednesday of payout week (sendDateFor). The cron fires at 18:00 and
    // 19:00 UTC so one of them is 11 AM Pacific in both PST and PDT; the other
    // is skipped here. body.ignore_hour lets a dry run be tried at any hour.
    const now = new Date();
    if (laHour(now) !== SEND_HOUR_PT && body?.ignore_hour !== true) {
      return json({ ok: true, mode, note: `not ${SEND_HOUR_PT}:00 Pacific — nothing to do`, periods: 0 });
    }
    const today = laDate(now);
    const { data, error } = await supa
      .from("pay_period").select("id, period_start, period_end, pay_date")
      .gte("pay_date", today).lte("pay_date", addDaysISO(today, 7));
    if (error) return json({ ok: false, error: `pay_period lookup failed: ${error.message}` }, 500);
    periods = (data ?? []).filter((pp: any) => sendDateFor(pp.pay_date) === today);
  } else {
    const ps = body?.period_start, pe = body?.period_end;
    if (!ps || !pe) return json({ ok: false, error: "period_start and period_end are required for a manual send" }, 400);
    const { data, error } = await supa
      .from("pay_period").select("id, period_start, period_end, pay_date")
      .eq("period_start", ps).eq("period_end", pe).maybeSingle();
    if (error) return json({ ok: false, error: `pay_period lookup failed: ${error.message}` }, 500);
    if (!data) return json({ ok: false, error: `no pay_period ${ps}–${pe}` }, 404);
    periods = [data];
  }

  if (periods.length === 0) {
    return json({ ok: true, mode, note: "no payout tomorrow — nothing to send", periods: 0 });
  }

  // ── Sandbox + recipient resolution (shared across periods) ───────────────────
  const { data: sbCfg } = await supa.from("app_config").select("value").eq("key", "email_sandbox").maybeSingle();
  const sandbox = (sbCfg?.value ?? "on") !== "off";
  const forceReal = body?.force_real === true;
  const recipientKind = body?.recipient === "self" ? "self" : "accounting";

  // Accounting seat: app_config email → active user_profile, else the platform
  // owner (same fallback as department task routing).
  const { data: seatCfg } = await supa
    .from("app_config").select("value").eq("key", "task_department_default_accounting").maybeSingle();
  const seatEmail = (seatCfg?.value ?? "").trim();
  let seatUser: any = null;
  if (seatEmail) {
    const { data } = await supa.from("user_profile")
      .select("id, email").ilike("email", seatEmail).maybeSingle();
    seatUser = data ?? null;
  }
  let seatFallback = false;
  if (!seatUser) {
    seatFallback = true;
    const { data: owner } = await supa
      .from("functional_assignment")
      .select("user_email")
      .ilike("assigned_role", "app_manager").limit(1).maybeSingle();
    const ownerEmail = (owner as any)?.user_email;
    if (ownerEmail) {
      const { data: op } = await supa.from("user_profile").select("id, email").ilike("email", ownerEmail).maybeSingle();
      seatUser = op ?? null;
    }
  }

  const results: any[] = [];

  for (const pp of periods) {
    // Idempotency for the scheduled path: skip a period already sent on schedule.
    if (mode === "scheduled" && !dryRun) {
      const { data: prior } = await supa.from("payout_check_list_dispatch")
        .select("id").eq("period_start", pp.period_start).eq("period_end", pp.period_end)
        .eq("mode", "scheduled").maybeSingle();
      if (prior) { results.push({ period: pp.period_start, status: "already_sent" }); continue; }
    }

    // The rows.
    const { data: rows, error: listErr } = await (asCaller ?? supa)
      .rpc("payout_check_list", { p_period_start: pp.period_start, p_period_end: pp.period_end });
    if (listErr) { results.push({ period: pp.period_start, status: "list_error", error: listErr.message }); continue; }

    const list = (rows ?? []) as ListRow[];
    const checks = list.filter((r) => r.category === "check");
    const unset = list.filter((r) => r.category === "method_unset");

    // Nothing to cut → send nothing at all.
    if (checks.length === 0) {
      results.push({ period: pp.period_start, status: "no_live_checks", method_unset: unset.length });
      continue;
    }

    // Days not yet in the amounts (no time report, or a report still pending).
    // Counts only: nothing about pay leaves this block.
    let notYetApproved = 0;
    try {
      const { data: pv } = await (asCaller ?? supa)
        .rpc("get_period_payout_preview", { p_start: pp.period_start, p_end: pp.period_end });
      notYetApproved = (pv ?? []).reduce(
        (n: number, r: any) => n + Number(r.unconfirmed_days || 0) + Number(r.unapproved_days || 0), 0);
    } catch { /* the warning is extra; the list is still right for what is approved */ }

    const { data: holidayName } = await supa.rpc("us_federal_banking_holiday_name", { d: pp.pay_date });
    const holiday = (typeof holidayName === "string" && holidayName) ? holidayName : null;

    const totalGross = checks.reduce((s, r) => s + Number(r.gross || 0), 0);
    const totalNet = checks.reduce((s, r) => s + Number(r.net_check || 0), 0);
    const csv = buildCsv(list, pp.period_start, pp.period_end, pp.pay_date, holiday);
    const memo = checks[0]?.memo ?? "";

    // Recipient + sandbox behaviour.
    const toSelf = recipientKind === "self";
    const seatTo = seatUser?.email ?? null;
    if (toSelf && !actorEmail) {
      results.push({ period: pp.period_start, status: "no_recipient", note: "send-to-self has no signed-in operator email" });
      continue;
    }
    if (!toSelf && !seatTo) {
      results.push({ period: pp.period_start, status: "no_recipient", note: "accounting seat unresolved" });
      continue;
    }
    const realTo = toSelf ? (actorEmail as string) : (seatTo as string);
    const effectiveSandbox = sandbox && !forceReal && !toSelf;
    const actualTo = effectiveSandbox ? SANDBOX_INBOX : [realTo];

    const label = `${pp.period_start}–${pp.period_end} (pay ${pp.pay_date})`;
    let subject = (effectiveSandbox ? "[SANDBOX] " : "") +
      (holiday ? "[HOLIDAY] " : "") +
      `Checks to cut — ${memo} · pay ${humanDate(pp.pay_date)}`;

    const unsetNames = unset.map((r) => `${r.worker} (${r.llc_label}, $${Number(r.net_check).toFixed(2)})`);
    const htmlParts: string[] = [
      `<p>Attached is the live-check prep list for the payout on <b>${esc(humanDate(pp.pay_date))}</b> — pay period ${esc(memo.replace(/^Pay period /, ""))}.</p>`,
      `<p><b>${checks.length}</b> check${checks.length === 1 ? "" : "s"} to cut · total <b>$${totalNet.toFixed(2)}</b>, grouped by the LLC that writes each check.</p>`,
      `<p>Write this on the memo line of every check: <b>${esc(memo)}</b></p>`,
    ];
    // A second list to the accountant for the same period replaces the first one.
    let priorSentAt: string | null = null;
    if (!toSelf) {
      try {
        const { data: prior } = await supa.from("payout_check_list_dispatch")
          .select("created_at").eq("period_start", pp.period_start).eq("period_end", pp.period_end)
          .eq("sent_to_self", false).eq("sandbox", false)
          .order("created_at", { ascending: false }).limit(1).maybeSingle();
        priorSentAt = (prior as any)?.created_at ?? null;
      } catch { /* the note is extra */ }
    }
    if (priorSentAt) {
      subject = "[UPDATED] " + subject;
      const when = new Date(priorSentAt).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      htmlParts.unshift(
        `<p style="color:#b91c1c;font-weight:700">This list REPLACES the one sent ${esc(when)} PT for this pay period. ` +
        `Use only this one. Do not cut a second check for anyone already written from the earlier list.</p>`);
    }
    if (holiday) {
      htmlParts.push(
        `<p style="color:#b91c1c;font-weight:600">⚠ ${esc(pp.pay_date)} is a US federal banking holiday (${esc(holiday)}). ` +
        `Live checks cannot be cashed and ACH will not settle — confirm the payout date with the owner. The date is NOT changed automatically.</p>`);
    }
    if (unset.length) {
      htmlParts.push(
        `<p style="color:#b91c1c;font-weight:600">⚠ ${unset.length} worker${unset.length === 1 ? " is" : "s are"} owed money with NO payment method set — ` +
        `DO NOT write checks for them; confirm with Leadership: ${esc(unsetNames.join("; "))}. They are listed in a separate section at the bottom of the CSV.</p>`);
    }
    if (notYetApproved > 0) {
      htmlParts.push(
        `<p style="color:#b45309;font-weight:600">⚠ ${notYetApproved} worked day${notYetApproved === 1 ? " is" : "s are"} still waiting on an approved time report, ` +
        `so ${notYetApproved === 1 ? "it is" : "they are"} not in these amounts yet. If they are approved later, a new list will be sent by hand from Payout Runs; ` +
        `use the newest list and do not cut a second check for anyone already paid.</p>`);
    }
    if (effectiveSandbox) {
      htmlParts.push(`<hr><p style="color:#888">SANDBOX — in production this would go to: ${esc(realTo)}</p>`);
    }
    const html = htmlParts.join("\n");
    const text = htmlParts.map((p) => p.replace(/<[^>]+>/g, "")).join("\n\n");

    if (dryRun) {
      results.push({
        period: pp.period_start, status: "would_send", to: actualTo, subject,
        checks: checks.length, method_unset: unset.length, not_yet_approved_days: notYetApproved,
        total_net: totalNet, holiday, csv_preview: csv,
      });
      continue;
    }

    if (!RESEND) { results.push({ period: pp.period_start, status: "resend_key_missing" }); continue; }

    // ── Send ───────────────────────────────────────────────────────────────────
    const filename = `checks-to-cut-${pp.period_start}_${pp.period_end}.csv`;
    const contentB64 = btoa(unescape(encodeURIComponent(csv)));
    let resendId: string | null = null;
    try {
      const send = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { "Authorization": `Bearer ${RESEND}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: `"${FROM_NAME}" <${FROM_ADDRESS}>`,
          to: actualTo,
          reply_to: REPLY_TO,
          subject,
          html,
          text,
          attachments: [{ filename, content: contentB64 }],
        }),
      });
      const sj = await send.json();
      if (!send.ok) throw new Error(sj?.message || `resend ${send.status}`);
      resendId = sj?.id ?? null;
    } catch (e) {
      results.push({ period: pp.period_start, status: "send_failed", error: String(e) });
      continue;
    }

    // ── Task (visible in the app) — idempotent per period ────────────────────────
    let taskId: string | null = null;
    try {
      const { data: existing } = await supa.from("task").select("id")
        .eq("task_type", "payout_check_list")
        .eq("source_entity_type", "pay_period")
        .eq("source_entity_id", pp.id).maybeSingle();
      const priority = unset.length ? "high" : "normal";
      const descr =
        `${checks.length} live check${checks.length === 1 ? "" : "s"} to prepare for the ${pp.pay_date} payout, ` +
        `grouped by paying LLC. The list was emailed to ${effectiveSandbox ? "the sandbox inbox" : realTo} and is attached there.` +
        (holiday ? ` ⚠ ${pp.pay_date} is a federal banking holiday (${holiday}); confirm the date with the owner.` : "") +
        (unset.length ? ` ⚠ NO payment method set for: ${unsetNames.join("; ")} — do NOT write checks; confirm with Leadership.` : "");
      const ac = `Checks prepared per LLC, dated on or before ${pp.pay_date}, memo "${memo}", recorded in the check registry, and the sign-in sheet prepped — all before end of day the day before payout.`;
      const title = `Checks to cut — ${memo} (pay ${pp.pay_date})`;
      if (toSelf) {
        // A test send to the operator's own inbox makes no accountant task.
      } else if (existing?.id) {
        taskId = existing.id;
        await supa.from("task").update({
          description: descr, priority, due_date: pp.pay_date, last_activity_at: new Date().toISOString(),
        }).eq("id", existing.id);
      } else if (seatUser?.id) {
        const { data: made } = await supa.from("task").insert({
          task_type: "payout_check_list", source: mode === "scheduled" ? "auto" : "manual",
          source_entity_type: "pay_period", source_entity_id: pp.id,
          title, description: descr, acceptance_criteria: ac,
          due_date: pp.pay_date, status: "pending", priority, assigned_to: seatUser.id,
          last_activity_at: new Date().toISOString(),
        }).select("id").maybeSingle();
        taskId = made?.id ?? null;
        if (taskId) {
          await supa.from("task_event").insert({
            task_id: taskId, event: "created", to_status: "pending", actor_id: actorId,
            detail: `checks-to-cut · ${label} · ${checks.length} checks` +
              (seatFallback ? " · accounting seat unresolved, routed to platform owner" : ""),
          });
        }
      }
    } catch (e) {
      // A task hiccup must not undo a successful send.
      console.warn("[send-payout-check-list] task upsert failed", e);
    }

    // ── Dispatch log ─────────────────────────────────────────────────────────────
    try {
      await supa.from("payout_check_list_dispatch").insert({
        period_start: pp.period_start, period_end: pp.period_end, pay_date: pp.pay_date,
        mode, recipient_email: realTo, sent_to_self: toSelf,
        live_check_count: checks.length, method_unset_count: unset.length,
        total_gross: totalGross, total_net: totalNet, pay_date_holiday: holiday,
        task_id: taskId, dispatched_by: actorId, resend_id: resendId, sandbox: effectiveSandbox,
      });
    } catch (e) {
      console.warn("[send-payout-check-list] dispatch log failed", e);
    }

    results.push({
      period: pp.period_start, status: "sent", to: actualTo, subject,
      checks: checks.length, method_unset: unset.length,
      total_net: totalNet, holiday, task_id: taskId, resend_id: resendId,
    });
  }

  return json({ ok: true, mode, dry_run: dryRun, periods: periods.length, results });
});
