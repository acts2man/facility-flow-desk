// send-invoices — the live invoice sender.
//
// FOUR WORDINGS, one send path:
//   default        "Please find attached invoice …"
//   reminder:true  "This is a friendly reminder … due in N days"
//   past due       driven by accounting_invoice.pending_past_due_notice, which
//                  run_late_fees sets when it adds a fee.
//   overdue_reminder:true (with reminder:true and an explicit invoice_id /
//                  invoice_ids)  "… was due on <date> and is now N days past due"
//                  See OVERDUE REMINDER below and ../_shared/overdueReminder.ts.
//
// LATE-FEE LINE ON THE FINAL REMINDER — only where the fee is genuinely
// chargeable (profile has it enabled AND due_date >= late_fee_effective_from).
// Warning about a fee that will not be charged is a bluff, and the first time
// it is not charged every later warning stops meaning anything.
//
// ARREARS BLOCK — where the payer has older unpaid invoices, every send carries
// a WHAT IS OWED block: current period, past due balance, the plan instalment
// where there is one, and the past-due invoices listed. Presentation only; it
// changes no total and creates no second receivable.
//
// A REMINDER LEAVES THE INVOICE'S DELIVERY STATE AS IT FOUND IT.
// The claim below stamps delivery_status = 'sending' on every invoice it
// works on, reminders included. A reminder-only send never writes 'sent'
// (that would stamp a new delivered_at for an email that was not the
// invoice), so before this fix the invoice was left in 'sending' — and the
// blanket sweep re-emailed the ORIGINAL invoice 15 minutes later as a
// "stale send". A failed reminder was marked 'failed', which the sweep also
// retries with the original wording. Now the status (and the attempt count)
// captured before the claim is put back after the reminder, whether it was
// sent or not. The normal send path and the past-due notice are unchanged.
// The snapshot is re-read just before the claim, the restore matches this
// call's own claim stamp (status 'sending' + last_delivery_attempted_at), and
// it never writes a not-delivered state over a delivery made after the
// snapshot. Every restore error is logged and returned as restore_error.
//
// THE SWEEP NEVER SENDS AN INVOICE A SECOND TIME ON ITS OWN:
//   - its stale-'sending' and 'failed' retries skip any invoice with
//     delivered_at OR resend_id set;
//   - before retrying a 'sending'/'failed' row it looks in
//     invoice_delivery_log for an email Resend accepted since the row's last
//     claim. Found: a 'sending' row is recorded as 'sent' from that log row;
//     a 'failed' row goes to manual_delivery_required for a person.
// This also covers a 'sent' write that fails after Resend accepted the email
// (now checked and logged as state_write_error).
//
// OVERDUE REMINDER (overdue_reminder:true). For an invoice that is ALREADY past
// due and was already sent: a reminder-only send (the delivery state is put
// back exactly as above) with overdue wording and no late-fee text. The server
// works out days past due from due_date and the Pacific date. Refused, with a
// plain reason and nothing claimed or sent, when the invoice is not past due,
// has no balance, is not open / is paid / void / deleted, was never sent, or has
// a past-due notice waiting. At most ONE email per invoice per Pacific day: the
// check reads invoice_delivery_log AFTER the per-invoice claim, so a second
// request can only get past the claim once the first has finished and logged.
// It does not rely on Resend's idempotency replay (retention not verified).
// The caller's days_until_due is ignored in this mode.
//
// "WAS IT EMAILED" in this mode is resend_id ONLY (Troy, 2026-12-10): a portal
// upload or a hand delivery stamps delivered_at but is not an email, so such an
// invoice is refused (code not_emailed). The shared rule for the other send paths
// (resend_id OR delivered_at, the require_prior_send 422 above) is unchanged.
//
// IF THE LOG CANNOT BE WRITTEN after Resend accepted the email (two attempts), the
// same-day guard would be blind. For a real send this mode leaves a second signal,
// no schema change: a billing system_alert keyed per invoice per Pacific day and,
// only if that insert also fails, a marker in last_delivery_error written in the
// same update as the restore. The guard reads both (fail closed). The response says
// the email went out but was not recorded (unlogged:true, guard_signal). See
// ../_shared/overdueReminder.ts for exactly what this relies on.
//
// IF THE RESTORE FAILS it is tried once more; if it still fails the response
// carries restore_error and the row stays 'sending'. Nothing recovers that
// automatically: the 15-minute claim expiry only lets another explicit send claim
// it again, and the sweep skips a row with a resend_id. A person must reset it
// (scripts/check-stuck-invoice-deliveries.sql lists such rows).
//
// A reminder checks the address it will really send to (bad_address if it is
// not one plain address). The fake DB in the tests does NOT model
// concurrency; none of this has been tested under concurrent requests.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { resolveStripeKey } from "../_shared/resolveStripeKey.ts";
import { loadArrearsBlock, arrearsBlockHtml } from "../_shared/invoiceArrears.ts";
import { isSendableEmail } from "../_shared/collectionsReminderGuards.ts";
import { classifyResendReply, idempotencyKeyFor, pacificDate } from "../_shared/resendOutcome.ts";
import { raiseOpenBillingAlert, reminderUnknownContextKey } from "../_shared/billingAlerts.ts";
import {
  overdueReminderEligibility, overdueReminderCopy, sameDayBlocker, unloggedSignalBlocker, sameDayAlertKeys,
  unloggedAlertKey, unloggedMarker,
} from "../_shared/overdueReminder.ts";
import { bearerToken, decideInvoiceSendCaller, isBlanketSweepRequest, NOT_ALLOWED_BODY, type CallerCheck } from "../_shared/invoiceSendAuth.ts";

// A Resend call that takes longer than this is aborted and treated as
// "outcome unknown" (never retried automatically).
const RESEND_TIMEOUT_MS = 30_000;

// Everything BEFORE the Resend call is bounded too, so one hung upstream call
// cannot run the whole request into the edge-function wall-clock limit. A
// timeout on the PDF render or a Stripe call is a definite NOT-SENT (the
// per-invoice path below restores a reminder or marks the invoice a failed
// attempt). Only a timeout DURING the Resend call is "outcome unknown".
const RENDER_TIMEOUT_MS = 15_000;
const STRIPE_TIMEOUT_MS = 10_000;

// The blanket sweep runs inside one edge-function request. Supabase returns a
// 504 if a function sends no response within the REQUEST IDLE TIMEOUT of 150s
// (the free-plan wall-clock worker limit is also 150s; paid is 400s).
// [VERIFIED 2026-11-03 from supabase.com/docs/guides/functions/limits.] We stop
// STARTING new invoices once 60% of that window is spent, leaving the rest for
// the invoice already in flight (each of its calls bounded above) and for
// returning the response. Invoices not started are left exactly as they were
// for the next run. NOTE: the fake DB in the tests cannot model real
// wall-clock, so the budget is exercised with a fake clock, not a real kill.
const REQUEST_IDLE_TIMEOUT_MS = 150_000;
const SWEEP_TIME_BUDGET_MS = Math.round(REQUEST_IDLE_TIMEOUT_MS * 0.6); // 90_000

// Max invoices a single blanket sweep claims. Small enough that a normal run
// (sub-second renders, cached pay links) finishes well inside the budget; the
// budget above is the backstop, not this.
const SWEEP_BATCH_SIZE = 10;

// name of the DOMException AbortSignal.timeout(...) raises when it fires.
const isTimeout = (err: unknown): boolean => (err as any)?.name === "TimeoutError";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json", ...corsHeaders } });

