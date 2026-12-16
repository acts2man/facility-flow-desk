// send-collections-reminders
//
// WHO COUNTS AS "EMAILED"
// Was: delivery_status <> 'manual_delivered'. That records how ONE copy of the
// invoice happened to go out, not whether we can reach the payer. Candy French
// is CEPS with sacam6@cepsonline.org on file and her invoice was stamped
// manual_delivered — she and four others would have been skipped entirely.
// Now: a payer is emailed when an address actually resolves. The hand-delivered
// lane is for people we genuinely cannot email, which is what it was always for.
//
// LADDER: 7 and 1 days. A payer with a clean record (3+ invoices, never late,
// nothing past due) gets the 1-day only — four emails a month to someone who
// always pays teaches them to stop reading any of them.
//
// BATCHING: hard cap per run, idempotent. Each invoice costs a PDF render, a
// download, sometimes a Stripe call and a Resend call; seventy-five in one pass
// blows the 120s cron timeout and dies part way with no record of where.
//
// MALFORMED ADDRESSES: an invoice whose resolved address is not a plain
// address, or that already failed today on Resend's "Invalid `to` field", is
// skipped (skipped_bad_email) instead of being retried on every 10-minute run.
// It is tried again on the next work date, so fixing the address is enough.
//
// NEVER TWICE IN A DAY: a 'claimed' row is written for every invoice BEFORE
// send-invoices is called, then updated with the outcome. If the claim write
// fails, nothing is sent. If send-invoices times out, answers non-JSON or
// non-2xx, the outcome is unknown and the claims stay: nothing is retried
// automatically that day. Only 'failed' (the email was not sent) is retried,
// at most MAX_FAILED_PER_DAY times. If today's log cannot be read, nothing
// is sent.
//
// WHO MAY CALL (added 2026-11-30): only this function's own service key or a
// signed-in login in one of five roles; everyone else, the anon key included,
// gets 401 before anything runs. See ../_shared/collectionsReminderAuth.ts.
// FIRED_BY: system_cron for the service key, the login's email otherwise. A
// token that merely claims service_role (the vault key) is refused, not accepted.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { claimYieldsTo, isSendableEmail, malformedAddressInvoiceIds } from "../_shared/collectionsReminderGuards.ts";
import { bearerToken, decideCollectionsReminderCaller, NOT_ALLOWED_BODY, type CallerCheck } from "../_shared/collectionsReminderAuth.ts";
import { raiseOpenBillingAlert, billingAlertExists, reminderUnknownContextKey } from "../_shared/billingAlerts.ts";
import { pacificDate } from "../_shared/resendOutcome.ts";
import { readAutoSendPause } from "../_shared/invoiceAutoSendPause.ts";

// A claim left in 'claimed' this long with no resend_id means a run stopped
// part way (timeout, crash, or an unclear answer from send-invoices). It MAY
// or may not have emailed, so it is never retried automatically; it is
// surfaced as an alert so a person checks invoice_delivery_log.
const STUCK_CLAIM_MINUTES = 30;
// Upper age bound for the stuck-claim scan. The claim row keeps its 'claimed'
// status for the one-claim-per-day index, so without an upper bound the scan
// would re-raise the alert forever. Two days covers "found the next morning"
// while letting the alert settle once the day is well past.
const STUCK_CLAIM_MAX_AGE_DAYS = 2;
// How long the collections run waits on send-invoices before calling it UNKNOWN.
const SEND_INVOICES_TIMEOUT_MS = 120_000;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json", ...corsHeaders } });

