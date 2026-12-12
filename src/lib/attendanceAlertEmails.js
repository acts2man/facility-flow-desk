// ============================================================================
// attendanceAlertEmails.js — telling the Team Leads a home may be uncovered.
//
// A no-show, an absence or a late arrival is a home that may have nobody in it
// RIGHT NOW. Until this module existed, the only way anyone learned was by
// opening /attendance-alerts and reading down a list that also held eleven
// scheduling notices. Nobody had acknowledged anything in nine days.
//
// So the three COVERAGE alert types now push: one internal email to Julie and
// Pio, the Team Leads, the moment a fresh one appears.
//
// ── WHAT NEVER EMAILS ───────────────────────────────────────────────────────
// unavailability_notice. Not once, not ever. A caregiver giving three weeks'
// notice for a day off in September is not an emergency, and mailing on it is
// the exact noise this change exists to remove. The gate is
// COVERAGE_EMAIL_TYPES in attendanceAlertSections.js — a deliberately narrower
// set than the urgent SECTION, which also holds link_send_failure (an
// LLC-level sending-domain failure that names no caregiver, home or shift, and
// so cannot fill the subject line this email is built around).
//
// ── SEND ONCE. PROVABLY ONCE. ───────────────────────────────────────────────
// This runs in the BROWSER, from a React Query result. That result re-renders,
// refetches on window focus, and exists in however many tabs the office has
// open. "Send when I see a new alert" would therefore send on every render, in
// every tab.
//
// The latch is the ROW, not component state: `last_escalated_at` on
// system_alert (null on all 456 rows today; `escalation_status` is the
// companion label, written as 'none' everywhere and read by nothing). Both are
// EXISTING columns — this change adds none.
//
// The claim is a compare-and-swap:
//
//     UPDATE system_alert SET last_escalated_at = now(), escalation_status=...
//      WHERE id = $1 AND last_escalated_at IS NULL
//
// Postgres serializes it. Exactly one caller anywhere gets a row back; every
// other render, tab and refetch gets zero rows and sends nothing. The claim is
// taken BEFORE the send, so the failure mode is "claimed but not sent", never
// "sent twice" — and a send that fails RELEASES the claim (back to NULL) so a
// later pass retries rather than losing the alert silently.
//
// ── BACKFILL ────────────────────────────────────────────────────────────────
// Every open alert predating this code has last_escalated_at = NULL and would
// otherwise all fire at once on first load — five emails about events the
// office worked through days ago. Alerts older than BACKFILL_CUTOFF_HOURS are
// therefore skipped WITHOUT being claimed: not stale-marked, not emailed, just
// left alone. This email answers "act today"; a week-old row has already been
// answered or has already failed.
//
// ── NO EDGE FUNCTION ────────────────────────────────────────────────────────
// Sending goes through the SAME deployed sender every other internal CRM email
// uses — crm-send-messages, invoked as base44.functions.invoke("crmSendMessage")
// with bypass_sandbox: true, exactly as lib/taskAlertEmails.js does. Nothing is
// deployed by this change and no function source is touched.
//
// Consequence, stated plainly: delivery is driven by a logged-in browser. The
// sweep runs wherever the sidebar badge is mounted, so it fires within seconds
// for any office user with the CRM open — but with nobody in the app, nothing
// sends until someone opens it. Making this clock-driven needs a scheduled edge
// function, which is deliberately out of scope here.
//
// Nothing in this module throws. A mail problem must never break the page that
// is showing the alert.
// ============================================================================

import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { emailsTeamLeads } from "@/lib/attendanceAlertSections";
import { readTableFor, filterHasPayRate } from "@/lib/staffTables";

// The Team Leads. Internal office recipients — the caregiver is NEVER copied.
export const TEAM_LEAD_EMAILS = [
  "jvunimatana@gmail.com",
  "vunimatanaratu@gmail.com",
];

// Sending identity: the shared support address on the verified
// sacseniorcarecrm.com domain, same as task mail. This is internal office mail,
// so it does NOT use the caregiver's LLC identity (that exists to keep the
// twelve LLCs separate in CONTRACTOR-facing mail — see lib/llcSenders.js).
const FROM_EMAIL = "support@sacseniorcarecrm.com";
const FROM_NAME = "Sacramento Senior Care — Coverage";
const REPLY_TO = "support@inbox.sacseniorcarecrm.com";

const APP_BASE_URL = "https://sacseniorcarecrm.com";
const ALERTS_LINK = `${APP_BASE_URL}/attendance-alerts`;

// Alerts older than this are never emailed (see BACKFILL above).
export const BACKFILL_CUTOFF_HOURS = 24;

// Written to escalation_status alongside the claim, so the reason a row is
// latched is readable in SQL rather than implied by a bare timestamp.
export const NOTIFIED_STATUS = "team_leads_emailed";
const UNNOTIFIED_STATUS = "none"; // the value every other writer uses

const TZ = "America/Los_Angeles";