const BOOKKEEPING = ["ninaj1984@gmail.com", "reputationanalysts@gmail.com"];
const FROM_ADDRESS = "billing@sacseniorcarecrm.com";
const PAY_PORTAL_BASE = (Deno.env.get("PAY_PORTAL_BASE_URL") ?? "https://sacseniorcarecrm.com").replace(/\/+$/, "");

const mintPayToken = (): string =>
  crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);

// PostgREST filter: true only if the invoice carries NO sign of an earlier
// delivery (delivered_at AND resend_id both null). Used by the blanket
// sweep's stale-'sending' and 'failed' retries: an invoice with either one
// set has reached the payer before, and only a person may send it again.
const NOT_PREVIOUSLY_DELIVERED = "and(delivered_at.is.null,resend_id.is.null)";

// Exception: a past-due notice (pending_past_due_notice = true, set by
// run_late_fees on an invoice that WAS delivered) is a new email, not a
// re-send. It stays retryable up to the usual 5 attempts, then goes to
// manual_delivery_required with an alert (parkPastDueNotice below).
const SWEEP_MAY_RETRY = `or(pending_past_due_notice.is.true,${NOT_PREVIOUSLY_DELIVERED})`;
const MAX_SWEEP_ATTEMPTS = 5;

// Delivery states a reminder's restore may write back as-is.
const DELIVERED_STATES = new Set(["sent", "manual_delivered"]);

const money = (n: unknown) => Number(n ?? 0).toFixed(2);

const usDate = (d: string | null | undefined): string => {
  if (!d) return "";
  const m = String(d).slice(0, 10).split("-");
  return m.length === 3 ? `${m[1]}/${m[2]}/${m[0]}` : String(d);
};

const addDays = (d: string, n: number): string => {
  const dt = new Date(String(d).slice(0, 10) + "T00:00:00Z");
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
};