const MAX_PER_RUN = 10;
const MAX_FAILED_PER_DAY = 3;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json().catch(() => ({}));
    const SUPA_URL = Deno.env.get("SUPABASE_URL")!;
    const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supa = createClient(SUPA_URL, SVC);

    // ── CALLER GATE ────────────────────────────────────────────────────────────────────────────────────
    // Enforced, no log-only mode. Nothing below this block runs for a refused caller: no read of an invoice, no claim or
    // dry-run log row, no stuck-claim alert, no call to send-invoices. Rules and the reason this exists:
    // ../_shared/collectionsReminderAuth.ts. Three credentials only: body.cron_token equal to CRON_TOKEN, a Bearer equal to SVC, or an allowed signed-in login.
    // No unverified JWT claim is ever accepted (the old "service_role claim => system_cron" label is gone with it).
    const gate = await decideCollectionsReminderCaller({
      bearer: bearerToken(req.headers.get("Authorization")),
      cronToken: (body as any)?.cron_token,
      configuredCronToken: Deno.env.get("CRON_TOKEN") ?? "",
      anonKey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
      serviceKey: SVC,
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
        return { active: prof?.is_active === true, bannedUntil: (u.user as { banned_until?: string | null }).banned_until ?? null, roles, email: email || null };
      },
    });
    if (!gate.ok) {
      // The reason only: never a token, an address or an invoice id.
      console.warn(`[send-collections-reminders] REFUSED caller: ${gate.reason}`);
      return json(NOT_ALLOWED_BODY, 401);
    }
    const firedBy = gate.via === "signed_in_user" ? (gate.email ?? "unresolved") : "system_cron";

    // KILL SWITCH (app_config invoice_auto_send_paused), read FIRST, before any claim, scan or send. It stops every REAL run,
    // whoever started it; a dry run sends nothing and still answers. Fails closed: an unreadable or missing switch counts as paused.
    // A run started by a signed-in person is stopped too (changed 2026-12-15): this function sends through send-invoices with the
    // SERVICE key, which send-invoices treats as automatic and refuses while paused. Letting the person's run go on only wrote
    // 'claimed' rows that blocked the day's reminder and raised "outcome unknown" alerts for emails that were never sent.
    // A person can still send one reminder from the invoice itself (send-invoices, signed in as them), which the switch never blocks.
    {
      const realRunRequested = (body as any).dry_run === false;
      if (realRunRequested) {
        const pause = await readAutoSendPause(supa);
        if (pause.paused) {
          const startedByPerson = firedBy.includes("@");
          console.warn(`[send-collections-reminders] run NOT started: auto-send paused (${pause.reason}: ${pause.detail})`);
          return json({ ok: true, skipped: "auto_send_paused", reason: pause.reason, sent: 0,
            note: startedByPerson
              ? "Automatic invoice sending is paused, so this batch run sent nothing and claimed nothing. An executive director or app manager turns sending back on; a single reminder can still be sent from the invoice."
              : undefined });
        }
      }
    }

    // START OF RUN: surface reminder claims stuck in 'claimed' with no outcome
    // (>30 min, no resend_id). One deduped alert per row (context_key carries
    // the log row id), raised for real rows only (dry_run = false). This never
    // blocks the run: a failed scan is logged and the run continues. No cron is
    // added — the 10-minute collections run is the cadence. (Mirrors the
    // read-only scripts/check-stuck-reminder-claims.sql query.)
    try {
      const stuckBefore = new Date(Date.now() - STUCK_CLAIM_MINUTES * 60 * 1000).toISOString();
      const stuckAfter = new Date(Date.now() - STUCK_CLAIM_MAX_AGE_DAYS * 24 * 60 * 60 * 1000).toISOString();
      const { data: stuckRows, error: stuckErr } = await supa.from("collections_reminder_log")
        .select("id,invoice_id,invoice_number,work_date,created_at")
        .eq("dry_run", false).eq("status", "claimed").is("resend_id", null)
        .lt("created_at", stuckBefore).gte("created_at", stuckAfter).limit(200);
      if (stuckErr) {
        console.error(`[send-collections-reminders] stuck-claim scan failed (run continues): ${stuckErr.message}`);
      } else {
        for (const row of (stuckRows ?? []) as any[]) {
          if (!row.invoice_id) continue;
          // One incident can already have a reminder_outcome_unknown alert for
          // the same invoice + day (the send-invoices call answered UNKNOWN and
          // left the claim stuck). If so, don't add a second alert for it.
          if (row.work_date && await billingAlertExists(supa, reminderUnknownContextKey(row.invoice_id, row.work_date), "any")) continue;
          await raiseOpenBillingAlert(supa, {
            alertType: "collections_reminder_stuck_claimed",
            // dedupe against open OR resolved: once a person resolves it, it must
            // not come back on the next 10-minute run (the claim row stays
            // 'claimed' on purpose, to hold the one-claim-per-day index).
            dedupeScope: "any",
            contextKey: `collections_reminder_stuck_claimed_${row.id}`,
            title: `Collections reminder claim stuck — invoice ${row.invoice_number ?? row.invoice_id}`,
            description: `A collections reminder for invoice ${row.invoice_number ?? row.invoice_id} was claimed (work date ${row.work_date}) but never recorded an outcome, so it is not known whether the payer was emailed. It is not retried automatically. Check invoice_delivery_log for this invoice before sending the reminder by hand.`,
            triggeredByAction: "send-collections-reminders",
            invoice: { id: row.invoice_id },
          });
        }
      }
    } catch (scanErr) {
      console.error(`[send-collections-reminders] stuck-claim scan threw (run continues): ${String(scanErr)}`);
    }

    const dryRun    = (body as any).dry_run !== false;
    // force_real is honoured only for a caller that passed the gate above (every caller reaching this line has).
    const forceReal = gate.ok === true && (body as any).force_real === true;
    const trigger   = (body as any).trigger ?? (firedBy === "system_cron" ? "auto" : "manual");
    // Hard cap at MAX_PER_RUN (10). A bigger batch means a longer single
    // send-invoices call, which risks the edge-function request window; the
    // ladder continues on the next run, so there is no reason to allow more.
    const maxPerRun = Number((body as any).max_per_run) > 0
      ? Math.min(Number((body as any).max_per_run), MAX_PER_RUN) : MAX_PER_RUN;

    const workDate = (body as any).work_date
      ?? new Date(new Date().toLocaleString("en-US", { timeZone: "America/Los_Angeles" }))
           .toISOString().slice(0, 10);

    const { data: cads, error: cadErr } = await supa
      .from("collections_cadence")
      .select("track,pre_due_days,pre_due_days_reliable,pre_due_auto_send,pre_due_auto_send_from,enabled")
      .eq("enabled", true);
    if (cadErr) return json({ ok: false, error: cadErr.message }, 500);

    const allOffsets = new Set<number>();
    const ladderByTrack = new Map<string, { full: number[]; reliable: number[] }>();
    for (const c of cads ?? []) {
      if (!Array.isArray(c.pre_due_days)) continue;
      if (trigger === "auto") {
        if (!c.pre_due_auto_send) continue;
        if (!c.pre_due_auto_send_from) continue;
        if (workDate < c.pre_due_auto_send_from) continue;
      }
      const full = (c.pre_due_days ?? []).map(Number);
      const reliable = Array.isArray(c.pre_due_days_reliable) ? c.pre_due_days_reliable.map(Number) : full;
      ladderByTrack.set(c.track, { full, reliable });
      for (const n of full) allOffsets.add(n);
      for (const n of reliable) allOffsets.add(n);
    }
    if (ladderByTrack.size === 0) {
      return json({ ok: true, work_date: workDate, trigger, note: "no active pre-due ladder for this date", remaining: 0 });
    }

    const trackList = [...ladderByTrack.keys()];
    const { data: payers } = await supa
      .from("payer_alias").select("id,collections_track").in("collections_track", trackList);
    const trackOf = new Map((payers ?? []).map((p: any) => [p.id, p.collections_track]));
    const payerIds = [...trackOf.keys()];
    if (payerIds.length === 0) return json({ ok: true, work_date: workDate, remaining: 0 });

    const offsets = [...allOffsets];
    const dueDates = offsets.map(n => {
      const d = new Date(workDate + "T00:00:00Z");
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    });

    // NOTE: no delivery_status filter here. Reachability is decided per invoice
    // by collections_invoice_recipient() below.
    const { data: invs, error: invErr } = await supa
      .from("accounting_invoice")
      .select("id,number,balance,due_date,delivery_status,collections_hold_until,status,is_soft_deleted,voided_at,payer_alias_id,billing_profile_id")
      .in("payer_alias_id", payerIds)
      .in("due_date", dueDates)
      .gt("balance", 0)
      .not("status", "in", "(paid,void)")
      .is("voided_at", null);
    if (invErr) return json({ ok: false, error: invErr.message }, 500);

    // TODAY'S LOG DECIDES WHAT IS NEVER SENT AGAIN. Any real (non-dry-run)
    // row for an invoice today other than 'failed' is final for the day:
    // 'claimed' (written BEFORE the send; outcome unknown if it is still
    // there), 'sent', 'no_recipient', 'bad_address', 'no_result',
    // 'skipped_*'. Only 'failed' (send-invoices said the email was not sent)
    // is retried, at most MAX_FAILED_PER_DAY times. If this read fails we
    // send nothing: an empty answer would make every invoice look unsent.
    const { data: todayRows, error: todayErr } = await supa
      .from("collections_reminder_log")
      .select("invoice_id,status,error")
      .eq("work_date", workDate).eq("dry_run", false);
    if (todayErr) {
      console.error(`[send-collections-reminders] NOTHING SENT: cannot read collections_reminder_log: ${todayErr.message}`);
      return json({ ok: false, work_date: workDate, error: `cannot read collections_reminder_log: ${todayErr.message}`, note: "nothing sent" }, 500);
    }
    const done = new Set<string>();
    const failedCount = new Map<string, number>();
    for (const r of (todayRows ?? []) as any[]) {
      if (!r.invoice_id) continue;
      if (r.status === "failed") failedCount.set(r.invoice_id, (failedCount.get(r.invoice_id) ?? 0) + 1);
      else done.add(r.invoice_id);
    }
    const badAddressToday = malformedAddressInvoiceIds(todayRows as any);

    const offsetOf = (dueDate: string) => {
      const a = new Date(dueDate + "T00:00:00Z").getTime();
      const b = new Date(workDate + "T00:00:00Z").getTime();
      return Math.round((a - b) / 86400000);
    };

    const candidates = (invs ?? []).filter(i =>
      !i.is_soft_deleted && !done.has(i.id) && (failedCount.get(i.id) ?? 0) < MAX_FAILED_PER_DAY &&
      (!i.collections_hold_until || i.collections_hold_until <= workDate)
    );

    const reliableCache = new Map<string, boolean>();
    const isReliable = async (bpId: string | null): Promise<boolean> => {
      if (!bpId) return false;
      if (reliableCache.has(bpId)) return reliableCache.get(bpId)!;
      const { data } = await supa.rpc("collections_payer_is_reliable", { p_billing_profile_id: bpId });
      const v = data === true;
      reliableCache.set(bpId, v);
      return v;
    };

    const eligible: any[] = [];
    let skippedReliable = 0, skippedNoEmail = 0, skippedBadEmail = 0;
    for (const inv of candidates) {
      const track = trackOf.get(inv.payer_alias_id);
      const ladder = ladderByTrack.get(track as string);
      if (!ladder) continue;

      // Already failed today on a malformed address: retrying cannot succeed.
      if (badAddressToday.has(inv.id)) { skippedBadEmail++; continue; }

      // Can we actually reach this payer? A missing address is the ONLY reason
      // to leave someone out of the emailed lane.
      const { data: recipient } = await supa.rpc("collections_invoice_recipient", { p_invoice_id: inv.id });
      if (!recipient) { skippedNoEmail++; continue; }
      if (!isSendableEmail(recipient)) { skippedBadEmail++; continue; }

      const n = offsetOf(inv.due_date);
      const reliable = await isReliable(inv.billing_profile_id);
      const rungs = reliable ? ladder.reliable : ladder.full;
      if (rungs.includes(n)) eligible.push(inv);
      else if (reliable) skippedReliable++;
    }

    if (eligible.length === 0) {
      return json({ ok: true, work_date: workDate, trigger, dry_run: dryRun, remaining: 0,
        skipped_reliable: skippedReliable, skipped_no_email: skippedNoEmail, skipped_bad_email: skippedBadEmail,
        note: "nothing left to send today" });
    }

    if (dryRun) {
      const rows = eligible.map(i => ({
        work_date: workDate, days_offset: offsetOf(i.due_date), track: "private_pay",
        invoice_id: i.id, invoice_number: i.number, amount: i.balance,
        trigger, dry_run: true, status: "would_send", fired_by: firedBy,
      }));
      await supa.from("collections_reminder_log").insert(rows);
      return json({
        ok: true, work_date: workDate, trigger, dry_run: true,
        candidates: eligible.length, skipped_reliable: skippedReliable, skipped_no_email: skippedNoEmail, skipped_bad_email: skippedBadEmail,
        total_amount: eligible.reduce((s, i) => s + Number(i.balance ?? 0), 0),
        by_offset: offsets.map(n => ({ days_before_due: n, count: eligible.filter(i => offsetOf(i.due_date) === n).length })),
        note: "dry run - nothing sent.",
      });
    }

    const firstOffset = offsetOf(eligible[0].due_date);
    const slice = eligible.filter(i => offsetOf(i.due_date) === firstOffset).slice(0, maxPerRun);

    // 1) CLAIM before sending: one 'claimed' row per invoice, one insert at a
    //    time so a clash on one invoice does not block the others.
    //    - Unique violation (23505, index crl_one_claim_per_day): another run
    //      already claimed it today. Send nothing for that invoice.
    //    - Any other insert error: stop. Nothing is sent; claims already
    //      written in this run are set back to 'failed' (retryable, since no
    //      email went out). If that write fails they stay 'claimed' (final).
    //    - Without the index (before the migration lands) a post-claim check
    //      looks for another 'claimed'/'sent' row for the invoice today. This
    //      run backs off only if that claim is OLDER (claimYieldsTo: earlier
    //      created_at, then smaller id), so when two runs see each other's
    //      claim exactly one keeps going and the day's reminder is not lost.
    //      This narrows the double-send window but does not close it; only
    //      the index does.
    const claimRowFor = (inv: any) => ({
      work_date: workDate, days_offset: firstOffset, track: "private_pay",
      invoice_id: inv.id, invoice_number: inv.number, amount: inv.balance,
      trigger, dry_run: false, status: "claimed", fired_by: firedBy,
    });
    const claimIdOf = new Map<string, string>();
    const claimCreatedAt = new Map<string, string | null>();
    let skippedClaimedElsewhere = 0;
    for (const inv of slice) {
      const { data: ins, error: insErr } = await supa
        .from("collections_reminder_log").insert(claimRowFor(inv)).select("id,invoice_id,created_at");
      if (insErr && insErr.code === "23505") { skippedClaimedElsewhere++; continue; }
      if (insErr || !ins || ins.length !== 1) {
        const msg = insErr?.message ?? `claim insert returned ${ins?.length ?? 0} rows`;
        console.error(`[send-collections-reminders] NOTHING SENT: could not write claim row for ${inv.number}: ${msg}`);
        if (claimIdOf.size > 0) {
          const { error: abortErr } = await supa.from("collections_reminder_log")
            .update({ status: "failed", error: `batch stopped before sending: ${msg}`.slice(0, 500) })
            .in("id", [...claimIdOf.values()]);
          if (abortErr) console.error(`[send-collections-reminders] could not release claims after the stop (they stay 'claimed', not retried today): ${abortErr.message}`);
        }
        return json({ ok: false, work_date: workDate, error: `could not write claim rows: ${msg}`,
          note: "nothing sent. Fix collections_reminder_log before the next run." }, 500);
      }
      claimIdOf.set(inv.id, ins[0].id);
      claimCreatedAt.set(inv.id, (ins[0] as any).created_at ?? null);
    }

    if (claimIdOf.size > 0) {
      const { data: others, error: othersErr } = await supa.from("collections_reminder_log")
        .select("id,invoice_id,status,created_at")
        .eq("work_date", workDate).eq("dry_run", false)
        .in("invoice_id", [...claimIdOf.keys()])
        .in("status", ["claimed", "sent"]);
      if (othersErr) {
        console.error(`[send-collections-reminders] NOTHING SENT: post-claim check failed: ${othersErr.message}`);
        return json({ ok: false, work_date: workDate, error: `post-claim check failed: ${othersErr.message}`,
          note: "nothing sent; this run's claims stay 'claimed' (not retried today)." }, 500);
      }
      for (const o of (others ?? []) as any[]) {
        const mine = claimIdOf.get(o.invoice_id);
        if (!mine || o.id === mine) continue;
        // A 'sent' row is final whatever its age; a 'claimed' row wins only if older.
        if (o.status === "claimed" && !claimYieldsTo({ id: mine, created_at: claimCreatedAt.get(o.invoice_id) ?? null }, { id: o.id, created_at: o.created_at ?? null })) continue;
        const { error: backErr } = await supa.from("collections_reminder_log")
          .update({ status: "skipped_already_claimed", error: "another run claimed this invoice today" })
          .eq("id", mine);
        if (backErr) console.error(`[send-collections-reminders] could not mark back-off for invoice ${o.invoice_id}: ${backErr.message}`);
        claimIdOf.delete(o.invoice_id);
        skippedClaimedElsewhere++;
      }
    }

    const toSend = slice.filter((inv) => claimIdOf.has(inv.id));
    if (toSend.length === 0) {
      return json({ ok: true, work_date: workDate, trigger, dry_run: false, days_until_due: firstOffset,
        sent: 0, failed: 0, skipped_claimed_elsewhere: skippedClaimedElsewhere,
        note: "every invoice in this batch was claimed by another run" });
    }

    // 2) SEND. Timeout, non-JSON or a non-2xx answer = outcome unknown: the
    //    emails may have gone. The claim rows stay 'claimed', so no later run
    //    today sends them again. A person checks invoice_delivery_log.
    let rj: any = null;
    let unknownOutcome: string | null = null;
    try {
      const resp = await fetch(`${SUPA_URL}/functions/v1/send-invoices`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${SVC}` },
        body: JSON.stringify({
          invoice_ids: toSend.map(s => s.id),
          force_real: forceReal, reminder: true, days_until_due: firstOffset,
        }),
        // Bound the call: a hung send-invoices must not run this request into the
        // edge-function window. A timeout (DOMException "TimeoutError") is caught
        // below as outcome UNKNOWN — the claims stay 'claimed', so nothing is
        // re-sent today; a person checks invoice_delivery_log.
        signal: AbortSignal.timeout(SEND_INVOICES_TIMEOUT_MS),
      });
      const text = await resp.text();
      try { rj = JSON.parse(text); } catch (_) { rj = null; }
      if (!resp.ok || !rj || !Array.isArray(rj.results)) {
        unknownOutcome = `send-invoices answered HTTP ${resp.status}: ${(rj?.error ?? text ?? "").toString().slice(0, 300)}`;
      }
    } catch (err) {
      unknownOutcome = `send-invoices call failed: ${String(err).slice(0, 300)}`;
    }

    // The switch turned on between our check and the send: send-invoices answered clearly that it sent NOTHING. That is a known
    // outcome, not an unknown one. Release this run's claims (status 'skipped_paused' is outside the one-claim-per-day index), so the
    // day's reminder can still go once sending is turned back on, and raise no "outcome unknown" alert.
    if (unknownOutcome && rj && rj.skipped === "auto_send_paused") {
      const { error: relErr } = await supa.from("collections_reminder_log")
        .update({ status: "skipped_paused", error: "automatic sending was paused; nothing was sent" })
        .in("id", [...claimIdOf.values()]);
      if (relErr) {
        console.error(`[send-collections-reminders] auto-send paused mid-run; could not release claims (they stay 'claimed'): ${relErr.message}`);
      } else {
        console.warn(`[send-collections-reminders] auto-send paused mid-run: nothing sent, ${claimIdOf.size} claim(s) released`);
        return json({ ok: true, skipped: "auto_send_paused", reason: rj.reason ?? null, work_date: workDate, sent: 0,
          released: toSend.map(s => s.number) });
      }
    }

    if (unknownOutcome) {
      const { error: noteErr } = await supa.from("collections_reminder_log")
        .update({ error: `outcome unknown: ${unknownOutcome}`.slice(0, 500) })
        .in("id", [...claimIdOf.values()]);
      if (noteErr) console.error(`[send-collections-reminders] could not note unknown outcome on claim rows: ${noteErr.message}`);
      // The send-invoices CALL as a whole gave no clear answer, so its own
      // per-invoice reminder-unknown alerts may not have run. Raise one open
      // billing alert per claimed invoice here, with the SAME context_key
      // send-invoices uses (invoice + Pacific date), so there is at most one
      // open alert per invoice per day whichever side raised it.
      const todayPacific = pacificDate(new Date());
      for (const inv of toSend) {
        await raiseOpenBillingAlert(supa, {
          alertType: "reminder_outcome_unknown",
          contextKey: reminderUnknownContextKey(inv.id, todayPacific),
          title: `Reminder outcome unknown — invoice ${inv.number}`,
          description: `A payment reminder for invoice ${inv.number} was sent but the outcome could not be read (${unknownOutcome}), so it is not known whether the payer received it. It is not retried automatically today. Check invoice_delivery_log before sending another reminder for it.`,
          triggeredByAction: "send-collections-reminders",
          invoice: { id: inv.id, billing_profile_id: inv.billing_profile_id },
        });
      }
      console.error(`[send-collections-reminders] OUTCOME UNKNOWN for ${toSend.length} reminder(s): ${unknownOutcome}`);
      return json({ ok: false, work_date: workDate, days_until_due: firstOffset, error: unknownOutcome,
        claimed: toSend.map(s => s.number),
        note: "These reminders may have been emailed. They are NOT retried automatically today. Check invoice_delivery_log before sending any by hand." }, 502);
    }

    // 3) RECORD each outcome on its claim row. If a write fails the row stays
    //    'claimed', which is still final for today, and the error is loud.
    let sent = 0, failed = 0;
    const logWriteErrors: string[] = [];
    const byNumber = new Map((rj.results as any[]).map((r: any) => [r.number, r]));
    for (const inv of toSend) {
      const r: any = byNumber.get(inv.number);
      const ok = r?.status === "sent";
      if (ok) sent++; else failed++;
      const { error: updErr } = await supa.from("collections_reminder_log").update({
        sandbox: rj?.sandbox ?? null,
        resend_id: r?.resend_id ?? null,
        status: ok ? "sent" : (r?.status ?? "no_result"),
        error: r?.error ? String(r.error).slice(0, 500) : (r?.restore_error ? `restore: ${r.restore_error}`.slice(0, 500) : null),
      }).eq("id", claimIdOf.get(inv.id));
      if (updErr) logWriteErrors.push(`${inv.number}: ${updErr.message}`);
    }
    if (logWriteErrors.length > 0) {
      console.error(`[send-collections-reminders] could not record outcome (rows stay 'claimed', not retried today): ${logWriteErrors.join("; ")}`);
    }

    const remaining = eligible.length - slice.length;

    if (remaining === 0) {
      await supa.from("collections_worklist_item")
        .update({ status: "done", completed_at: new Date().toISOString() })
        .eq("work_date", workDate)
        .in("reason", ["pre_due_email_auto", "pre_due_email_batch"]);
    }

    return json({ ok: logWriteErrors.length === 0, work_date: workDate, trigger, dry_run: false,
      days_until_due: firstOffset, sent, failed, remaining,
      log_write_errors: logWriteErrors.length > 0 ? logWriteErrors : undefined,
      skipped_claimed_elsewhere: skippedClaimedElsewhere || undefined,
      skipped_reliable: skippedReliable, skipped_no_email: skippedNoEmail, skipped_bad_email: skippedBadEmail,
      note: remaining > 0 ? "more to send; the next run continues" : "day complete" });
  } catch (err) {
    return json({ ok: false, error: String(err) }, 500);
  }
});