// What happened, in office words. Used in the body and after the caregiver's
// name in the subject is NOT enough on its own.
const TYPE_TEXT = {
  no_call_no_show: "No call, no show",
  caregiver_absent: "Called out — cannot come in",
  caregiver_late: "Running late",
};

// UI-only "#NN " prefix, stripped before we re-apply the number ourselves so a
// name that already carries one doesn't render as "#20 #20 …".
const stripHash = (name) => String(name || "").replace(/^#\d+\s*/, "").trim();

/** "#20 Abounding Peace Elderly Care II", or "an unassigned home". */
function homeLabel(facility) {
  const name = stripHash(facility?.display_name || facility?.name);
  if (!name) return "an unassigned home";
  return facility?.home_number ? `#${facility.home_number} ${name}` : name;
}

/** A shift instant → the Pacific calendar day it falls on: "Tue, Aug 4, 2026". */
function shiftDayLabel(iso) {
  if (!iso) return "an unknown date";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "an unknown date";
  return d.toLocaleDateString("en-US", {
    timeZone: TZ,
    weekday: "short", month: "short", day: "numeric", year: "numeric",
  });
}

/**
 * Which open alerts are eligible to email right now? Pure — no I/O, so the
 * gate is directly testable.
 *
 * Eligible = a coverage type, still unresolved, never latched, and recent
 * enough to still be actionable.
 */
export function eligibleForTeamLeadEmail(alerts, { now = Date.now(), cutoffHours = BACKFILL_CUTOFF_HOURS } = {}) {
  const floor = now - cutoffHours * 60 * 60 * 1000;
  return (alerts || []).filter((a) => {
    if (!a?.id) return false;
    if (!emailsTeamLeads(a)) return false;      // notices never qualify
    if (a.resolved_at) return false;            // already handled
    if (a.last_escalated_at) return false;      // already emailed (row latch)
    const t = Date.parse(a.triggered_at || "");
    if (Number.isNaN(t)) return false;          // no timestamp → not "today"
    return t >= floor;
  });
}

/**
 * Claim the right to email this alert. Returns true for exactly ONE caller,
 * across every tab and every re-render; false for all others.
 */
async function claim(alertId) {
  try {
    const { data, error } = await supabase
      .from("system_alert")
      .update({
        last_escalated_at: new Date().toISOString(),
        escalation_status: NOTIFIED_STATUS,
        updated_at: new Date().toISOString(),
      })
      .eq("id", alertId)
      .is("last_escalated_at", null) // ← the compare-and-swap
      .select("id");
    if (error) throw error;
    return Array.isArray(data) && data.length === 1;
  } catch (e) {
    // Could not claim → do not send. Losing an email beats sending two.
    console.warn("[attendanceAlertEmails] claim failed", e);
    return false;
  }
}

/** Undo a claim whose send did not land, so a later pass can retry it. */
async function releaseClaim(alertId) {
  try {
    await supabase
      .from("system_alert")
      .update({ last_escalated_at: null, escalation_status: UNNOTIFIED_STATUS })
      .eq("id", alertId);
  } catch (e) {
    // Loud: the alert is now latched with no email behind it, and only the
    // in-app row will carry it.
    console.error("[attendanceAlertEmails] claim release failed — alert latched but NOT emailed", alertId, e);
  }
}

/**
 * Resolve the facts the email needs: caregiver name + phone, the home, and the
 * shift date. The alert row itself carries only prose, so this walks the row it
 * points at: schedule_assignment → staff, plus facility.
 *
 * Every hop degrades to null rather than throwing — a missing phone number must
 * not stop the email that says a home is uncovered.
 */
async function resolveFacts(alert) {
  let assignment = null;
  if (alert?.source_entity_type === "schedule_assignment" && alert?.source_entity_id) {
    try {
      const { data } = await supabase
        .from("schedule_assignment")
        .select("id,staff_id,facility_id,shift_start")
        .eq("id", alert.source_entity_id)
        .maybeSingle();
      assignment = data || null;
    } catch (e) {
      console.warn("[attendanceAlertEmails] assignment lookup failed", e);
    }
  }

  let staff = null;
  if (assignment?.staff_id) {
    try {
      const { data } = await supabase
        .from(readTableFor("staff"))
        .select("id,first_name,last_name,contact_phone")
        .eq("id", assignment.staff_id)
        .maybeSingle();
      staff = data || null;
    } catch (e) {
      console.warn("[attendanceAlertEmails] staff lookup failed", e);
    }
  }

  let facility = null;
  const facilityId = alert?.facility_id || assignment?.facility_id || null;
  if (facilityId) {
    try {
      const { data } = await supabase
        .from("facility")
        .select("id,home_number,name,display_name")
        .eq("id", facilityId)
        .maybeSingle();
      facility = data || null;
    } catch (e) {
      console.warn("[attendanceAlertEmails] facility lookup failed", e);
    }
  }

  const caregiver =
    `${staff?.first_name || ""} ${staff?.last_name || ""}`.trim() || "A caregiver";

  return {
    caregiver,
    phone: (staff?.contact_phone || "").trim() || null,
    home: homeLabel(facility),
    day: shiftDayLabel(assignment?.shift_start || alert?.triggered_at),
  };
}

/**
 * Subject and body for one coverage alert. Exported for tests.
 *
 * The subject carries the facts on its own — caregiver, home, date — because it
 * may be all that is read, on a phone, on a lock screen, in the ten seconds
 * that decide whether someone drives to the home.
 */
export function buildCoverageEmail(alert, facts) {
  const what = TYPE_TEXT[alert?.alert_type] || "Coverage problem";
  const subject = `Uncovered: ${facts.caregiver} - ${facts.home} - ${facts.day}`;

  const lines = [
    `${facts.caregiver} — ${facts.home} — ${facts.day}`,
    `What happened: ${what}`,
  ];
  if (alert?.description) lines.push(alert.description);
  lines.push(
    facts.phone
      ? `${facts.caregiver}'s phone: ${facts.phone}`
      : `No phone number on file for ${facts.caregiver}.`,
  );
  lines.push(`Open the alert: ${ALERTS_LINK}`);

  return { subject, lines };
}

// Escape before linkifying, so the anchor is the only markup that can reach the
// body (identical to lib/taskAlertEmails.js).
function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function linesToHtml(lines) {
  return lines
    .map((l) =>
      `<p>${esc(l).replace(
        /(https?:\/\/[^\s<]+)/g,
        '<a href="$1" style="color:#2563eb;text-decoration:underline">$1</a>',
      )}</p>`,
    )
    .join("\n");
}

/**
 * Hidden per-alert thread, idempotent on external_thread_key. Exists ONLY so
 * crm-send-messages logs the send to communication_message (it logs only when a
 * thread_id is supplied). inbox_type='attendance' is a non-inbox value no
 * personal / team / internal inbox query matches, so it never surfaces in the
 * CRM inbox — matching the 'task' and 'unavailability' threads already in use.
 */
async function getOrCreateAlertThread(alert, subject) {
  const external_thread_key = `attendance_alert_${alert.id}`;
  try {
    const existing = await base44.entities.CommunicationThread.filter({ external_thread_key });
    if (Array.isArray(existing) && existing.length > 0) return existing[0];
  } catch (e) {
    console.warn("[attendanceAlertEmails] thread lookup failed", e);
  }
  return base44.entities.CommunicationThread.create({
    external_thread_key,
    inbox_type: "attendance",
    source_channel: "system",
    subject,
    status: "open",
    last_message_at: new Date().toISOString(),
  });
}

/**
 * Email the Team Leads about ONE already-claimed alert.
 * @returns {Promise<boolean>} true when the sender accepted it.
 */
async function send(alert) {
  const facts = await resolveFacts(alert);
  const { subject, lines } = buildCoverageEmail(alert, facts);

  let threadId = null;
  try {
    const thread = await getOrCreateAlertThread(alert, subject);
    threadId = thread?.id || null;
  } catch (e) {
    console.warn("[attendanceAlertEmails] thread getOrCreate failed; sending unlogged", e);
  }

  // Both Team Leads in ONE message — crm-send-messages splits to_email on
  // commas. One send, one claim, one log row: there is no path on which one
  // recipient gets it twice while the other gets it once.
  const res = await base44.functions.invoke("crmSendMessage", {
    type: "email",
    // The server grants the sandbox skip for this named purpose (internal sender, active CRM logins only) and
    // ignores the flag below; the flag stays only for a not-yet-redeployed older function. See crmSendBypass.ts.
    purpose: "attendance_alert",
    bypass_sandbox: true, // internal staff mail must reach the real people
    to_email: TEAM_LEAD_EMAILS.join(", "),
    from_email: FROM_EMAIL,
    from_display_name: FROM_NAME,
    reply_to_email: REPLY_TO,
    thread_id: threadId || undefined,
    conversation_id: threadId || undefined,
    subject,
    text: lines.join("\n\n"),
    body_html: linesToHtml(lines),
  });

  // crm-send-messages answers 200 with { error } on a Resend failure rather
  // than throwing, so a bare await is NOT proof of delivery.
  const payload = res?.data ?? res;
  if (payload?.error) throw new Error(String(payload.error));
  return true;
}

/**
 * Email the Team Leads about every fresh coverage alert in `alerts`.
 *
 * Safe to call on every render and from every mounted component: the row-level
 * claim decides what actually sends. Never throws; returns the alert ids that
 * were emailed on THIS pass (usually []).
 */
export async function sweepCoverageAlertEmails(alerts, opts = {}) {
  const sent = [];
  try {
    const candidates = eligibleForTeamLeadEmail(alerts, opts);
    for (const alert of candidates) {
      if (!(await claim(alert.id))) continue; // someone else has it
      try {
        await send(alert);
        sent.push(alert.id);
      } catch (e) {
        console.warn("[attendanceAlertEmails] send failed; releasing claim", alert.id, e);
        await releaseClaim(alert.id);
      }
    }
  } catch (e) {
    console.warn("[attendanceAlertEmails] sweep failed (non-blocking)", e);
  }
  return sent;
}