async function issuePayLinkToken(supa: any, inv: any): Promise<string | null> {
  const nowIso = new Date().toISOString();
  const { data: existing } = await supa.from("invoice_pay_link")
    .select("token").eq("invoice_id", inv.id).eq("status", "issued")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (existing?.token) {
    await supa.from("invoice_pay_link").update({ sent_at: nowIso }).eq("token", existing.token);
    return existing.token;
  }
  const token = mintPayToken();
  const { error } = await supa.from("invoice_pay_link").insert({
    token, invoice_id: inv.id, llc_id: inv.llc_id, status: "issued", sent_at: nowIso,
  });
  if (error) {
    console.warn(`[send-invoices] pay-link mint failed (non-blocking) for ${inv.number}: ${error.message}`);
    return null;
  }
  return token;
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const body = await req.json().catch(() => ({}));
    const SUPA_URL = Deno.env.get("SUPABASE_URL")!;
    const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const RESEND = Deno.env.get("RESEND_API_KEY") ?? Deno.env.get("RESEND");
    if (!RESEND) return json({ ok: false, error: "Resend key missing" }, 500);

    const supa = createClient(SUPA_URL, SVC);

    // ── CALLER GATE ────────────────────────────────────────────────────────────────────────────────────
    // Enforced, no log-only mode (Leadership decision 2026-11-29). Nothing below this block runs for a refused caller: no
    // read of an invoice, no claim, no email. Rules and the reason this exists: ../_shared/invoiceSendAuth.ts.
    // The actor labelling further down (actorSource) is deliberately left exactly as it was.
    // Three credentials only: the sweep token (blanket sweeps), a Bearer equal to SVC, an allowed signed-in login.
    // No unverified JWT claim is ever accepted; verify_jwt should stay true as defence in depth.
    const gate = await decideInvoiceSendCaller({
      bearer: bearerToken(req.headers.get("Authorization")),
      bodyToken: (body as any)?.cron_token,
      blanketSweep: isBlanketSweepRequest(body),
      anonKey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
      serviceKey: SVC,
      sweepToken: Deno.env.get("INVOICE_SWEEP_CRON_TOKEN") ?? "",
      lookupUser: async (jwt: string): Promise<CallerCheck | null> => {
        const { data: u, error: uErr } = await supa.auth.getUser(jwt);
        if (uErr || !u?.user) return null;
        const { data: prof, error: pErr } = await supa.from("user_profile").select("is_active,email").eq("id", u.user.id).maybeSingle();
        if (pErr) throw new Error("profile lookup failed");
        const email = String(prof?.email ?? u.user.email ?? "").trim();
        let roles: string[] = [];
        if (email) {
          // functional_assignment is keyed by email and is not guaranteed unique: read every row (the gate refuses more than one).
          const { data: rows, error: rErr } = await supa.from("functional_assignment").select("assigned_role")
            .in("user_email", [...new Set([email, email.toLowerCase()])]);
          if (rErr) throw new Error("role lookup failed");
          roles = (rows ?? []).map((r: any) => String(r?.assigned_role ?? "")).filter(Boolean);
        }
        // The ban date comes from the login lookup itself; no Auth admin call (only set-user-lock may use that API).
        return { active: prof?.is_active === true, bannedUntil: (u.user as { banned_until?: string | null }).banned_until ?? null, roles };
      },
    });
    if (!gate.ok) {
      // The reason only: never a token, an address or an invoice id.
      console.warn(`[send-invoices] REFUSED caller: ${gate.reason}`);
      return json(NOT_ALLOWED_BODY, 401);
    }

    const isReminder = (body as any).reminder === true;
    const overdueMode = (body as any).overdue_reminder === true;
    // An overdue reminder never speaks of a due-in-N-days rung: ignore the caller's.
    const daysUntilDue = !overdueMode && Number.isFinite(Number((body as any).days_until_due))
      ? Number((body as any).days_until_due) : null;

    let lateFeeFrom: string | null = null;
    try {
      const { data: lf } = await supa.from("app_config").select("value")
        .eq("key", "late_fee_effective_from").maybeSingle();
      lateFeeFrom = lf?.value ? String(lf.value).slice(0, 10) : null;
    } catch (_) { lateFeeFrom = null; }

    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace(/^Bearer\s+/i, "").trim();

    let actorEmail: string | null = null;
    let actorId: string | null = null;
    let actorSource = "unknown";

    if (!jwt) actorSource = "none";
    else if (jwt === SVC) actorSource = "system_cron";
    else {
      try {
        const { data, error } = await supa.auth.getUser(jwt);
        if (!error && data?.user) {
          actorEmail = data.user.email ?? null; actorId = data.user.id ?? null; actorSource = "user";
        } else actorSource = "unresolved";
      } catch (_) { actorSource = "unresolved"; }
    }

    const { data: cfg } = await supa.from("app_config").select("value").eq("key", "email_sandbox").single();
    const sandbox = (cfg?.value ?? "on") !== "off";

    const forceReal = (body as any).force_real === true;
    const confirmResend = (body as any).confirm_resend === true;
    const singleId = (body as any).invoice_id ?? null;
    const idList = Array.isArray((body as any).invoice_ids) ? (body as any).invoice_ids : null;
    // Same for every invoice in the request: a sandbox send goes to bookkeeping,
    // not the payer, so the duplicate-send guard below does not apply to it.
    const effectiveSandbox = sandbox && !forceReal;

    if (forceReal && !singleId && !idList) {
      return json({ ok: false, error: "force_real requires invoice_id or invoice_ids — refusing to real-send a blanket sweep" }, 400);
    }

    // An overdue reminder is always an explicit, named send. Never a sweep, and
    // never the first-send or past-due-notice wording.
    if (overdueMode && (!isReminder || !(singleId || idList))) {
      return json({ ok: false, error: "overdue_reminder requires reminder:true and an explicit invoice_id or invoice_ids — nothing was sent" }, 400);
    }

    const isBlanketSweep = !forceReal && !singleId && !idList;

    if (isBlanketSweep) {
      const cronToken = Deno.env.get("INVOICE_SWEEP_CRON_TOKEN") ?? "";
      const supplied = typeof (body as any).cron_token === "string" ? (body as any).cron_token : "";
      if (!cronToken || supplied !== cronToken) {
        return json({ ok: false, error: "blanket sweep requires a valid cron_token" }, 401);
      }
      if (sandbox) return json({ ok: true, skipped: "sandbox_on", sandbox: true, sent: 0, failed: 0 });
    }

    const STALE_MS = 15 * 60 * 1000;
    const nowIso = new Date().toISOString();
    const staleIso = new Date(Date.now() - STALE_MS).toISOString();
    const isExplicit = Boolean(singleId || idList);

    let q = supa.from("accounting_invoice").select("*");
    if (singleId) q = q.eq("id", singleId);
    else if (idList) q = q.in("id", idList);
    else q = q.or(
      `and(delivery_status.eq.queued,scheduled_send_at.lte.${nowIso}),` +
      `and(delivery_status.eq.sending,last_delivery_attempted_at.lt.${staleIso},${SWEEP_MAY_RETRY}),` +
      `and(delivery_status.eq.failed,or(delivery_attempts.is.null,delivery_attempts.lt.5),${SWEEP_MAY_RETRY})`
    );
    const { data: invs, error: e1 } = await q.limit(isBlanketSweep ? SWEEP_BATCH_SIZE : 200);
    if (e1) return json({ ok: false, error: e1.message }, 500);
    if (!invs || invs.length === 0) return json({ ok: true, sandbox, force_real: forceReal, sent: 0, failed: 0, note: "nothing to send" });

    const requirePriorSend = (body as any).require_prior_send === true;
    if (requirePriorSend && singleId) {
      const target = invs[0];
      if (!Boolean(target?.resend_id || target?.delivered_at)) {
        return json({ ok: false, error: `Invoice ${target?.number ?? singleId} has never been sent, so there is nothing to resend. Use Send Now to deliver it for the first time, or upload it to the payer's portal.` }, 422);
      }
    }

    // REPEAT-SEND GUARD (explicit, single-invoice, non-reminder, REAL send).
    // The one gap in "an invoice cannot reach a payer twice without a person
    // deliberately choosing to": the per-invoice claim blocks a second click
    // while the first is in flight, but after the first finishes a second click
    // claims it again and re-emails. Here, BEFORE any claim, refuse with 409 if
    // the invoice already shows a real send, unless the caller passed
    // confirm_resend. Exemptions:
    //   - reminders (reminder:true, collections) — a distinct message;
    //   - past-due notices (pending_past_due_notice) — a NEW notice after a late
    //     fee, which the sweep already treats as re-sendable (SWEEP_MAY_RETRY).
    //     This keeps the 24 queued/delivered past-due invoices sendable; flagged
    //     for Leadership in the PR as the notice-path exemption;
    //   - sandbox sends (go to bookkeeping, not the payer) — unchanged.
    // Only the single-invoice path is guarded: every human send-again button
    // sends one invoice_id; the only invoice_ids caller is the reminder ladder.
    if (singleId && isExplicit && !isReminder && !effectiveSandbox && !confirmResend) {
      const t = invs[0];
      const isPastDueNotice = t?.pending_past_due_notice === true;
      if (!isPastDueNotice) {
        // DEFINITE prior send: the row shows it, or a real accepted log row does.
        const rowSent = Boolean(t?.resend_id) || Boolean(t?.delivered_at)
          || ["sent", "manual_delivered", "portal_uploaded"].includes(String(t?.delivery_status));
        // Read the real (non-sandbox) delivery log once and classify it.
        const { data: logRows } = await supa.from("invoice_delivery_log")
          .select("sent_at,resend_id,error,sandbox").eq("invoice_id", t.id).limit(50);
        const realRows = (logRows ?? []).filter((r: any) => r.sandbox !== true);
        const acceptedLog = realRows.find((r: any) => r.resend_id && !r.error);
        // The latest real log row (by sent_at). An "outcome unknown" row is one
        // send-invoices wrote with no resend_id and error starting with
        // "outcome unknown:" (see writeDeliveryLog) — Resend may or may not have
        // accepted it, so a further send might be a duplicate.
        const latestReal = realRows.slice()
          .sort((a: any, b: any) => String(b.sent_at ?? "").localeCompare(String(a.sent_at ?? "")))[0] ?? null;
        const latestIsUnknown = Boolean(latestReal) && !latestReal.resend_id
          && typeof latestReal.error === "string" && latestReal.error.startsWith("outcome unknown:");

        if (rowSent || acceptedLog) {
          const sentAt = t?.delivered_at ?? acceptedLog?.sent_at ?? t?.last_delivery_attempted_at ?? null;
          return json({ ok: false, error: "already sent", code: "already_sent", sent_at: sentAt }, 409);
        }
        // POSSIBLY sent: an unknown-outcome parks the invoice as
        // manual_delivery_required with no resend_id, and a never-delivered
        // 'failed' reminder also lands there (decided). The row never shows a
        // delivered send, so the old guard let Send Now through — after the
        // 24h idempotency key expires that could be a real duplicate. Ask first.
        if (String(t?.delivery_status) === "manual_delivery_required" || latestIsUnknown) {
          const sentAt = latestReal?.sent_at ?? t?.last_delivery_attempted_at ?? null;
          return json({ ok: false, code: "possibly_sent", sent_at: sentAt,
            error: "A previous send may have gone out. Check Resend, then confirm to send again" }, 409);
        }
      }
    }

    const fetchOne = async (table: string, id: string | null) =>
      id ? (await supa.from(table).select("*").eq("id", id).single()).data : null;

    const results: any[] = [];
    let sent = 0, failed = 0;

    // Wall-clock budget for the blanket sweep (see SWEEP_TIME_BUDGET_MS).
    const sweepStartedAt = Date.now();
    let timeBudgetStopped = false;
    let stoppedAtIndex = invs.length; // invoices [0, stoppedAtIndex) were started

    // One open billing alert per invoice for the accounting side (same shape
    // as invoice_no_email: alert_domain billing, severity warning,
    // notify_roles accounting_manager). system_alert_open_context_key_uidx
    // keeps it to one open row per context_key; a unique violation means it
    // is already open. A past-due notice gets its own alert type and key, so
    // a parked past-due invoice raises one alert, not two.
    const raiseParkAlert = async (inv: any, detail: string) => {
      const pastDue = inv.pending_past_due_notice === true;
      const contextKey = pastDue ? `invoice_past_due_notice_failed_${inv.id}` : `invoice_manual_delivery_required_${inv.id}`;
      const { data: open, error: openErr } = await supa.from("system_alert")
        .select("id").eq("context_key", contextKey).is("resolved_at", null).limit(1);
      if (openErr) console.error(`[send-invoices] alert lookup failed for ${inv.number}: ${openErr.message}`);
      if (Array.isArray(open) && open.length > 0) return;
      const { error: alertErr } = await supa.from("system_alert").insert({
        alert_type: pastDue ? "invoice_past_due_notice_failed" : "invoice_manual_delivery_required",
        alert_domain: "billing",
        severity: "warning",
        notify_roles: ["accounting_manager"],
        resident_id: inv.resident_id ?? null,
        facility_id: inv.facility_id ?? null,
        llc_id: inv.llc_id ?? null,
        title: pastDue ? `Past-due notice not sent — invoice ${inv.number}` : `Invoice ${inv.number} needs manual delivery`,
        description: (pastDue
          ? `The past-due (late fee) notice for invoice ${inv.number} could not be emailed and will not be retried automatically. ${detail} Send it by hand once the cause is fixed.`
          : `Invoice ${inv.number} was not emailed automatically and will not be retried. ${detail} Check before sending it by hand.`).slice(0, 1000),
        action_url: inv.resident_id ? `/residents/${inv.resident_id}?tab=billing` : null,
        context_key: contextKey,
        source_entity_type: "accounting_invoice",
        source_entity_id: inv.id,
        triggered_at: new Date().toISOString(),
        triggered_by_action: "send-invoices",
        escalation_status: "none",
      });
      if (alertErr && alertErr.code !== "23505") {
        console.error(`[send-invoices] ALERT NOT RAISED for ${inv.number}: ${alertErr.message}`);
      }
    };

    // Hand an invoice to a person: manual_delivery_required + one alert.
    // Returns the update error message (null on success); it is also logged.
    const parkForPerson = async (inv: any, lastError: string, detail: string): Promise<string | null> => {
      const { error: parkErr } = await supa.from("accounting_invoice").update({
        delivery_status: "manual_delivery_required",
        last_delivery_error: lastError.slice(0, 500),
      }).eq("id", inv.id);
      if (parkErr) console.error(`[send-invoices] could not set manual_delivery_required for ${inv.number}: ${parkErr.message}`);
      await raiseParkAlert(inv, detail);
      return parkErr?.message ?? null;
    };

    const parkPastDueNotice = (inv: any, detail: string) =>
      parkForPerson(inv, `Past-due notice (late fee) not sent: ${detail} Not retried automatically; send it by hand.`, detail);

    // Idempotency-Key for this send (see _shared/resendOutcome.ts).
    const requestId = crypto.randomUUID();
    const keyFor = (inv: any, isPastDueSend: boolean, effectiveSandbox: boolean) =>
      idempotencyKeyFor(
        isReminder
          ? { sandbox: effectiveSandbox, mode: "reminder", invoiceId: inv.id, kind: isPastDueSend ? "pastdue" : overdueMode ? "overdue_reminder" : "reminder", rung: daysUntilDue, pacificDate: pacificDate(new Date()) }
          : isExplicit
          // A FIRST explicit send (no confirm_resend) gets a STABLE key, the
          // same invoice + scheduled_send_at pattern the automatic mode uses,
          // so a client retry of that first send cannot duplicate the email. A
          // deliberate confirm_resend gets a fresh per-request key, so a chosen
          // resend is never blocked by its own earlier key.
          ? (confirmResend
             ? { sandbox: effectiveSandbox, mode: "person", invoiceId: inv.id, kind: isPastDueSend ? "pastdue" : "invoice", requestId }
             : { sandbox: effectiveSandbox, mode: "automatic", invoiceId: inv.id, kind: isPastDueSend ? "pastdue" : "invoice", generation: inv.scheduled_send_at ?? null })
          : { sandbox: effectiveSandbox, mode: "automatic", invoiceId: inv.id, kind: isPastDueSend ? "pastdue" : "invoice", generation: inv.scheduled_send_at ?? null });

    // invoice_delivery_log is the sweep's proof that an email was accepted.
    // supabase-js returns { error } rather than throwing, so check it, retry
    // once, and say loudly if it still failed. Returns true when written.
    const writeDeliveryLog = async (row: Record<string, unknown>, number: string): Promise<boolean> => {
      let { error } = await supa.from("invoice_delivery_log").insert(row);
      if (error) ({ error } = await supa.from("invoice_delivery_log").insert(row));
      if (error) {
        console.error(`[send-invoices] invoice_delivery_log insert FAILED twice for ${number} (resend ${row.resend_id ?? "none"}): ${error.message}`);
        return false;
      }
      return true;
    };

    for (let invIndex = 0; invIndex < invs.length; invIndex++) {
      const inv = invs[invIndex];
      // Stop STARTING new invoices once the budget is spent. The invoices not
      // started are left exactly as they were (never claimed), so the next run
      // picks them up. Only the blanket sweep is time-boxed here; an explicit
      // person/collections send returns its per-invoice results regardless.
      if (isBlanketSweep && Date.now() - sweepStartedAt >= SWEEP_TIME_BUDGET_MS) {
        timeBudgetStopped = true;
        stoppedAtIndex = invIndex;
        console.warn(`[send-invoices] sweep time budget reached after ${invIndex} invoice(s); ${invs.length - invIndex} left for the next run`);
        break;
      }
      let reminderRestore: (() => Promise<string | null>) | null = null;
      let thrownRestoreError: string | undefined;
      try {
        // SWEEP ONLY: proof of an earlier send. A stale 'sending' or a 'failed'
        // row is retried only if no email for it was accepted by Resend since
        // its last claim. Covers a 'sent' write that failed after Resend
        // accepted the email (the row stays 'sending' with no delivered_at),
        // and an error raised after the send. Fails closed: if the log cannot
        // be read, the row is not sent this run.
        if (!isExplicit && (inv.delivery_status === "sending" || inv.delivery_status === "failed")) {
          const since = inv.last_delivery_attempted_at ?? new Date(Date.now() - 24 * 3600 * 1000).toISOString();
          const { data: logRows, error: logErr } = await supa.from("invoice_delivery_log")
            .select("resend_id,sent_at,error,sandbox").eq("invoice_id", inv.id).gte("sent_at", since).limit(50);
          if (logErr) {
            console.error(`[send-invoices] SWEEP SKIPPED ${inv.number}: cannot read invoice_delivery_log (${logErr.message})`);
            results.push({ number: inv.number, status: "skipped_log_unreadable", error: logErr.message }); failed++; continue;
          }
          const proof = (logRows ?? []).find((r: any) => r.resend_id && !r.error && r.sandbox !== true);
          if (proof) {
            const patch = (inv.delivery_status === "sending" || inv.pending_past_due_notice === true)
              ? { delivery_status: "sent", delivered_at: proof.sent_at, resend_id: proof.resend_id, pending_past_due_notice: false }
              : { delivery_status: "manual_delivery_required",
                  last_delivery_error: `An email for this invoice was accepted by Resend (${proof.resend_id}) after its last failed attempt. Not re-sent automatically; check before sending again.` };
            const { error: fixErr } = await supa.from("accounting_invoice").update(patch)
              .eq("id", inv.id).eq("delivery_status", inv.delivery_status);
            if (fixErr) console.error(`[send-invoices] could not record earlier send for ${inv.number}: ${fixErr.message}`);
            if (patch.delivery_status === "manual_delivery_required") await raiseParkAlert(inv, `Resend accepted an email for it (${proof.resend_id}) after its last failed attempt.`);
            results.push({ number: inv.number, status: "skipped_already_delivered", resend_id: proof.resend_id, state_write_error: fixErr?.message });
            continue;
          }
        }

        if (!isExplicit && (inv.delivery_attempts ?? 0) >= MAX_SWEEP_ATTEMPTS) {
          if (inv.pending_past_due_notice === true) {
            await parkPastDueNotice(inv, `${inv.delivery_attempts} attempts used (the last run may have stopped part way). Last error: ${inv.last_delivery_error ?? "none recorded"}.`);
            results.push({ number: inv.number, status: "attempt_cap_reached", past_due: true }); failed++; continue;
          }
          await parkForPerson(inv, `delivery attempt cap reached (${inv.delivery_attempts} attempts) — manual delivery required`,
            `${inv.delivery_attempts} automatic attempts used. Last error: ${inv.last_delivery_error ?? "none recorded"}.`);
          results.push({ number: inv.number, status: "attempt_cap_reached" }); failed++; continue;
        }

        // Reminder-only sends must not change delivery state. A past-due
        // notice sent with reminder:true is a real notice and keeps the normal
        // path (it writes 'sent' and clears the flag).
        // An overdue reminder is ALWAYS reminder-only: a queued late-fee notice
        // is refused below instead of being sent with this mode's words.
        const reminderOnly = isReminder && (overdueMode || inv.pending_past_due_notice !== true);

        // Snapshot for the restore, read immediately before the claim (the
        // row from the top of the request can be minutes old by now).
        let prior: any = inv;
        if (reminderOnly) {
          const { data: fresh, error: freshErr } = await supa.from("accounting_invoice")
            .select(overdueMode
              ? "delivery_status,delivery_attempts,last_delivery_attempted_at,delivered_at,resend_id,balance,status,due_date,is_soft_deleted,voided_at,pending_past_due_notice,last_delivery_error"
              : "delivery_status,delivery_attempts,last_delivery_attempted_at,delivered_at,resend_id")
            .eq("id", inv.id).maybeSingle();
          if (freshErr || !fresh) {
            console.error(`[send-invoices] reminder skipped for ${inv.number}: re-read failed (${freshErr?.message ?? "row not found"})`);
            results.push({ number: inv.number, status: "failed", reminder: true, error: `re-read failed: ${freshErr?.message ?? "row not found"}` });
            failed++; continue;
          }
          prior = fresh;
        }

        // OVERDUE REMINDER: decide from the row as it is NOW, before the claim,
        // so a refusal writes nothing at all. todayPT is the Pacific date.
        let overdueDays = 0;
        if (overdueMode) {
          const cur = { ...inv, ...prior };
          const elig = overdueReminderEligibility(cur, pacificDate(new Date()));
          if (!elig.ok) {
            results.push({ number: inv.number, status: "refused", reminder: true, overdue_reminder: true, code: elig.code, error: elig.reason });
            failed++; continue;
          }
          overdueDays = elig.daysPastDue;
          // The email prints these two; use the values just read, not the top-of-request copy.
          inv.balance = cur.balance; inv.due_date = cur.due_date;
        }

        // This call's own claim. The restore below matches on it, so it can
        // only ever undo this claim, never a later one.
        const claimStamp = new Date().toISOString();
        // Extra columns the restore update also writes. Only ever set (to the
        // last_delivery_error marker) when the log AND the alert both failed.
        let restoreExtra: Record<string, unknown> = {};

        // Puts the snapshot back. Never writes a not-delivered state over a
        // delivery that happened after the snapshot (e.g. the sweep sent it
        // between the re-read and the claim). Returns an error message or null.
        const restoreAfterReminder = async (): Promise<string | null> => {
          let target = prior.delivery_status ?? null;
          if (!DELIVERED_STATES.has(target)) {
            const { data: nowRow, error: nowErr } = await supa.from("accounting_invoice")
              .select("delivered_at,resend_id").eq("id", inv.id).maybeSingle();
            if (nowErr) {
              const msg = `reminder restore skipped for ${inv.number}: cannot re-read row (${nowErr.message})`;
              console.error(`[send-invoices] ${msg}`);
              return msg;
            }
            const deliveredSince = Boolean(nowRow?.delivered_at && nowRow?.resend_id)
              && (nowRow.delivered_at !== prior.delivered_at || nowRow.resend_id !== prior.resend_id);
            if (deliveredSince) target = "sent";
          }
          const { data: restored, error: restoreErr } = await supa.from("accounting_invoice").update({
            delivery_status: target,
            delivery_attempts: prior.delivery_attempts ?? null,
            last_delivery_attempted_at: prior.last_delivery_attempted_at ?? null,
            ...restoreExtra,
          }).eq("id", inv.id).eq("delivery_status", "sending").eq("last_delivery_attempted_at", claimStamp).select("id");
          if (restoreErr) {
            const msg = `reminder restore FAILED for ${inv.number}: ${restoreErr.message} (row left in 'sending')`;
            console.error(`[send-invoices] ${msg}`);
            return msg;
          }
          if (!restored || restored.length === 0) {
            console.warn(`[send-invoices] reminder restore for ${inv.number} matched no row: it changed after this claim; left as is`);
          }
          return null;
        };

        let claimQ = supa.from("accounting_invoice").update({
          delivery_status: "sending",
          delivery_attempts: isExplicit ? 1 : (inv.delivery_attempts ?? 0) + 1,
          last_delivery_attempted_at: claimStamp,
        }).eq("id", inv.id);
        if (isExplicit) claimQ = claimQ.or(`delivery_status.neq.sending,last_delivery_attempted_at.lt.${staleIso},last_delivery_attempted_at.is.null`);
        else claimQ = claimQ.or(`delivery_status.eq.queued,and(delivery_status.eq.sending,last_delivery_attempted_at.lt.${staleIso},${SWEEP_MAY_RETRY}),and(delivery_status.eq.failed,or(delivery_attempts.is.null,delivery_attempts.lt.5),${SWEEP_MAY_RETRY})`);
        const { data: claimed } = await claimQ.select("id");
        if (!claimed || claimed.length === 0) {
          results.push({ number: inv.number, status: "skipped_already_claimed", reason: "already sending (claimed by another run within the last 15 minutes)" });
          continue;
        }
        // Claimed: from here on a reminder-only send restores on every exit.
        // An overdue reminder retries a failed restore once before reporting it
        // (a second pass is harmless: it matches on this call's own claim, so if
        // the first pass did land, the second matches no row and changes nothing).
        if (reminderOnly) {
          reminderRestore = overdueMode
            ? async () => {
                const first = await restoreAfterReminder();
                if (!first) return null;
                console.warn(`[send-invoices] restore for ${inv.number} failed once, retrying: ${first}`);
                return await restoreAfterReminder();
              }
            : restoreAfterReminder;
        }

        // OVERDUE REMINDER, one email per invoice per Pacific day. Read AFTER the
        // claim: a concurrent request is stopped by the claim while this one is
        // in flight, and this one logs BEFORE it restores, so whoever claims next
        // sees its row. Fails closed (nothing sent) if the log cannot be read.
        if (overdueMode) {
          const dayWindow = new Date(Date.now() - 48 * 3600 * 1000).toISOString(); // covers any Pacific day
          const { data: dayRows, error: dayErr } = await supa.from("invoice_delivery_log")
            .select("sent_at,resend_id,error,sandbox").eq("invoice_id", inv.id).gte("sent_at", dayWindow).limit(50);
          const todayPT = pacificDate(new Date());
          let block = dayErr ? null : sameDayBlocker(dayRows as any, todayPT, effectiveSandbox);
          // Second signal (see _shared/overdueReminder.ts): real sends only. Fails closed.
          let signalErr: { message: string } | null = null;
          if (!dayErr && !block && !effectiveSandbox) {
            const { data: alertRows, error: aErr } = await supa.from("system_alert")
              .select("id").in("context_key", sameDayAlertKeys(inv.id, todayPT)).limit(1);
            if (aErr) signalErr = aErr;
            else block = unloggedSignalBlocker({
              alertExists: Array.isArray(alertRows) && alertRows.length > 0,
              lastDeliveryError: prior?.last_delivery_error ?? null, todayPT,
            });
          }
          const readErr = dayErr ?? signalErr;
          if (readErr || block) {
            if (readErr) console.error(`[send-invoices] overdue reminder NOT sent for ${inv.number}: cannot read the same-day record (${readErr.message})`);
            const restoreError = reminderRestore ? await reminderRestore() : null;
            results.push({
              number: inv.number, status: "refused", reminder: true, overdue_reminder: true,
              code: readErr ? "log_unreadable" : block!.code,
              error: readErr ? "Could not check whether an email for this invoice already went out today, so nothing was sent." : block!.reason,
              restore_error: restoreError ?? undefined,
            });
            failed++; continue;
          }
        }

        let path = inv.pdf_url ?? `${inv.id}.pdf`;
        try {
          const gen = await fetch(`${SUPA_URL}/functions/v1/render-invoice-pdf`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": `Bearer ${SVC}` },
            body: JSON.stringify({ invoice_id: inv.id }),
            signal: AbortSignal.timeout(RENDER_TIMEOUT_MS),
          });
          const gj = await gen.json();
          if (gj?.path) path = gj.path;
        } catch (renderErr) {
          // A TIMEOUT here is a hung render BEFORE Resend: treat it as a
          // definite not-sent so the request cannot run into the wall-clock
          // limit. It is thrown to the per-invoice catch, which restores a
          // reminder's state or marks the invoice a failed attempt (retried by
          // a later run). A non-timeout render error keeps the old fallback to
          // the stored PDF path.
          if (isTimeout(renderErr)) {
            throw new Error(`render-invoice-pdf timed out after ${RENDER_TIMEOUT_MS}ms (before Resend; not sent)`);
          }
          /* non-timeout: use stored path */
        }

        const dl = await supa.storage.from("invoices").download(path);
        if (dl.error || !dl.data) throw new Error("pdf download failed");
        const b64 = toBase64(new Uint8Array(await dl.data.arrayBuffer()));

        const pa = await fetchOne("payer_alias", inv.payer_alias_id);
        const prof = await fetchOne("billing_profile", inv.billing_profile_id);
        const res = await fetchOne("resident", inv.resident_id);
        const fac = await fetchOne("facility", inv.facility_id);

        // Non-blocking: an invoice without the arrears block is a worse invoice,
        // but one that fails to render is a delivery that never happens.
        const arrears = await loadArrearsBlock(supa, inv);

        const facilityName = (fac?.name ?? "").replace(/^#\d+\s*/, "").trim();
        const senderName = (fac?.facility_type === "bed_lease") ? "Sacramento Senior Care" : (facilityName || "Sacramento Senior Care");
        const fromHeader = `"${senderName.replace(/"/g, "")}" <${FROM_ADDRESS}>`;

        const stored = inv.delivery_email ? String(inv.delivery_email).trim() : "";
        const realTo = stored ? [stored]
          : (pa?.canonical === "sutter" ? ["S3vendorinvoices@sutterhealth.org"]
             : [prof?.billing_contact_email ?? prof?.payer_email ?? pa?.invoice_email ?? res?.responsible_party_email].filter(Boolean) as string[]);

        const noRecipient = realTo.length === 0;

        if (!effectiveSandbox && noRecipient) {
          if (reminderRestore) {
            const restoreError = await reminderRestore();
            results.push({ number: inv.number, status: "no_recipient", reminder: true, restore_error: restoreError ?? undefined }); failed++; continue;
          }
          await parkForPerson(inv, "no recipient email resolved", "No recipient email address resolved for it.");
          results.push({ number: inv.number, status: "no_recipient" }); failed++; continue;
        }

        // A reminder checks the address it would REALLY use. Here realTo can
        // differ from collections_invoice_recipient(): that RPC trims and skips
        // blank fields, this ?? chain stops at "" / "   " and does not trim,
        // and Sutter goes to a fixed address. Normal sends are unchanged.
        if (reminderRestore && !noRecipient && !realTo.every((a) => isSendableEmail(a))) {
          const restoreError = await reminderRestore();
          results.push({ number: inv.number, status: "bad_address", reminder: true, error: "recipient is not a plain email address", restore_error: restoreError ?? undefined });
          failed++; continue;
        }

        const to = effectiveSandbox ? BOOKKEEPING : realTo;
        const residentName = res ? `${res.first_name ?? ""} ${res.last_name ?? ""}`.trim() : "";
        const isPastDue = !overdueMode && inv.pending_past_due_notice === true;
        const overdueCopy = overdueMode
          ? overdueReminderCopy({ number: inv.number, residentName, dueDate: inv.due_date, daysPastDue: overdueDays })
          : null;

        const feeAmount = Number(prof?.late_fee_amount ?? 0);
        const graceDays = Number(prof?.grace_period_days ?? 5);
        const feeChargeable = Boolean(prof?.late_fee_enabled) && feeAmount > 0
          && Boolean(lateFeeFrom) && Boolean(inv.due_date)
          && String(inv.due_date).slice(0, 10) >= (lateFeeFrom as string);
        const feeAppliesAfter = feeChargeable && inv.due_date ? addDays(inv.due_date, graceDays) : null;

        const whenPhrase = daysUntilDue === null ? ""
          : daysUntilDue === 0 ? " — due today"
          : daysUntilDue === 1 ? " — due tomorrow"
          : ` — due in ${daysUntilDue} days`;

        const subject = (effectiveSandbox ? "[SANDBOX] " : "")
          + (isPastDue  ? `Past due: invoice ${inv.number} for ${residentName}`
           : overdueCopy ? overdueCopy.subject
           : isReminder ? `Reminder: invoice ${inv.number} for ${residentName}${whenPhrase}`
                        : `Invoice ${inv.number} — ${residentName}`);

        let payUrl: string | null = null;
        let hostedCheckout = false;
        try {
          const { data: llcRow } = await supa.from("llc").select("hosted_checkout_enabled").eq("llc_id", inv.llc_id).maybeSingle();
          if (llcRow?.hosted_checkout_enabled === true) {
            const payToken = await issuePayLinkToken(supa, inv);
            if (payToken) { payUrl = `${PAY_PORTAL_BASE}/pay/${payToken}`; hostedCheckout = true; }
          }
        } catch (hostedErr) {
          console.warn(`[send-invoices] hosted checkout skipped (non-blocking) for ${inv.number}: ${hostedErr}`);
        }

        if (!hostedCheckout) {
        try {
          const STRIPE = resolveStripeKey(inv.llc_id);
          if (STRIPE) {
            const needsLink = !inv.stripe_payment_url || Number(inv.stripe_link_amount) !== Number(inv.balance);
            if (!needsLink) payUrl = inv.stripe_payment_url;
            else {
              const stripeHeaders = { "Authorization": `Bearer ${STRIPE}`, "Content-Type": "application/x-www-form-urlencoded" };
              const priceBody = new URLSearchParams();
              priceBody.set("currency", "usd");
              priceBody.set("unit_amount", String(Math.round(Number(inv.balance) * 100)));
              priceBody.set("product_data[name]", `Invoice ${inv.number} — Amount Due`);
              const priceRes = await fetch("https://api.stripe.com/v1/prices", { method: "POST", headers: stripeHeaders, body: priceBody.toString(), signal: AbortSignal.timeout(STRIPE_TIMEOUT_MS) });
              const price = await priceRes.json();
              if (!priceRes.ok || !price?.id) throw new Error("stripe price: " + JSON.stringify(price));
              const linkBody = new URLSearchParams();
              linkBody.set("line_items[0][price]", price.id);
              linkBody.set("line_items[0][quantity]", "1");
              linkBody.set("payment_method_types[0]", "card");
              linkBody.set("payment_method_types[1]", "us_bank_account");
              linkBody.set("metadata[invoice_id]", inv.id);
              linkBody.set("metadata[invoice_number]", inv.number ?? "");
              linkBody.set("metadata[llc_id]", inv.llc_id ?? "");
              linkBody.set("metadata[resident_id]", inv.resident_id ?? "");
              const linkRes = await fetch("https://api.stripe.com/v1/payment_links", { method: "POST", headers: stripeHeaders, body: linkBody.toString(), signal: AbortSignal.timeout(STRIPE_TIMEOUT_MS) });
              const link = await linkRes.json();
              if (!linkRes.ok || !link?.url || !link?.id) throw new Error("stripe link: " + JSON.stringify(link));
              payUrl = link.url;
              await supa.from("accounting_invoice").update({
                stripe_payment_url: link.url, stripe_payment_link_id: link.id,
                stripe_link_amount: inv.balance, stripe_payment_status: "unpaid",
              }).eq("id", inv.id);
            }
          }
        } catch (stripeErr) {
          // A Stripe TIMEOUT before Resend is a definite not-sent (same rule as
          // the render timeout): rethrow so the per-invoice catch restores a
          // reminder or marks a failed attempt, rather than hanging the run.
          // A non-timeout Stripe error stays non-blocking — the invoice is sent
          // without an online-pay link, as before. TRADE-OFF (Leadership to
          // confirm): during a genuine Stripe outage a timeout will defer the
          // invoice (retried, then parked at the attempt cap) instead of
          // sending without a pay link; bounding the call was the explicit ask.
          if (isTimeout(stripeErr)) {
            throw new Error(`Stripe timed out after ${STRIPE_TIMEOUT_MS}ms (before Resend; not sent)`);
          }
          console.warn(`[send-invoices] Stripe link skipped (non-blocking) for ${inv.number}: ${stripeErr}`);
        }
        }

        const feeLine = (isReminder && !overdueMode && !isPastDue && daysUntilDue !== null && daysUntilDue <= 1 && feeChargeable)
          ? `<p style="color:#8a6d1f">Payment is due ${usDate(inv.due_date)}. A late fee of $${money(feeAmount)} applies to balances unpaid after ${usDate(feeAppliesAfter)}.</p>`
          : "";

        const opening = isPastDue
          ? `<p>Invoice <b>${inv.number}</b> for ${residentName} is now <b>past due</b>. It was due on ${usDate(inv.due_date)}.</p>`
            + `<p>A late fee has been applied to the account, and the updated invoice is attached. The amount now owing is <b>$${money(inv.balance ?? inv.total)}</b>.</p>`
            + `<p style="color:#666">If payment has already been sent, thank you — please contact us so we can apply it and review the fee.</p>`
          : overdueCopy
          ? overdueCopy.openingHtml
          : isReminder
          ? `<p>This is a friendly reminder that invoice <b>${inv.number}</b> for ${residentName} `
            + (daysUntilDue === null ? "is coming due"
               : daysUntilDue === 0 ? "is due today"
               : daysUntilDue === 1 ? "is due tomorrow"
               : `is due in ${daysUntilDue} days`)
            + `. A copy is attached for your convenience.</p>`
            + `<p style="color:#666">If you have already sent payment, thank you — please disregard this notice.</p>`
          : `<p>Please find attached invoice <b>${inv.number}</b> for ${residentName}.</p>`;

        const html =
          opening +
          `<p>Amount due: <b>$${money(inv.balance ?? inv.total)}</b> &middot; Due ${usDate(inv.due_date)}</p>` +
          feeLine +
          (payUrl ? `<p style="margin:18px 0;"><a href="${payUrl}" target="_blank" style="display:inline-block;background:#C9A24B;color:#ffffff;font-family:Arial,sans-serif;font-size:15px;font-weight:bold;text-decoration:none;padding:12px 28px;border-radius:6px;">Pay Online (card or bank)</a></p>` : "") +
          arrearsBlockHtml(arrears) +
          (effectiveSandbox ? `<hr><p style="color:#888">SANDBOX — in production this would go to: ${realTo.join(", ") || "(no email on file)"}</p>` : "");

        const payload: any = {
          from: fromHeader, to, subject, html,
          attachments: [{ filename: `invoice-${inv.number}.pdf`, content: b64 }],
        };
        if (!effectiveSandbox) payload.bcc = BOOKKEEPING;

        // OUTCOME UNKNOWN = Resend may have accepted the email: a network
        // error, abort or timeout; any 5xx or 408; a 2xx without a readable
        // id; a non-2xx we cannot read; an idempotency conflict. Never marked
        // 'failed' (the sweep would retry it), always handed to a person with
        // one alert. Only a readable 4xx Resend error is a definite failure.
        //
        // Idempotency-Key: an automatic retry of the same send reuses the key,
        // so if an earlier attempt was accepted Resend does not send it again
        // (expiry and replay behavior are not verified from here; any conflict
        // is outcome unknown). A person's send gets a fresh key every request.
        const idemKey = await keyFor(inv, isPastDue, effectiveSandbox);
        let status: number | null = null;
        let sj: any = null;
        let thrown: string | undefined;
        try {
          const send = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: { "Authorization": `Bearer ${RESEND}`, "Content-Type": "application/json", "Idempotency-Key": idemKey },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
          });
          status = send.status;
          let raw: string | null = null;
          try { raw = await send.text(); } catch (_) { raw = null; }
          try { sj = raw == null ? null : JSON.parse(raw); } catch (_) { sj = null; }
        } catch (netErr) {
          status = null;
          thrown = String(netErr).slice(0, 200);
        }
        const outcome = classifyResendReply(status, sj, thrown);
        const resendId = outcome.kind === "accepted" ? outcome.id : null;
        const unknownOutcome = outcome.kind === "unknown" ? outcome.reason : null;

        const logged = await writeDeliveryLog({
          invoice_id: inv.id, invoice_number: inv.number, resend_id: resendId,
          recipients: to, sandbox: effectiveSandbox, forced_real: forceReal,
          sent_by_email: actorEmail, sent_by_id: actorId, caller_source: actorSource,
          error: outcome.kind === "accepted" ? null
            : outcome.kind === "unknown" ? `outcome unknown: ${outcome.reason}`.slice(0, 500)
            : outcome.reason,
        }, inv.number);

        // OVERDUE REMINDER, log write failed after Resend accepted the email (or
        // may have): leave the second same-day signal NOW, before the restore, so
        // the marker fallback can ride on the restore's own update. Real sends only.
        let guardSignal: "log" | "alert" | "invoice_marker" | "none" | "not_needed" = "log";
        if (overdueMode && !logged) {
          if (effectiveSandbox || outcome.kind === "failed") {
            guardSignal = "not_needed"; // a sandbox copy goes to bookkeeping; a definite failure sent nothing
          } else {
            const todayPT = pacificDate(new Date());
            const alertKey = unknownOutcome ? reminderUnknownContextKey(inv.id, todayPT) : unloggedAlertKey(inv.id, todayPT);
            const raised = await raiseOpenBillingAlert(supa, {
              alertType: unknownOutcome ? "reminder_outcome_unknown" : "overdue_reminder_not_recorded",
              contextKey: alertKey, dedupeScope: "any",
              title: unknownOutcome
                ? `Reminder outcome unknown — invoice ${inv.number}`
                : `Overdue reminder sent but not recorded — invoice ${inv.number}`,
              description: unknownOutcome
                ? `An overdue reminder for invoice ${inv.number} was sent to Resend but the outcome could not be read (${unknownOutcome}) and the delivery log could not be written. Check Resend before sending another reminder for it today.`
                : `An overdue reminder for invoice ${inv.number} was accepted by Resend (${resendId}) but the delivery log could not be written. Do not send another reminder for it today. Check invoice_delivery_log and Resend.`,
              triggeredByAction: "send-invoices", invoice: inv,
            });
            if (raised === "error") {
              restoreExtra = { last_delivery_error: unloggedMarker(todayPT, resendId) };
              guardSignal = "invoice_marker";
            } else guardSignal = "alert";
            console.error(`[send-invoices] OVERDUE REMINDER ${inv.number}: delivery log write failed; same-day signal = ${guardSignal} (resend ${resendId ?? "unknown"})`);
          }
        }

        if (unknownOutcome) {
          console.error(`[send-invoices] OUTCOME UNKNOWN for ${inv.number}: ${unknownOutcome}`);
          if (reminderRestore) {
            // A reminder with an unknown outcome does NOT park the invoice (its
            // own delivery state is restored), but it must not alert nobody:
            // one open billing alert per invoice per Pacific day. The same
            // context_key is used by send-collections-reminders, so a reminder
            // driven by the collections run dedupes to one alert either way.
            const restoreError = await reminderRestore();
            if (!(overdueMode && !logged && !effectiveSandbox)) await raiseOpenBillingAlert(supa, {
              alertType: "reminder_outcome_unknown",
              contextKey: reminderUnknownContextKey(inv.id, pacificDate(new Date())),
              title: `Reminder outcome unknown — invoice ${inv.number}`,
              description: `A payment reminder for invoice ${inv.number} was sent to Resend but the outcome could not be read, so it is not known whether the payer received it (${unknownOutcome}). The invoice's own delivery state was left unchanged. Check Resend before sending another reminder for it today.`,
              triggeredByAction: "send-invoices",
              invoice: inv,
            });
            results.push({ number: inv.number, status: "outcome_unknown", reminder: true, error: unknownOutcome, restore_error: restoreError ?? undefined, unlogged: (overdueMode && !logged) || undefined, guard_signal: overdueMode && !logged ? guardSignal : undefined });
            failed++; continue;
          }
          await parkForPerson(inv,
            `Outcome unknown: ${unknownOutcome}. Resend may have accepted it; check before resending.`,
            `Outcome unknown: ${unknownOutcome}. Check Resend before resending.`);
          results.push({ number: inv.number, status: "outcome_unknown", error: unknownOutcome });
          failed++; continue;
        }

        if (outcome.kind === "failed") throw new Error(outcome.reason);

        if (noRecipient) {
          if (reminderRestore) {
            const restoreError = await reminderRestore();
            results.push({ number: inv.number, status: "no_recipient", reminder: true, note: "sandbox preview sent to bookkeeping", resend_id: resendId, restore_error: restoreError ?? undefined });
            failed++; continue;
          }
          await parkForPerson(inv, "no recipient email resolved", "No recipient email address resolved for it (a sandbox preview went to bookkeeping).");
          results.push({ number: inv.number, status: "no_recipient", note: "sandbox preview sent to bookkeeping; parked for manual delivery", resend_id: resendId });
          failed++; continue;
        }

        if (isReminder && !isPastDue) {
          const restoreError = reminderRestore ? await reminderRestore() : null;
          results.push({ number: inv.number, status: "sent", reminder: true, overdue_reminder: overdueMode || undefined, days_past_due: overdueMode ? overdueDays : undefined, arrears: Boolean(arrears) || undefined, from: fromHeader, to, resend_id: resendId, restore_error: restoreError ?? undefined,
            // The email went out but no delivery-log row exists for it (overdue mode only).
            unlogged: (overdueMode && !logged) || undefined, guard_signal: overdueMode && !logged ? guardSignal : undefined });
        } else {
          const { error: sentErr } = await supa.from("accounting_invoice").update({
            delivery_status: "sent", delivered_at: new Date().toISOString(),
            resend_id: resendId, pending_past_due_notice: false,
          }).eq("id", inv.id);
          // The email has gone. If recording that fails, the row stays
          // 'sending' with no delivered_at; the sweep will not re-send it
          // because invoice_delivery_log holds this accepted send (see the
          // proof check above). Report it loudly so a person can fix the row.
          if (sentErr) {
            console.error(`[send-invoices] EMAIL SENT BUT NOT RECORDED for ${inv.number} (resend ${resendId}): ${sentErr.message}`);
            if (!logged) {
              // Neither record exists, so nothing would stop a re-send.
              const manualErr = await parkForPerson(inv,
                `Accepted by Resend ${resendId}; record writes failed. Do not resend.`,
                `Resend accepted it (${resendId}) but neither the delivery log nor the invoice could be updated. Do not resend.`);
              if (manualErr) console.error(`[send-invoices] EMAIL SENT, NOTHING RECORDED, AND THE manual_delivery_required WRITE FAILED for ${inv.number} (resend ${resendId}): ${manualErr}. A later sweep may send it again; fix this row by hand.`);
            }
          }
          results.push({ number: inv.number, status: "sent", past_due: isPastDue || undefined, arrears: Boolean(arrears) || undefined, from: fromHeader, to, bcc: (!effectiveSandbox ? BOOKKEEPING : null), resend_id: resendId, state_write_error: sentErr?.message });
        }
        sent++;
      } catch (err) {
        try {
          if (reminderRestore) {
            // A failed reminder is not a failed invoice delivery: put the
            // status back so the sweep does not retry it with invoice wording.
            // The error is kept in invoice_delivery_log / the caller's log.
            const restoreError = await reminderRestore();
            // An overdue reminder reports one entry per invoice, so the browser
            // (which reads the first) cannot miss the restore failure.
            if (restoreError && overdueMode) thrownRestoreError = restoreError;
            else if (restoreError) results.push({ number: inv.number, status: "restore_failed", reminder: true, restore_error: restoreError });
          } else if (!isExplicit && (inv.delivery_attempts ?? 0) + 1 >= MAX_SWEEP_ATTEMPTS) {
            // The last automatic attempt: hand it to a person instead of
            // leaving it 'failed' at the cap, where the sweep never looks.
            const detail = `${(inv.delivery_attempts ?? 0) + 1} attempts failed. Last error: ${String(err).slice(0, 300)}`;
            if (inv.pending_past_due_notice === true) await parkPastDueNotice(inv, detail);
            else await parkForPerson(inv, `delivery attempt cap reached — ${detail}`, detail);
          } else {
            const { error: failErr } = await supa.from("accounting_invoice").update({
              delivery_status: "failed", last_delivery_error: String(err).slice(0, 500),
            }).eq("id", inv.id);
            if (failErr) console.error(`[send-invoices] could not mark ${inv.number} failed: ${failErr.message}`);
          }
        } catch (updErr) {
          console.warn(`[send-invoices] failed to mark invoice ${inv.number} as failed: ${updErr}`);
        }
        results.push({ number: inv.number, status: "failed", error: String(err), restore_error: thrownRestoreError });
        failed++;
      }
    }

    return json({ ok: true, sandbox, force_real: forceReal, reminder: isReminder, overdue_reminder: overdueMode || undefined, actor_source: actorSource, sent_by_email: actorEmail, sent, failed,
      time_budget_stopped: timeBudgetStopped || undefined,
      left_unstarted: timeBudgetStopped ? invs.length - stoppedAtIndex : undefined,
      results });
  } catch (err) {
    return json({ ok: false, error: String(err) }, 500);
  }
});
